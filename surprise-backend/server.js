const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const sharp = require("sharp");
const Database = require("better-sqlite3");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, "");
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const UPLOAD_DIR = path.join(ROOT, "uploads");

async function prepare() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
}
const db = new Database(path.join(DATA_DIR, "surprise.sqlite"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS gifts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    occasion TEXT NOT NULL,
    theme TEXT NOT NULL,
    messages_json TEXT NOT NULL,
    letter TEXT NOT NULL,
    photos_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

app.disable("x-powered-by");
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(ROOT, "public"), { extensions: ["html"] }));

const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many gifts created. Please try again later." }
});
const readLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 5, fileSize: 8 * 1024 * 1024, fields: 12, fieldSize: 10 * 1024 }
});

const insertGift = db.prepare(`
  INSERT INTO gifts (slug, sender, recipient, occasion, theme, messages_json, letter, photos_json, created_at)
  VALUES (@slug, @sender, @recipient, @occasion, @theme, @messages, @letter, @photos, @createdAt)
`);
const findGift = db.prepare("SELECT * FROM gifts WHERE slug = ?");

function cleanText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}
function fail(res, status, message) {
  return res.status(status).json({ error: message });
}
function publicGift(row) {
  return {
    shareUrl: `${BASE_URL}/g/${row.slug}`,
    sender: row.sender,
    recipient: row.recipient,
    occasion: row.occasion,
    theme: row.theme,
    messages: JSON.parse(row.messages_json),
    letter: row.letter,
    photos: JSON.parse(row.photos_json),
    createdAt: row.created_at
  };
}

app.post("/api/gifts", createLimiter, upload.array("photos", 5), async (req, res, next) => {
  const savedFiles = [];
  try {
    const sender = cleanText(req.body.sender, 60);
    const recipient = cleanText(req.body.recipient, 60);
    const occasion = cleanText(req.body.occasion, 30);
    const theme = cleanText(req.body.theme, 20);
    const letter = cleanText(req.body.letter, 3000);
    let messages;
    try { messages = JSON.parse(req.body.messages || "[]"); } catch { return fail(res, 400, "Messages must be valid JSON."); }

    if (!sender || !recipient) return fail(res, 400, "Sender and recipient names are required.");
    if (!Array.isArray(messages) || messages.length > 5 || messages.some(m => typeof m !== "string" || m.length > 180)) {
      return fail(res, 400, "Add up to five messages, each no longer than 180 characters.");
    }
    if (!["Birthday", "Anniversary", "Just because", "Thank you"].includes(occasion)) return fail(res, 400, "Choose a valid occasion.");
    if (!["blush", "lavender", "sunshine"].includes(theme)) return fail(res, 400, "Choose a valid theme.");

    const photoUrls = [];
    for (const file of (req.files || [])) {
      // Decode and re-encode instead of trusting the browser-provided MIME type.
      const image = sharp(file.buffer, { failOn: "error", limitInputPixels: 25_000_000 });
      const meta = await image.metadata();
      if (!["jpeg", "png", "webp", "avif"].includes(meta.format)) {
        throw Object.assign(new Error("Only JPEG, PNG, WebP or AVIF photos are accepted."), { status: 400 });
      }
      if (!meta.width || !meta.height || meta.width > 8000 || meta.height > 8000) {
        throw Object.assign(new Error("Image dimensions are not supported."), { status: 400 });
      }
      const filename = `${crypto.randomUUID()}.webp`;
      const outputPath = path.join(UPLOAD_DIR, filename);
      await image.rotate().resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 }).toFile(outputPath);
      savedFiles.push(outputPath);
      photoUrls.push(`/media/${filename}`);
    }

    const slug = crypto.randomBytes(18).toString("base64url");
    const createdAt = new Date().toISOString();
    insertGift.run({
      slug, sender, recipient, occasion, theme,
      messages: JSON.stringify(messages.map(m => cleanText(m, 180)).filter(Boolean)),
      letter, photos: JSON.stringify(photoUrls), createdAt
    });
    const row = findGift.get(slug);
    res.status(201).json({ gift: publicGift(row) });
  } catch (err) {
    await Promise.all(savedFiles.map(file => fs.unlink(file).catch(() => {})));
    next(err);
  }
});

app.get("/api/gifts/:slug", readLimiter, (req, res) => {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(req.params.slug)) return fail(res, 404, "Gift not found.");
  const row = findGift.get(req.params.slug);
  if (!row) return fail(res, 404, "Gift not found.");
  res.json({ gift: publicGift(row) });
});

app.get("/media/:filename", readLimiter, async (req, res, next) => {
  const filename = req.params.filename;
  if (!/^[0-9a-f-]{36}\.webp$/.test(filename)) return fail(res, 404, "Photo not found.");
  const filePath = path.join(UPLOAD_DIR, filename);
  try {
    await fs.access(filePath);
    res.set({
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff"
    });
    res.sendFile(filePath);
  } catch { fail(res, 404, "Photo not found."); }
});

app.get("/g/:slug", (req, res) => {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(req.params.slug)) return res.status(404).sendFile(path.join(ROOT, "public", "404.html"));
  res.sendFile(path.join(ROOT, "public", "gift.html"));
});

app.get("/api/health", (_req, res) => res.json({ ok: true, payments: "disabled" }));

app.use((err, _req, res, _next) => {
  console.error(err.message);
  if (err instanceof multer.MulterError) return fail(res, 400, err.code === "LIMIT_FILE_SIZE" ? "Each photo must be 8 MB or smaller." : "Upload limit exceeded. Add no more than five photos.");
  fail(res, err.status || 500, err.status ? err.message : "Something went wrong. Please try again.");
});

prepare().then(() => app.listen(PORT, () => {
  console.log(`Surprise preview running at ${BASE_URL}`);
  console.log("Payments are disabled. No Razorpay keys are read by this app.");
})).catch(err => { console.error(err); process.exit(1); });

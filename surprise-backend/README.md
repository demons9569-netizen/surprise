# Surprise — custom backend preview

A custom Node.js + Express backend for creating personalized digital gifts, storing gift records, safely processing photos, and generating unguessable share URLs.

## Run locally

Requirements: Node.js 20+ and npm.

```bash
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:3000. The creation form is prefilled with Rahul, Bihari, the five appreciation messages, and the birthday letter from the supplied draft. Add the five photos in the browser before saving.

## What works

- `POST /api/gifts`: creates a gift and returns a unique share URL.
- `GET /api/gifts/:slug`: returns the gift for its share page.
- `GET /g/:slug`: renders the recipient-facing gift page.
- `POST /api/gifts` accepts up to five photos, each max 8 MB.
- Photos are decoded and re-encoded to WebP with Sharp, which strips embedded metadata.
- Gift data is stored in SQLite; photos are stored on disk.
- Random 144-bit URL slugs, upload validation, request rate limits, Helmet security headers, and bounded input lengths are included.
- No payment gateway, Razorpay keys, checkout, or payment endpoints are configured.

## Important preview limitations

This is a single-server preview implementation. Before production deployment, add:
- Managed object storage (S3/R2/etc.) and a persistent database with backups.
- HTTPS, secrets management, automated dependency/security updates, monitoring and backup/restore testing.
- A deletion/expiry policy and abuse reporting for public share links.
- Optional gift-owner authentication and a private management screen if users need to edit/delete gifts.
- Production rate limiting backed by Redis or another shared store if horizontally scaled.

Anyone who has a gift's share URL can view that gift. The share URL is intentionally difficult to guess, but it is a bearer link, not an identity check.

## API example

```bash
curl -X POST http://localhost:3000/api/gifts \
  -F 'sender=Rahul' \
  -F 'recipient=Bihari' \
  -F 'occasion=Birthday' \
  -F 'theme=blush' \
  -F 'messages=["Your laugh is my favourite sound","You make ordinary days feel special"]' \
  -F 'letter=Happy birthday!' \
  -F 'photos=@./photo.jpg'
```

The response contains `gift.shareUrl`.

## Payment status

Razorpay is deliberately not integrated or enabled. No credentials are requested or used. Do not add live payment credentials until the owner explicitly approves payment activation.

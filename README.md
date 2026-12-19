# Phirivo API

Express API for the Phirivo marketplace. Uses Node.js 20+, MongoDB's native
driver, BetterAuth-issued JWTs, Stripe, and Gemini through Google's Interactions API.

## Local setup

Copy `.env.example` to `.env`, then set `MONGODB_URI`. Use the same MongoDB URI
and database name as the client. The server loads `.env` through `dotenv/config`.

```powershell
npm install
npm run dev
```

The API listens on `http://localhost:8000`. Check `GET /health/db` to confirm
MongoDB connectivity.

## Scripts

- `npm run dev` — start with Nodemon.
- `npm start` — start the API.

## API routes

| Prefix | Purpose |
|---|---|
| `/categories` | Public active categories |
| `/listings` | Public approved listings; seller CRUD and admin moderation |
| `/seller-applications` | Seller application submission and admin review |
| `/orders` | Buyer orders, seller sales, and order status |
| `/payments` | Stripe checkout initiation and signed webhook |
| `/reviews` | Order reviews and admin moderation |
| `/users` | Profile and wishlist |
| `/admin` | Admin statistics and management |
| `/ai` | Marketplace assistant |

Listing search accepts `q` or `search`, `categoryId`, `condition`, `location`,
`minPrice`, `maxPrice`, `sort`, `page`, and `limit`. Public listing responses
only include approved, non-deleted listings.

## Authentication and payments

Authenticated client requests pass through the Next.js backend proxy. Express
verifies BetterAuth JWTs against `${CLIENT_URL}/api/auth/jwks` and loads the
current role and seller status from MongoDB. Public category and listing reads
do not need authentication.

Configure Stripe's webhook to target
`POST /payments/webhook` on this API. The webhook route uses the raw request
body for signature verification. Payment amounts are read from stored orders.

Set `GEMINI_API_KEY` in this server's `.env` to enable Phirivo's AI assistant.
The assistant uses Google's free-tier `gemini-3.5-flash-lite` model when available.
Never put this key in the client `.env.local` or a `NEXT_PUBLIC_` variable.

## Configuration and secrets

`.env.example` lists supported variables. Keep real values in `.env`, which is
ignored by Git. Never commit MongoDB credentials, BetterAuth secrets, Stripe
keys, or Gemini keys.

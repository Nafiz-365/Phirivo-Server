# Operations and deployment

## Runtime requirements

- Node.js 20 or newer.
- MongoDB reachable by both client and API.
- Shared `MONGODB_URI` and `MONGODB_DB_NAME` across the two applications.
- Stripe keys and webhook secret for payments.
- Gemini API key for assistant chat.
- Client base URL configured so production CORS and BetterAuth JWKS verification use the deployed client.

## Local setup

1. Copy `.env.example` to `.env`.
2. Set `MONGODB_URI` and `MONGODB_DB_NAME`.
3. Configure the client `.env.local` with the same database and client/API URLs.
4. Install dependencies and start both applications.

```powershell
# In phirivo-server
npm install
npm run dev

# In phirivo-client
npm install
npm run dev
```

The API defaults to `http://localhost:8000`; the client defaults to `http://localhost:3000`. Check `GET /health/db` after startup.

## Environment variables

| Variable | Required for | Notes |
| --- | --- | --- |
| `PORT` | API | Defaults to `8000`. |
| `NODE_ENV` | API | Controls CORS behavior. |
| `MONGODB_URI`, `MONGODB_DB_NAME` | Both apps | Must point to the same database. |
| `CLIENT_URL` | API | Production CORS origin and BetterAuth JWKS base. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Payments | Required for checkout and verified webhook processing. |
| `GEMINI_API_KEY` | Assistant | Server-only key for `/ai/chat`; never expose through `NEXT_PUBLIC_`. |

The client `.env.example` documents BetterAuth, Google OAuth, ImgBB, and Cloudinary variables. Do not commit real `.env` or `.env.local` values.

## Scripts

| Command | Effect |
| --- | --- |
| `npm run dev` | Start Express through Nodemon. |
| `npm start` | Start Express directly. |

The client provides `npm run dev`, `npm run build`, `npm start`, and `npm run lint`.

## Deployment provisioning

No seed-data or admin-promotion scripts are included. Provision initial categories and the first administrator through the deployment operator's controlled database process.

## Release and operational follow-ups

- Replace the production URL and repository URL placeholders in the client README before submission.
- Verify Stripe webhook configuration and signature secret in the deployed environment.
- Confirm ImgBB and Cloudinary credentials are configured server-side if uploads are enabled.
- The assistant endpoint is public and no rate-limit middleware is currently applied in `src/`. Set suitable provider quotas and request controls before exposing it publicly.
- `express-rate-limit` was removed because no server source referenced it; the server currently has no active request limiter.
- `npm audit --omit=dev` reported four production dependency advisories: three high and one moderate, involving `body-parser`, `path-to-regexp`, and `qs` through the Express dependency tree. Review compatible patched versions and verify the production build before deployment.
- The assistant uses Google's free-tier `gemini-3.5-flash-lite` model when available. Google may use free-tier prompts to improve its products; quotas and terms can change. Avoid sending sensitive personal information.
- Review logs, backups, database indexes, CORS origins, and secret rotation as part of deployment-specific operations.

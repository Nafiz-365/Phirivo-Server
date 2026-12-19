# Backend architecture

## Runtime and dependencies

The API uses Node.js 20+, Express 4, native MongoDB driver, Zod, BetterAuth-compatible JWT verification through `jose`, Stripe, and Google's Gemini Interactions API over server-side `fetch`. The project is an ECMAScript module package.

`src/index.js` is the process entry point. It configures CORS, raw Stripe webhook parsing, JSON body parsing, health routes, feature routers, 404 handling, and the global error handler. It connects to MongoDB and creates indexes before listening.

## Startup sequence

1. Load environment variables with `dotenv/config`.
2. Configure CORS. Production allows only `CLIENT_URL`; development permits localhost origins plus the configured client URL.
3. Register `express.raw()` for `/payments/webhook` before the JSON parser.
4. Register health endpoints and feature routers.
5. Register JSON 404 and error handlers.
6. Connect to MongoDB; create indexes if connection succeeds.
7. Start the HTTP server. If MongoDB is unavailable, the process logs standby mode; database-backed requests return `503`.

## Module map

| Path | Responsibility |
| --- | --- |
| `src/index.js` | Express composition, CORS, body parsing, health, route mounts, startup. |
| `src/routes/` | Feature-level HTTP handlers and request validation. |
| `src/middleware/auth.js` | JWT verification, DB-backed user hydration, auth/admin/approved-seller guards. |
| `src/middleware/error.js` | JSON not-found response and global error response. |
| `src/db/client.js` | MongoDB connection and shared collection handles. |
| `src/db/indexes.js` | Idempotent startup index creation. |
| `src/lib/order-status.js` | Actor- and state-aware order transition validation. |
| `src/lib/identity-document.js` | Validates private identity-document references and ownership. |
There is no separate ORM or service/repository layer. Route modules currently own validation, database operations, and response construction.

## Authentication and authorization

`verifyToken` accepts a BetterAuth bearer JWT and verifies it against the client's `/api/auth/jwks` endpoint. It then loads the user from MongoDB and assigns authoritative `userId`, `role`, `sellerStatus`, and ban state to `req.user`.

Route guards:

- `requireAuth`: any authenticated non-banned account; used for buyer-capable operations.
- `requireApprovedSeller`: seller role plus `sellerStatus === "approved"`.
- `verifyAdmin`: admin role.

Seller and admin users retain buyer capabilities where routes use `requireAuth`. Admin-wide routes use `router.use(verifyToken, verifyAdmin)`. Route-level permission checks also enforce resource ownership and allowed state transitions.

Authenticated API routes require a valid BetterAuth bearer JWT. No development header bypass is provided.

## Business workflows

### Listings

Public reads expose approved, non-deleted listings. Approved sellers create listings in `pending` moderation status. Sellers can manage their own listings; deletion is soft deletion using `deletedAt`. Admin routes approve/reject listings and toggle featuring.

### Seller applications

Applications require business details and a document reference uploaded by the same user. Admin review updates both the application record and the user's role/status. Private document download requires admin authorization and uses authenticated Cloudinary storage.

### Orders and payments

Authenticated buyers can order an approved listing, but cannot buy their own listing. The API rejects another active order by the same buyer for that listing. Amounts are copied from the server-side listing into the order.

Stripe Checkout uses the stored order amount. The signed webhook validates checkout mode, paid status, BDT currency, and amount before updating payment/order state and marking the listing sold. `src/lib/order-status.js` enforces shipping, delivery, cancellation, and refund transitions.

### Reviews and user features

Only the buyer of a delivered order can review it. A unique database index enforces one review per order. User routes manage profile data and the wishlist.

### Administration and assistant

Admin analytics aggregate users, sellers, listings, orders, revenue, seller applications, and categories. The public assistant route sends recent chat context and up to 30 matching approved listings to Gemini. It validates the structured response and returns only recommendations whose IDs belong to those listings.

## Error behavior

Feature routes return JSON errors with meaningful HTTP status codes. The final 404 includes the unmatched path and method. The global error handler logs server errors and returns a JSON `error` message.

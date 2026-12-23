# API reference

All paths below are relative to the Express API origin, default `http://localhost:8000`. JSON endpoints return JSON unless noted. Authenticated routes require a BetterAuth bearer JWT; access control is enforced by Express, not by frontend navigation.

## Route groups

| Prefix | Access | Responsibilities |
| --- | --- | --- |
| `/categories` | Public read | `GET /` returns active categories sorted by name. |
| `/listings` | Public and role-guarded | Catalog, featured listings, listing details, seller CRUD, admin moderation. |
| `/shops` | Public read | Approved-seller storefronts with safe public seller fields, rating summary, and approved listings. |
| `/seller-applications` | Applicant and admin | Apply, view/update own application document, admin list/review, admin document reference. |
| `/orders` | Authenticated buyer/seller | Buyer and seller stats/lists, order creation/detail, state changes. |
| `/payments` | Authenticated buyer; Stripe webhook | Checkout initiation and webhook processing. |
| `/reviews` | Public read; authenticated buyer/admin writes | Listing reviews, own reviews, create delivered-order review, admin delete. |
| `/users` | Authenticated | Own profile and wishlist. |
| `/admin` | Admin only | Platform stats and management lists/mutations. |
| `/ai` | Public | Marketplace assistant chat. |

## Listings

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /listings` | Public | Filter, sort, and paginate approved listings. |
| `GET /listings/featured` | Public | Return approved, featured, non-deleted listings. |
| `GET /listings/:id` | Public | Listing detail; increments views for a public listing. |
| `GET /listings/mine` | Approved seller | Seller-owned listing list. |
| `GET /listings/mine/:id` | Approved seller | Seller-owned listing detail. |
| `POST /listings` | Approved seller | Validate and create a pending listing. |
| `PATCH /listings/:id`, `DELETE /listings/:id` | Authenticated owner | Edit an owned listing or soft-delete it. |
| `PATCH /listings/:id/status`, `PATCH /listings/:id/feature` | Admin | Moderate status and toggle featured state. |

Supported browse filters include query text, category, condition, location, price range, sort, page, and limit. Public listing reads exclude deleted records and non-approved status. Public listing seller projections use an explicit public-field allowlist and never expose email, phone, address, password, role, seller status, or ban state.

## Shops

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /shops/:slug` | Public | Return an approved, active, non-banned seller's public shop fields, rating summary, and paginated approved listings. |

Shop slugs are generated from the seller's business name on approval and ensured on startup for existing approved sellers. Slugs support Unicode letters and numbers, add a numeric suffix (`-2`, `-3`) when a name is already taken, and fall back to `shop-<last6OfUserId>` when the name has no usable characters. When an approved seller changes `businessName` through `PATCH /users/me`, the response returns the new `shopSlug`. Current and all previous slugs are retained in the seller's unique `shopSlugKeys` ownership list, so old slugs remain reserved to that seller and resolve to the current slug for permanent client redirects. Non-approved, banned, and suspended sellers are hidden from public shop reads. Authenticated profile updates (`PATCH /users/me`) accept shop banner, tagline, and public location fields only for approved sellers.

## Seller applications

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /seller-applications` | Authenticated applicant | Submit business details and own uploaded document reference. |
| `GET /seller-applications/me` | Authenticated applicant | Read the current user's latest application. |
| `PATCH /seller-applications/me/document` | Authenticated applicant | Attach a valid document reference to a pending application. |
| `GET /seller-applications` | Admin | List applications, optionally filtered by status. |
| `PATCH /seller-applications/:id` | Admin | Approve or reject a pending application. |
| `GET /seller-applications/:id/document` | Admin | Retrieve validated private document metadata. |

The client exposes a separate admin-only route that turns the returned reference into a short-lived private Cloudinary download.

## Orders and payments

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /orders/mine/stats` | Authenticated | Buyer dashboard metrics and recent activity. |
| `GET /orders/sales/stats` | Approved seller | Seller dashboard metrics and recent sales. |
| `POST /orders` | Authenticated | Create a buyer order from an approved listing. |
| `GET /orders/mine` | Authenticated | List the current user's purchases. |
| `GET /orders/sales` | Approved seller | List the current seller's sales. |
| `GET /orders/:id` | Authenticated, then buyer/seller/admin ownership check | Read an order. |
| `PATCH /orders/:id/status` | Authenticated, then transition/actor check | Ship, deliver, cancel, or request refund status. |
| `POST /payments/initiate` | Authenticated buyer | Create Stripe Checkout for an eligible order. |
| `POST /payments/webhook` | Stripe signature | Verify checkout completion and update payment/order/listing state. |

Refunds cannot be marked through the order status endpoint; they must be processed through the payment gateway. Consult `src/lib/order-status.js` for exact transition rules.

## Reviews, users, and administration

| Method and path | Access | Purpose |
| --- | --- | --- |
| `POST /reviews` | Authenticated buyer of delivered order | Create a review; one review per order. |
| `GET /reviews/mine` | Authenticated | List reviews authored by the current user. |
| `GET /reviews/listing/:listingId` | Public | List reviews for a listing. |
| `DELETE /reviews/:id` | Admin | Remove a review. |
| `GET/PATCH /users/me` | Authenticated | Read or update own profile. |
| `POST /users/wishlist`, `DELETE /users/wishlist/:listingId`, `GET /users/wishlist` | Authenticated | Manage or retrieve own wishlist. |
| `GET /admin/stats` | Admin | Platform dashboard analytics. |
| `/admin/users`, `/admin/listings`, `/admin/categories`, `/admin/orders`, `/admin/payments`, `/admin/reviews` | Admin | Administrative lists and category/user mutations. |
| `POST /ai/chat` | Public | Accept `{ message, history? }`; return `{ reply, recommendations }` grounded in approved listing data. |

## Health endpoints

- `GET /` reports API status and current MongoDB connection state.
- `GET /health/db` reports database connectivity and counts for users, categories, listings, and orders.

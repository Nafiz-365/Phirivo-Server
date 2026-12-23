# MongoDB data model

The API uses the native MongoDB driver. There are no Mongoose models or database migration framework in this repository. Collection handles are initialized in `src/db/client.js`; index creation runs at server startup.

## Collections

| Collection | Ownership and key fields | Relationships and notes |
| --- | --- | --- |
| `user` | BetterAuth account, role, seller status, profile fields, shop banner/tagline/location/slug, ban state, wishlist | BetterAuth uses this singular collection name. `_id` is an ObjectId. Shop slugs are unique strings for approved storefronts. |
| `categories` | Name, description, image, active state, creation time | Listings refer to category by ObjectId `categoryId`. |
| `listings` | Seller, title, description, images, price, category, condition, location, moderation status, featured flag, views, timestamps, optional `deletedAt` | `sellerId` and `categoryId` are ObjectIds. |
| `orders` | Buyer, seller, listing snapshot, amount, order/payment status, shipping address, timestamps | Buyer/seller/listing identifiers are stored as strings in current order documents. Snapshot fields retain listing title/image/price. |
| `payments` | Order ID, transaction ID, amount, method, status, gateway response, timestamps | `orderId` is a string; transaction and paid-per-order uniqueness are indexed. |
| `reviews` | Order, reviewer, seller, listing, rating, comment, creation time | IDs are strings. Unique `orderId` enforces one review per order. |
| `sellerApplications` | User ID, business details, identity-document reference, status, reviewer, review and creation times | `userId` is a string; document references are validated JSON strings. |

Field names and ID representations reflect current route code. Check the owning route before introducing a new representation; several relationships intentionally use strings while listing relationships use ObjectIds.

## Key invariants

- Public listing queries require `status: "approved"` and exclude documents with `deletedAt`.
- Public listing and shop seller projections expose only explicit allowlisted public seller fields; phone and full address are never public.
- New listings start as `pending`, unfeatured, and with zero views.
- Seller applications are reviewed once while pending. Approval updates the application, corresponding user role/status, and unique shop slug.
- Approved sellers receive a unique lowercase `shopSlug` at approval or startup backfill; existing slugs are preserved. Suspended, banned, or non-approved sellers are hidden from public shop reads.
- An order amount is copied from the listing on the server; checkout does not accept a client-supplied amount.
- Payment completion is accepted only for paid BDT checkout whose total matches the stored order.
- A review must belong to a delivered order and its buyer; a unique index prevents a second review for that order.
- Order transitions depend on current status, payment status, and actor identity/role.
- Identity-document references are restricted to Cloudinary and a supported format, and carry the uploading user ID.

## State lifecycles

### Listing

Typical seller flow: `pending` → admin `approved` or `rejected`. Approved listings can be featured by an admin. Successful payment marks the listing `sold`. Deletion is represented by `deletedAt`, not physical removal.

### Seller

Application status is `pending`, `approved`, or `rejected`. Approval sets user `role: "seller"`, `sellerStatus: "approved"`, and a unique `shopSlug`; rejection sets seller status to `rejected`. A rejected applicant can apply again. Approved sellers can customize shop banner, tagline, and public location through their profile.

### Order and payment

Typical purchase flow:

```text
Order: pending/unpaid → confirmed/paid → shipped/paid → delivered/paid
Payment: pending → paid
Listing: approved → sold
```

Unpaid pending orders may be cancelled by the buyer or an admin. The API does not directly set `refunded`; refunds must be processed through the gateway.

## Indexes

`src/db/indexes.js` creates indexes for:

- User role and seller status lookup, plus unique shop slug where present.
- Active categories.
- Listing browse, featured, seller, text search, and moderation queue queries.
- Buyer/seller/listing/status order queries.
- Payment lookup by order, unique transaction, and one paid record per order.
- Unique review per order and seller/listing review timelines.
- Seller application lookup by user and status.

Treat index changes as operationally significant. `createIndex` calls run during startup and are idempotent.

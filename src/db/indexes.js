import { collections } from "./client.js";

/**
 * Create all indexes. Called once at startup after initMongoDB().
 * createIndex is idempotent — repeated calls are no-ops.
 */
export async function createAllIndexes() {
    const start = Date.now();

    await Promise.all([
        // ─── users ────────────────────────────────────────────────
        // BetterAuth creates its own indexes on this collection
        // (email unique, session lookups, etc.). We add the ones
        // BetterAuth doesn't know about.
        collections.users.createIndex(
            { role: 1, createdAt: -1 },
            { name: "users_role_created" },
        ),
        collections.users.createIndex(
            { sellerStatus: 1, createdAt: -1 },
            {
                name: "users_seller_status",
                partialFilterExpression: { role: "seller" },
            },
        ),
        collections.users.createIndex(
            { shopSlug: 1 },
            {
                name: "users_shop_slug_unique",
                unique: true,
                partialFilterExpression: { shopSlug: { $type: "string" } },
            },
        ),
        collections.users.createIndex(
            { shopSlugKeys: 1 },
            {
                name: "users_shop_slug_keys_unique",
                unique: true,
                partialFilterExpression: {
                    shopSlugKeys: { $type: "array" },
                },
            },
        ),

        // ─── categories ───────────────────────────────────────────
        collections.categories.createIndex(
            { isActive: 1, name: 1 },
            { name: "categories_active_name" },
        ),

        // ─── listings ─────────────────────────────────────────────
        // Main browse query: approved listings filtered by category,
        // sorted newest first.
        collections.listings.createIndex(
            { status: 1, categoryId: 1, createdAt: -1 },
            { name: "listings_browse" },
        ),
        // Home page "featured" section.
        collections.listings.createIndex(
            { status: 1, isFeatured: 1, createdAt: -1 },
            { name: "listings_featured" },
        ),
        // Seller's own dashboard view.
        collections.listings.createIndex(
            { sellerId: 1, status: 1, createdAt: -1 },
            { name: "listings_seller" },
        ),
        // Full-text search — used by /browse?q= and the AI assistant.
        // Title weighted 10x so "iPhone" matches before "case for iPhone".
        collections.listings.createIndex(
            { title: "text", description: "text" },
            {
                name: "listings_text_search",
                weights: { title: 10, description: 1 },
            },
        ),
        // Admin moderation queue (pending listings, oldest first).
        collections.listings.createIndex(
            { status: 1, createdAt: 1 },
            { name: "listings_moderation_queue" },
        ),

        // ─── orders ───────────────────────────────────────────────
        collections.orders.createIndex(
            { buyerId: 1, createdAt: -1 },
            { name: "orders_buyer" },
        ),
        collections.orders.createIndex(
            { sellerId: 1, createdAt: -1 },
            { name: "orders_seller" },
        ),
        collections.orders.createIndex(
            { listingId: 1 },
            { name: "orders_listing" },
        ),
        collections.orders.createIndex(
            { status: 1, paymentStatus: 1, createdAt: -1 },
            { name: "orders_status_payment" },
        ),

        // ─── payments ─────────────────────────────────────────────
        collections.payments.createIndex(
            { orderId: 1 },
            { name: "payments_order" },
        ),
        // Unique per transaction — idempotency guard for Stripe retries.
        collections.payments.createIndex(
            { transactionId: 1 },
            { name: "payments_transaction_unique", unique: true },
        ),
        // Only ONE "paid" record per order — prevents double-charging.
        collections.payments.createIndex(
            { orderId: 1 },
            {
                name: "payments_paid_unique_per_order",
                unique: true,
                partialFilterExpression: { status: "paid" },
            },
        ),

        // ─── reviews ──────────────────────────────────────────────
        // One review per order — hard DB constraint.
        collections.reviews.createIndex(
            { orderId: 1 },
            { name: "reviews_order_unique", unique: true },
        ),
        collections.reviews.createIndex(
            { sellerId: 1, createdAt: -1 },
            { name: "reviews_seller" },
        ),
        collections.reviews.createIndex(
            { listingId: 1, createdAt: -1 },
            { name: "reviews_listing" },
        ),

        // ─── sellerApplications ──────────────────────────────────
        collections.sellerApplications.createIndex(
            { userId: 1 },
            { name: "seller_apps_user" },
        ),
        collections.sellerApplications.createIndex(
            { status: 1, createdAt: -1 },
            { name: "seller_apps_status" },
        ),
        collections.notifications.createIndex(
            { userId: 1, isRead: 1, createdAt: -1 },
            { name: "notifications_user_read" },
        ),
        collections.notifications.createIndex(
            { userId: 1, createdAt: -1, _id: -1 },
            { name: "notifications_user_timeline_v2" },
        ),
        collections.notifications.createIndex(
            { userId: 1, isRead: 1, createdAt: -1, _id: -1 },
            { name: "notifications_user_read_timeline" },
        ),
        collections.notifications.createIndex(
            { userId: 1, category: 1, createdAt: -1, _id: -1 },
            { name: "notifications_user_category_timeline_v2" },
        ),
    ]);

    console.log(`✓ All indexes created (${Date.now() - start}ms)`);
}

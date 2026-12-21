import { MongoClient } from "mongodb";

let client = null;
let db = null;

/**
 * Collection references — populated after initMongoDB() succeeds.
 * Every other module imports this object and accesses collections.users,
 * collections.listings, etc. If initMongoDB failed, these stay null and
 * routes must guard with isDbConnected().
 */
export const collections = {
    users: null, // BetterAuth's "user" collection (singular)
    categories: null,
    listings: null,
    orders: null,
    payments: null,
    reviews: null,
    sellerApplications: null,
    notifications: null,
};

export async function initMongoDB() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.warn("⚠ MONGODB_URI not set — server running in standby mode.");
        return false;
    }

    try {
        client = new MongoClient(uri);
        await client.connect();
        const dbName = process.env.MONGODB_DB_NAME || "phirivo";
        db = client.db(dbName);

        // BetterAuth uses the singular "user" collection by default.
        // Do NOT rename it to "users" — BetterAuth won't find the accounts.
        collections.users = db.collection("user");
        collections.categories = db.collection("categories");
        collections.listings = db.collection("listings");
        collections.orders = db.collection("orders");
        collections.payments = db.collection("payments");
        collections.reviews = db.collection("reviews");
        collections.sellerApplications = db.collection("sellerApplications");
        collections.notifications = db.collection("notifications");

        console.log(`✓ Connected to MongoDB (database: ${dbName})`);
        return true;
    } catch (err) {
        console.error("✗ MongoDB connection failed:", err.message);
        client = null;
        db = null;
        return false;
    }
}

export function isDbConnected() {
    return db !== null;
}

export function getDb() {
    return db;
}

export function getClient() {
    return client;
}

import "dotenv/config";
import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { initMongoDB, isDbConnected, collections } from "./db/client.js";
import { createAllIndexes } from "./db/indexes.js";
import { notFound, errorHandler } from "./middleware/error.js";
import categoriesRouter from "./routes/categories.js";
import sellerApplicationsRouter from "./routes/seller-applications.js";
import listingsRouter from "./routes/listings.js";
import ordersRouter from "./routes/orders.js";
import paymentsRouter from "./routes/payments.js";
import reviewsRouter from "./routes/reviews.js";
import usersRouter from "./routes/users.js";
import adminRouter from "./routes/admin.js";
import aiRouter from "./routes/ai.js";
import shopsRouter from "./routes/shops.js";
import { backfillApprovedSellerSlugs } from "./lib/shop.js";

const app = express();
const PORT = process.env.PORT || 8000;
const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";
const IS_PROD = process.env.NODE_ENV === "production";

// ─── CORS ────────────────────────────────────────────────────────────────────
// Local dev: allow localhost + configured CLIENT_URL (in case it's a tunnel).
// Production: allow ONLY CLIENT_URL. No wildcards.
app.use(
    cors({
        origin: IS_PROD
            ? [CLIENT_URL]
            : ["http://localhost:3000", "http://127.0.0.1:3000", CLIENT_URL],
        credentials: true,
    }),
);

const aiChatLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: {
        error: "Too many AI requests. Please try again later.",
    },
});
app.use("/ai/chat", aiChatLimiter);

// ─── Body parsers ────────────────────────────────────────────────────────────
// Stripe webhook receives the raw request body.
app.use("/payments/webhook", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "10mb" }));

// ─── Health ──────────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
    res.json({
        name: "Phirivo API",
        status: "online",
        dbConnected: isDbConnected(),
        timestamp: new Date().toISOString(),
    });
});

app.get("/health/db", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ dbConnected: false });
    }
    try {
        const [users, categories, listings, orders] = await Promise.all([
            collections.users.countDocuments(),
            collections.categories.countDocuments(),
            collections.listings.countDocuments(),
            collections.orders.countDocuments(),
        ]);
        res.json({
            dbConnected: true,
            counts: { users, categories, listings, orders },
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ─── Public routes ───────────────────────────────────────────────────────────
app.use("/categories", categoriesRouter);

app.use("/seller-applications", sellerApplicationsRouter);

app.use("/listings", listingsRouter);

app.use("/shops", shopsRouter);

app.use("/orders", ordersRouter);

app.use("/payments", paymentsRouter);

app.use("/reviews", reviewsRouter);

app.use("/users", usersRouter);

app.use("/admin", adminRouter);

app.use("/ai", aiRouter);

// ─── 404 + error handler ─────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Start ───────────────────────────────────────────────────────────────────
const connected = await initMongoDB();
if (connected) {
    await createAllIndexes();
    try {
        await backfillApprovedSellerSlugs();
    } catch (err) {
        console.error("Shop slug backfill failed:", err.message);
    }
}

app.listen(PORT, () => {
    console.log(`✓ Phirivo API running on http://localhost:${PORT}`);
    if (!connected) {
        console.warn(
            "⚠ Standby mode — set MONGODB_URI in .env.local to enable DB routes.",
        );
    }
});

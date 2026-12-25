import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import { requireAuth, verifyToken } from "../middleware/auth.js";
import { updateSellerProfileWithShopSlug } from "../lib/shop.js";
import {
    publishNotificationEvent,
    subscribeNotificationEvents,
} from "../lib/notification-events.js";
import {
    NOTIFICATION_CATEGORIES,
    decodeNotificationCursor,
    encodeNotificationCursor,
    getNotificationCounts,
    notificationCategoryCondition,
    publishNotificationCounts,
    serializeNotification,
} from "../lib/notifications.js";

const router = Router();
const profileSchema = z.object({
    name: z.string().trim().min(2).max(120).optional(),
    image: z.string().trim().optional(),
    phone: z.string().trim().max(30).optional(),
    address: z.string().trim().max(500).optional(),
    businessName: z.string().trim().max(120).optional(),
    businessDescription: z.string().trim().max(2000).optional(),
    shopBanner: z.string().trim().max(2000).optional(),
    shopTagline: z.string().trim().max(100).optional(),
    shopLocation: z.string().trim().max(100).optional(),
}).strict();

const SHOP_FIELD_KEYS = ["shopBanner", "shopTagline", "shopLocation"];

router.get("/me", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const user = await collections.users.findOne(
        { _id: new ObjectId(req.user.userId) },
        { projection: { password: 0 } },
    );
    if (!user) return res.status(404).json({ error: "User not found." });
    return res.json({ user });
});

router.patch("/me", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const parsed = profileSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid profile." });

    const isApprovedSeller =
        req.user.role === "seller" && req.user.sellerStatus === "approved";
    const hasShopFields = SHOP_FIELD_KEYS.some((key) => key in parsed.data);
    if (hasShopFields && !isApprovedSeller) {
        return res
            .status(403)
            .json({ error: "Only approved sellers can update shop details." });
    }

    const now = new Date();
    const userId = new ObjectId(req.user.userId);

    if (isApprovedSeller) {
        try {
            const result = await updateSellerProfileWithShopSlug(
                userId,
                parsed.data,
            );
            if (!result) {
                return res.status(404).json({ error: "User not found." });
            }
            return res.json({ success: true, shopSlug: result.shopSlug });
        } catch (err) {
            console.error("Failed to update seller profile:", err.message);
            return res
                .status(500)
                .json({ error: "Could not update profile. Please try again." });
        }
    }

    await collections.users.updateOne(
        { _id: userId },
        { $set: { ...parsed.data, updatedAt: now } },
    );
    return res.json({ success: true });
});

router.post("/wishlist", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.body.listingId)) return res.status(400).json({ error: "Invalid listing ID." });
    const listing = await collections.listings.findOne({
        _id: new ObjectId(req.body.listingId),
        status: "approved",
        deletedAt: { $exists: false },
    });
    if (!listing) return res.status(404).json({ error: "Listing not found." });
    const sellerObjectId = ObjectId.isValid(listing.sellerId)
        ? new ObjectId(listing.sellerId)
        : null;
    const seller = sellerObjectId
        ? await collections.users.findOne(
              { _id: sellerObjectId },
              { projection: { role: 1, sellerStatus: 1, isBanned: 1, status: 1 } },
          )
        : null;
    if (
        !seller ||
        seller.role !== "seller" ||
        seller.sellerStatus !== "approved" ||
        seller.isBanned === true ||
        seller.status === "suspended"
    ) {
        return res.status(404).json({ error: "Listing not found." });
    }
    await collections.users.updateOne(
        { _id: new ObjectId(req.user.userId) },
        { $addToSet: { wishlist: req.body.listingId } },
    );
    return res.json({ success: true });
});

router.delete("/wishlist/:listingId", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    await collections.users.updateOne(
        { _id: new ObjectId(req.user.userId) },
        { $pull: { wishlist: req.params.listingId } },
    );
    return res.json({ success: true });
});

router.get("/wishlist", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const user = await collections.users.findOne({ _id: new ObjectId(req.user.userId) });
    const ids = (user?.wishlist || []).filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    if (ids.length === 0) return res.json({ listings: [] });
    const listings = await collections.listings
        .aggregate([
            {
                $match: {
                    _id: { $in: ids },
                    status: "approved",
                    deletedAt: { $exists: false },
                },
            },
            {
                $lookup: {
                    from: "categories",
                    localField: "categoryId",
                    foreignField: "_id",
                    as: "category",
                },
            },
            {
                $unwind: {
                    path: "$category",
                    preserveNullAndEmptyArrays: true,
                },
            },
            {
                $lookup: {
                    from: "user",
                    localField: "sellerId",
                    foreignField: "_id",
                    as: "seller",
                },
            },
            { $unwind: { path: "$seller" } },
            {
                $match: {
                    "seller.role": "seller",
                    "seller.sellerStatus": "approved",
                    "seller.isBanned": { $ne: true },
                    "seller.status": { $ne: "suspended" },
                },
            },
            { $project: { seller: 0 } },
        ])
        .toArray();
    return res.json({ listings });
});

const notificationReadSchema = z.object({
    isRead: z.boolean(),
}).strict();

router.get("/notifications", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const parsedLimit = Number.parseInt(String(req.query.limit ?? ""), 10);
        const limit = Math.min(50, Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 20));
        const filter = req.query.filter === "unread" ? "unread" : "all";
        const category =
            typeof req.query.category === "string"
                ? req.query.category.trim()
                : "";
        if (category && !NOTIFICATION_CATEGORIES.includes(category)) {
            return res.status(400).json({ error: "Invalid notification category." });
        }

        const rawCursor =
            typeof req.query.cursor === "string" ? req.query.cursor.trim() : "";
        const cursor = rawCursor ? decodeNotificationCursor(rawCursor) : null;
        if (rawCursor && !cursor) {
            return res.status(400).json({ error: "Invalid notification cursor." });
        }

        const clauses = [{ userId: req.user.userId }];
        if (filter === "unread") clauses.push({ isRead: false });
        if (category) {
            const categoryCondition = notificationCategoryCondition(category);
            if (categoryCondition) clauses.push(categoryCondition);
        }
        if (cursor) {
            clauses.push({
                $or: [
                    { createdAt: { $lt: cursor.createdAt } },
                    {
                        createdAt: cursor.createdAt,
                        _id: { $lt: cursor.id },
                    },
                ],
            });
        }

        const query = clauses.length === 1 ? clauses[0] : { $and: clauses };
        const docs = await collections.notifications
            .find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .toArray();
        const hasMore = docs.length > limit;
        const pageDocs = hasMore ? docs.slice(0, limit) : docs;
        const notifications = pageDocs.map(serializeNotification);
        const nextCursor = hasMore
            ? encodeNotificationCursor(pageDocs[pageDocs.length - 1])
            : null;
        const counts = await getNotificationCounts(req.user.userId);

        return res.json({
            notifications,
            nextCursor,
            hasMore,
            counts,
            unreadCount: counts.unread,
        });
    } catch (err) {
        console.error("Fetch notifications failed:", err.message);
        return res.status(500).json({ error: "Failed to load notifications." });
    }
});

router.get("/notifications/stream", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }

    const userId = req.user.userId;
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();
    res.write("retry: 5000\n\n");

    let closed = false;
    let unsubscribe = () => {};
    let heartbeat = null;

    const cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (heartbeat) clearInterval(heartbeat);
    };

    const sendEvent = (event, data) => {
        if (closed) return;
        try {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
            cleanup();
        }
    };

    unsubscribe = subscribeNotificationEvents(userId, (event) => {
        sendEvent("notification", event);
    });
    req.on("close", cleanup);
    req.on("aborted", cleanup);
    res.on("close", cleanup);
    res.on("error", cleanup);

    heartbeat = setInterval(() => {
        if (closed) return;
        try {
            res.write(": ping\n\n");
        } catch {
            cleanup();
        }
    }, 25000);
    heartbeat.unref?.();

    try {
        const counts = await getNotificationCounts(userId);
        sendEvent("sync", { counts });
    } catch (err) {
        console.error("Initialize notification stream counts failed:", err.message);
        sendEvent("sync", { counts: null });
    }
});

router.patch("/notifications/read", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const now = new Date();
        const result = await collections.notifications.updateMany(
            { userId: req.user.userId, isRead: false },
            { $set: { isRead: true, readAt: now, updatedAt: now } },
        );
        const counts = await getNotificationCounts(req.user.userId);
        if (result.modifiedCount > 0) {
            publishNotificationEvent(req.user.userId, { action: "read-all", counts });
        }
        return res.json({
            success: true,
            counts,
            unreadCount: counts.unread,
        });
    } catch (err) {
        console.error("Mark all notifications read failed:", err.message);
        return res.status(500).json({ error: "Failed to update notifications." });
    }
});

router.patch("/notifications/:id", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid notification ID." });
    }
    const parsed = notificationReadSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
        return res.status(400).json({ error: "isRead must be a boolean." });
    }

    try {
        const notificationId = new ObjectId(req.params.id);
        const existing = await collections.notifications.findOne({
            _id: notificationId,
            userId: req.user.userId,
        });
        if (!existing) {
            return res.status(404).json({ error: "Notification not found." });
        }

        const isRead = parsed.data.isRead;
        if (Boolean(existing.isRead) === isRead) {
            const counts = await getNotificationCounts(req.user.userId);
            return res.json({
                notification: serializeNotification(existing),
                counts,
                unreadCount: counts.unread,
            });
        }

        const now = new Date();
        const readAt = isRead ? existing.readAt || now : null;
        await collections.notifications.updateOne(
            { _id: notificationId, userId: req.user.userId },
            { $set: { isRead, readAt, updatedAt: now } },
        );
        const updated = { ...existing, isRead, readAt, updatedAt: now };
        const serialized = serializeNotification(updated);
        const counts = await publishNotificationCounts(req.user.userId, {
            action: "updated",
            notification: serialized,
        });

        return res.json({
            notification: serialized,
            counts,
            unreadCount: counts?.unread ?? null,
        });
    } catch (err) {
        console.error("Update notification failed:", err.message);
        return res.status(500).json({ error: "Failed to update notification." });
    }
});

router.delete("/notifications/:id", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid notification ID." });
    }

    try {
        const deleted = await collections.notifications.findOneAndDelete({
            _id: new ObjectId(req.params.id),
            userId: req.user.userId,
        });
        if (!deleted) {
            return res.status(404).json({ error: "Notification not found." });
        }
        const counts = await publishNotificationCounts(req.user.userId, {
            action: "deleted",
            notificationId: req.params.id,
        });
        return res.json({
            success: true,
            counts,
            unreadCount: counts?.unread ?? null,
        });
    } catch (err) {
        console.error("Delete notification failed:", err.message);
        return res.status(500).json({ error: "Failed to delete notification." });
    }
});

export default router;

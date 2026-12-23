import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import { requireAuth, verifyToken } from "../middleware/auth.js";
import { updateSellerProfileWithShopSlug } from "../lib/shop.js";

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
        ])
        .toArray();
    return res.json({ listings });
});

router.get("/notifications", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const notifications = await collections.notifications
        .find({ userId: req.user.userId })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();
    const unreadCount = await collections.notifications.countDocuments({
        userId: req.user.userId,
        isRead: false,
    });
    return res.json({ notifications, unreadCount });
});

router.patch("/notifications/read", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    await collections.notifications.updateMany(
        { userId: req.user.userId, isRead: false },
        { $set: { isRead: true, updatedAt: new Date() } },
    );
    return res.json({ success: true });
});

export default router;

import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import { requireAuth, verifyAdmin, verifyToken } from "../middleware/auth.js";
import {
    buildNotificationImage,
    createNotification,
} from "../lib/notifications.js";

const router = Router();
const reviewSchema = z.object({
    orderId: z.string().trim().min(1),
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().min(3).max(2000),
});

router.post("/", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const parsed = reviewSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid review." });
    if (!ObjectId.isValid(parsed.data.orderId)) return res.status(400).json({ error: "Invalid order ID." });

    try {
        const orderId = new ObjectId(parsed.data.orderId);
        const order = await collections.orders.findOne({ _id: orderId });
        if (!order) return res.status(404).json({ error: "Order not found." });
        if (order.buyerId !== req.user.userId) return res.status(403).json({ error: "Only the buyer can review this order." });
        if (order.status !== "delivered") return res.status(400).json({ error: "Reviews require a delivered order." });

        const now = new Date();
        const review = {
            orderId: orderId.toString(),
            reviewerId: req.user.userId,
            sellerId: order.sellerId,
            listingId: order.listingId,
            rating: parsed.data.rating,
            comment: parsed.data.comment,
            createdAt: now,
        };
        try {
            const result = await collections.reviews.insertOne(review);
            const listingTitle = order.listingTitle || "your listing";
            await createNotification({
                userId: order.sellerId,
                type: "review.received",
                category: "reviews",
                priority: "normal",
                title: "New review received",
                message: `You received a ${parsed.data.rating}-star review for "${listingTitle}".`,
                image: buildNotificationImage(order.listingImage, listingTitle),
                link: `/dashboard/seller/listings?listing=${order.listingId}`,
                actionLabel: "View listing",
                metadata: {
                    reviewId: result.insertedId.toString(),
                    orderId: orderId.toString(),
                    listingId: order.listingId,
                    rating: parsed.data.rating,
                },
            });
            return res.status(201).json({ review: { ...review, _id: result.insertedId } });
        } catch (err) {
            if (err.code === 11000) return res.status(409).json({ error: "This order has already been reviewed." });
            throw err;
        }
    } catch (err) {
        console.error("Failed to create review:", err.message);
        return res.status(500).json({ error: "Failed to create review." });
    }
});

router.get("/mine", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const reviews = await collections.reviews.find({ reviewerId: req.user.userId }).sort({ createdAt: -1 }).toArray();
    return res.json({ reviews });
});

router.get("/featured", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const limit = Math.min(6, Math.max(1, Number.parseInt(req.query.limit, 10) || 3));
    const reviews = await collections.reviews.aggregate([
        { $match: { rating: { $gte: 4 } } },
        { $sort: { createdAt: -1 } },
        { $limit: limit },
        {
            $lookup: {
                from: "user",
                let: { reviewerId: { $toObjectId: "$reviewerId" } },
                pipeline: [
                    { $match: { $expr: { $eq: ["$_id", "$$reviewerId"] } } },
                    { $project: { name: 1, image: 1 } },
                ],
                as: "reviewer",
            },
        },
        { $unwind: { path: "$reviewer", preserveNullAndEmptyArrays: true } },
        {
            $project: {
                rating: 1,
                comment: 1,
                createdAt: 1,
                reviewerName: "$reviewer.name",
                reviewerImage: "$reviewer.image",
            },
        },
    ]).toArray();
    return res.json({ reviews });
});

router.get("/listing/:listingId", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.listingId)) return res.status(400).json({ error: "Invalid listing ID." });
    const reviews = await collections.reviews
        .find(
            { listingId: req.params.listingId },
            { projection: { rating: 1, comment: 1, createdAt: 1, _id: 0 } },
        )
        .sort({ createdAt: -1 })
        .toArray();
    return res.json({ reviews });
});

router.delete("/:id", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid review ID." });
    await collections.reviews.deleteOne({ _id: new ObjectId(req.params.id) });
    return res.json({ success: true });
});

export default router;

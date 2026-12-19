import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, getDb, isDbConnected } from "../db/client.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";

const router = Router();
router.use(verifyToken, verifyAdmin);

router.get("/stats", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const db = getDb();
    const [
        users,
        totalSellers,
        listings,
        orders,
        reviews,
        applications,
        revenue,
        trends,
        listingTrends,
        popularCategories,
        applicationTrends,
    ] = await Promise.all([
        db.collection("user").aggregate([
            { $group: { _id: "$role", count: { $sum: 1 } } },
        ]).toArray(),
        db.collection("user").aggregate([
            {
                $lookup: {
                    from: "sellerApplications",
                    let: { userId: { $toString: "$_id" } },
                    pipeline: [
                        {
                            $match: {
                                $expr: {
                                    $and: [
                                        { $eq: ["$userId", "$$userId"] },
                                        { $eq: ["$status", "pending"] },
                                    ],
                                },
                            },
                        },
                    ],
                    as: "pendingApplications",
                },
            },
            {
                $match: {
                    $or: [
                        { role: "seller" },
                        { pendingApplications: { $ne: [] } },
                    ],
                },
            },
            { $count: "total" },
        ]).toArray(),
        db.collection("listings").aggregate([
            { $match: { deletedAt: { $exists: false } } },
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]).toArray(),
        db.collection("orders").aggregate([
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]).toArray(),
        db.collection("reviews").countDocuments(),
        db.collection("sellerApplications").aggregate([
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]).toArray(),
        db.collection("orders").aggregate([
            { $match: { paymentStatus: "paid" } },
            { $group: { _id: null, totalRevenue: { $sum: "$amount" } } },
        ]).toArray(),
        db.collection("orders").aggregate([
            { $match: { createdAt: { $exists: true } } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                    orders: { $sum: 1 },
                    revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$amount", 0] } },
                },
            },
            { $sort: { _id: 1 } },
        ]).toArray(),
        db.collection("listings").aggregate([
            { $match: { createdAt: { $exists: true }, deletedAt: { $exists: false } } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" } },
                    listings: { $sum: 1 },
                },
            },
            { $sort: { _id: 1 } },
        ]).toArray(),
        db.collection("listings").aggregate([
            { $match: { deletedAt: { $exists: false } } },
            { $group: { _id: "$categoryId", listings: { $sum: 1 } } },
            {
                $lookup: {
                    from: "categories",
                    localField: "_id",
                    foreignField: "_id",
                    as: "category",
                },
            },
            { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
            { $project: { _id: "$category.name", listings: 1 } },
            { $sort: { listings: -1 } },
            { $limit: 5 },
        ]).toArray(),
        db.collection("sellerApplications").aggregate([
            { $match: { reviewedAt: { $type: "date" } } },
            {
                $group: {
                    _id: { $dateToString: { format: "%Y-%m", date: "$reviewedAt" } },
                    approved: {
                        $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] },
                    },
                    rejected: {
                        $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] },
                    },
                },
            },
            { $sort: { _id: 1 } },
        ]).toArray(),
    ]);

    return res.json({
        stats: {
            users,
            totalSellers: totalSellers[0]?.total || 0,
            listings,
            orders,
            reviews,
            applications,
            totalRevenue: revenue[0]?.totalRevenue || 0,
            trends,
            listingTrends,
            popularCategories,
            applicationTrends,
        },
    });
});

router.get("/users", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const query = search
        ? { $or: [{ name: { $regex: search, $options: "i" } }, { email: { $regex: search, $options: "i" } }] }
        : {};
    const users = await collections.users.find(query, { projection: { password: 0 } }).sort({ createdAt: -1 }).limit(200).toArray();
    return res.json({ users });
});

router.patch("/users/:id", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid user ID." });
    const schema = z.object({
        isBanned: z.boolean().optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid update." });
    await collections.users.updateOne(
        { _id: new ObjectId(req.params.id) },
        { $set: { ...parsed.data, updatedAt: new Date() } },
    );
    return res.json({ success: true });
});

router.get("/listings", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const query = status ? { status, deletedAt: { $exists: false } } : { deletedAt: { $exists: false } };
    const listings = await collections.listings.find(query).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ listings });
});

router.get("/categories", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const categories = await collections.categories.find({}).sort({ name: 1 }).toArray();
    return res.json({ categories });
});

router.post("/categories", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const schema = z.object({
        name: z.string().trim().min(2).max(80),
        description: z.string().trim().max(500).optional(),
        image: z.string().trim().optional(),
        isActive: z.boolean().default(true),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid category." });
    const result = await collections.categories.insertOne({ ...parsed.data, createdAt: new Date() });
    return res.status(201).json({ category: { ...parsed.data, _id: result.insertedId } });
});

router.patch("/categories/:id", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid category ID." });
    const schema = z.object({
        name: z.string().trim().min(2).max(80).optional(),
        description: z.string().trim().max(500).optional(),
        image: z.string().trim().optional(),
        isActive: z.boolean().optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid category." });
    await collections.categories.updateOne({ _id: new ObjectId(req.params.id) }, { $set: parsed.data });
    return res.json({ success: true });
});

router.delete("/categories/:id", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid category ID." });
    const categoryId = new ObjectId(req.params.id);
    const attached = await collections.listings.findOne({ categoryId, deletedAt: { $exists: false } });
    if (attached) return res.status(409).json({ error: "Category has listings attached." });
    await collections.categories.deleteOne({ _id: categoryId });
    return res.json({ success: true });
});

router.get("/orders", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const orders = await collections.orders.find({}).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ orders });
});

router.get("/payments", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const payments = await collections.payments.find({}).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ payments });
});

router.get("/reviews", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const reviews = await collections.reviews.find({}).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ reviews });
});

export default router;

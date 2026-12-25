import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, getDb, isDbConnected } from "../db/client.js";
import { verifyAdmin, verifyToken } from "../middleware/auth.js";
import { ensureUserShopSlug } from "../lib/shop.js";
import {
    buildNotificationImage,
    createNotification,
} from "../lib/notifications.js";

const router = Router();
router.use(verifyToken, verifyAdmin);

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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
        ? { $or: [{ name: { $regex: escapeRegex(search), $options: "i" } }, { email: { $regex: escapeRegex(search), $options: "i" } }] }
        : {};
    const users = await collections.users.find(query, { projection: { password: 0 } }).sort({ createdAt: -1 }).limit(200).toArray();
    return res.json({ users });
});

router.patch("/users/:id", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid user ID." });
    const schema = z.object({
        isBanned: z.boolean().optional(),
        role: z.enum(["user", "seller", "admin"]).optional(),
        sellerStatus: z.enum(["", "pending", "approved", "rejected", "suspended"]).optional(),
        status: z.enum(["active", "suspended"]).optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid update." });
    const userId = new ObjectId(req.params.id);
    const existing = await collections.users.findOne(
        { _id: userId },
        {
            projection: {
                role: 1,
                sellerStatus: 1,
                shopSlug: 1,
                businessName: 1,
                name: 1,
            },
        },
    );
    const update = { ...parsed.data, updatedAt: new Date() };
    const nextRole = parsed.data.role ?? existing?.role;
    const nextSellerStatus =
        parsed.data.sellerStatus ?? existing?.sellerStatus;
    if (
        existing &&
        nextRole === "seller" &&
        nextSellerStatus === "approved" &&
        !existing.shopSlug
    ) {
        await ensureUserShopSlug(
            userId,
            existing.businessName || existing.name || "",
        );
    }
    await collections.users.updateOne(
        { _id: userId },
        { $set: update },
    );
    return res.json({ success: true });
});

router.get("/sellers/:id/details", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid seller ID." });
    const sellerId = new ObjectId(req.params.id);
    const [seller, listings, sales] = await Promise.all([
        collections.users.findOne(
            { _id: sellerId, role: "seller" },
            { projection: { password: 0 } },
        ),
        collections.listings.find({ sellerId, deletedAt: { $exists: false } }).sort({ createdAt: -1 }).limit(100).toArray(),
        collections.orders.find({ sellerId: req.params.id }).sort({ createdAt: -1 }).limit(100).toArray(),
    ]);
    if (!seller) return res.status(404).json({ error: "Seller not found." });
    return res.json({ seller, listings, sales });
});

router.get("/listings", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const sort = typeof req.query.sort === "string" ? req.query.sort : "newest";
    const query = { deletedAt: { $exists: false } };
    if (status) query.status = status;
    if (search) {
        const regex = { $regex: escapeRegex(search), $options: "i" };
        query.$or = [{ title: regex }, { description: regex }];
    }
    const sortSpec =
        sort === "priceAsc"
            ? { price: 1, createdAt: -1 }
            : sort === "priceDesc"
              ? { price: -1, createdAt: -1 }
              : sort === "popularity"
                ? { views: -1, createdAt: -1 }
                : { createdAt: -1 };
    const listings = await collections.listings
        .aggregate([
            { $match: query },
            { $sort: sortSpec },
            { $limit: 500 },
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
            {
                $unwind: {
                    path: "$seller",
                    preserveNullAndEmptyArrays: true,
                },
            },
            {
                $project: {
                    "seller.password": 0,
                    "seller.wishlist": 0,
                },
            },
        ])
        .toArray();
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
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const paymentStatus = typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const from = typeof req.query.from === "string" ? req.query.from : "";
    const to = typeof req.query.to === "string" ? req.query.to : "";
    const fromDate = from ? new Date(`${from}T00:00:00.000Z`) : null;
    const toDate = to ? new Date(`${to}T23:59:59.999Z`) : null;
    if (
        (from && Number.isNaN(fromDate?.getTime())) ||
        (to && Number.isNaN(toDate?.getTime())) ||
        (fromDate && toDate && fromDate > toDate)
    ) {
        return res.status(400).json({ error: "Invalid order date range." });
    }
    const query = {};
    if (status) query.status = status;
    if (paymentStatus) query.paymentStatus = paymentStatus;
    if (fromDate || toDate) {
        query.createdAt = {};
        if (fromDate) query.createdAt.$gte = fromDate;
        if (toDate) query.createdAt.$lte = toDate;
    }
    if (search) {
        query.$or = [
            { _id: ObjectId.isValid(search) ? new ObjectId(search) : null },
            { buyerId: { $regex: escapeRegex(search), $options: "i" } },
            { sellerId: { $regex: escapeRegex(search), $options: "i" } },
            { listingTitle: { $regex: escapeRegex(search), $options: "i" } },
        ];
    }
    const orders = await collections.orders.find(query).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ orders });
});

router.patch("/orders/:id/refund", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid order ID." });
    if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: "Stripe refund is not configured." });
    const orderId = new ObjectId(req.params.id);
    const order = await collections.orders.findOne({ _id: orderId });
    if (!order) return res.status(404).json({ error: "Order not found." });
    if (order.paymentStatus !== "paid") return res.status(400).json({ error: "Only paid orders can be refunded." });
    const payment = await collections.payments.findOne({ orderId: orderId.toString(), status: "paid" });
    if (!payment?.gatewayResponse?.payment_intent) {
        return res.status(400).json({ error: "Stripe payment intent was not found." });
    }

    const claimed = await collections.orders.findOneAndUpdate(
        {
            _id: orderId,
            paymentStatus: "paid",
            refundingAt: { $exists: false },
        },
        { $set: { refundingAt: new Date() } },
        { returnDocument: "after" },
    );
    if (!claimed) {
        return res.status(409).json({ error: "This refund is already being processed." });
    }

    let refundCompleted = false;
    try {
        const Stripe = (await import("stripe")).default;
        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
        await stripe.refunds.create({ payment_intent: payment.gatewayResponse.payment_intent });
        refundCompleted = true;
        const now = new Date();
        const orderIdString = orderId.toString();
        const listingRestore = ObjectId.isValid(order.listingId)
            ? collections.listings.updateOne(
                  {
                      _id: new ObjectId(order.listingId),
                      status: "sold",
                      deletedAt: { $exists: false },
                      $or: [
                          { soldOrderId: orderIdString },
                          { soldOrderId: { $exists: false } },
                      ],
                  },
                  {
                      $set: { status: "approved", updatedAt: now },
                      $unset: {
                          reservedOrderId: "",
                          reservedAt: "",
                          soldOrderId: "",
                      },
                  },
              )
            : Promise.resolve();
        await Promise.all([
            collections.orders.updateOne(
                { _id: orderId },
                {
                    $set: { status: "refunded", paymentStatus: "refunded", updatedAt: now },
                    $unset: { refundingAt: "" },
                },
            ),
            collections.payments.updateOne(
                { orderId: orderIdString },
                { $set: { status: "refunded", updatedAt: now } },
            ),
            listingRestore,
        ]);

        const listingTitle = order.listingTitle || "Marketplace order";
        const amountLabel = `${Number(order.amount || 0).toLocaleString("en-BD")} BDT`;
        const image = buildNotificationImage(order.listingImage, listingTitle);
        const metadata = {
            orderId: orderIdString,
            listingId: order.listingId,
            amount: order.amount,
            paymentStatus: "refunded",
        };
        await Promise.all([
            createNotification({
                userId: order.buyerId,
                type: "payment.refunded",
                category: "payments",
                priority: "high",
                title: "Payment refunded",
                message: `Your payment of ${amountLabel} for "${listingTitle}" was refunded.`,
                image,
                link: `/dashboard/user/orders/${orderIdString}`,
                actionLabel: "View order",
                metadata,
            }),
            createNotification({
                userId: order.sellerId,
                type: "payment.refunded",
                category: "payments",
                priority: "high",
                title: "Order refunded",
                message: `The payment for "${listingTitle}" was refunded to the buyer.`,
                image,
                link: `/dashboard/seller/sales?order=${orderIdString}`,
                actionLabel: "View sale",
                metadata,
            }),
        ]);
        return res.json({ success: true });
    } catch (err) {
        if (!refundCompleted) {
            await collections.orders.updateOne(
                { _id: orderId },
                { $unset: { refundingAt: "" } },
            ).catch(() => {});
        }
        console.error("Stripe refund failed:", err.message);
        return res.status(502).json({ error: "Stripe refund failed." });
    }
});

router.get("/payments", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const query = {};
    if (status) query.status = status;
    if (search) {
        query.$or = [
            { transactionId: { $regex: escapeRegex(search), $options: "i" } },
            { orderId: { $regex: escapeRegex(search), $options: "i" } },
        ];
    }
    const payments = await collections.payments.find(query).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ payments });
});

router.get("/reviews", async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const reviews = await collections.reviews.find({}).sort({ createdAt: -1 }).limit(500).toArray();
    return res.json({ reviews });
});

export default router;

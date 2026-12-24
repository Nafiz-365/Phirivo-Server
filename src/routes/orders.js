import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import {
    requireApprovedSeller,
    requireAuth,
    verifyToken,
} from "../middleware/auth.js";
import { getOrderStatusTransitionError } from "../lib/order-status.js";
import {
    buildNotificationImage,
    createNotification,
} from "../lib/notifications.js";

const router = Router();
const createOrderSchema = z.object({
    listingId: z.string().trim().min(1),
    shippingAddress: z.object({
        name: z.string().trim().min(2).max(120),
        phone: z.string().trim().min(6).max(30),
        address: z.string().trim().min(10).max(500),
    }).strict(),
});

router.get("/mine/stats", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const [orderResults, recentReviews, user] = await Promise.all([
            collections.orders.aggregate([
                { $match: { buyerId: req.user.userId } },
                {
                    $facet: {
                        summary: [
                            {
                                $group: {
                                    _id: null,
                                    totalOrders: { $sum: 1 },
                                    amountSpent: {
                                        $sum: {
                                            $cond: [
                                                { $eq: ["$paymentStatus", "paid"] },
                                                "$amount",
                                                0,
                                            ],
                                        },
                                    },
                                },
                            },
                        ],
                        recentOrders: [
                            { $sort: { createdAt: -1 } },
                            { $limit: 5 },
                            {
                                $project: {
                                    listingTitle: 1,
                                    amount: 1,
                                    status: 1,
                                    paymentStatus: 1,
                                    createdAt: 1,
                                },
                            },
                        ],
                    },
                },
            ]).toArray(),
            collections.reviews
                .find(
                    { reviewerId: req.user.userId },
                    { projection: { rating: 1, comment: 1, createdAt: 1 } },
                )
                .sort({ createdAt: -1 })
                .limit(5)
                .toArray(),
            collections.users.findOne(
                { _id: new ObjectId(req.user.userId) },
                { projection: { wishlist: 1 } },
            ),
        ]);
        const summary = orderResults[0]?.summary?.[0];
        return res.json({
            stats: {
                totalOrders: summary?.totalOrders || 0,
                amountSpent: summary?.amountSpent || 0,
                wishlistCount: user?.wishlist?.length || 0,
                recentOrders: orderResults[0]?.recentOrders || [],
                recentReviews,
            },
        });
    } catch (err) {
        console.error("Failed to fetch buyer dashboard statistics:", err.message);
        return res.status(500).json({ error: "Failed to fetch dashboard statistics." });
    }
});

router.get("/sales/stats", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const [listingResults, orderResults] = await Promise.all([
            collections.listings.aggregate([
                {
                    $match: {
                        sellerId: new ObjectId(req.user.userId),
                        deletedAt: { $exists: false },
                    },
                },
                {
                    $facet: {
                        summary: [{ $count: "totalListings" }],
                        statuses: [
                            { $group: { _id: "$status", count: { $sum: 1 } } },
                        ],
                    },
                },
            ]).toArray(),
            collections.orders.aggregate([
                { $match: { sellerId: req.user.userId } },
                {
                    $facet: {
                        summary: [
                            {
                                $group: {
                                    _id: null,
                                    totalOrders: { $sum: 1 },
                                    totalRevenue: {
                                        $sum: {
                                            $cond: [
                                                { $eq: ["$paymentStatus", "paid"] },
                                                "$amount",
                                                0,
                                            ],
                                        },
                                    },
                                    pendingShipments: {
                                        $sum: {
                                            $cond: [
                                                { $eq: ["$status", "confirmed"] },
                                                1,
                                                0,
                                            ],
                                        },
                                    },
                                },
                            },
                        ],
                        recentOrders: [
                            { $sort: { createdAt: -1 } },
                            { $limit: 5 },
                            {
                                $project: {
                                    listingTitle: 1,
                                    listingImage: 1,
                                    amount: 1,
                                    status: 1,
                                    paymentStatus: 1,
                                    createdAt: 1,
                                    buyerName: "$shippingAddress.name",
                                },
                            },
                        ],
                    },
                },
            ]).toArray(),
        ]);
        const listingResult = listingResults[0];
        const orderSummary = orderResults[0]?.summary?.[0];
        return res.json({
            stats: {
                totalListings: listingResult?.summary?.[0]?.totalListings || 0,
                listingStatuses: listingResult?.statuses || [],
                totalOrders: orderSummary?.totalOrders || 0,
                totalRevenue: orderSummary?.totalRevenue || 0,
                pendingShipments: orderSummary?.pendingShipments || 0,
                recentOrders: orderResults[0]?.recentOrders || [],
            },
        });
    } catch (err) {
        console.error("Failed to fetch seller dashboard statistics:", err.message);
        return res.status(500).json({ error: "Failed to fetch dashboard statistics." });
    }
});

router.post("/", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    const parsed = createOrderSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid order data." });
    if (!ObjectId.isValid(parsed.data.listingId)) return res.status(400).json({ error: "Invalid listing ID." });

    try {
        const listingId = new ObjectId(parsed.data.listingId);
        const listing = await collections.listings.findOne({
            _id: listingId,
            status: "approved",
            deletedAt: { $exists: false },
        });
        if (!listing) return res.status(404).json({ error: "Listing not found." });
        if (listing.sellerId.toString() === req.user.userId) {
            return res.status(400).json({ error: "You cannot purchase your own listing." });
        }

        const existing = await collections.orders.findOne({
            buyerId: req.user.userId,
            listingId: listingId.toString(),
            status: { $nin: ["cancelled", "refunded"] },
        });
        if (existing) return res.status(409).json({ error: "An active order already exists for this listing." });

        const now = new Date();
        const order = {
            buyerId: req.user.userId,
            sellerId: listing.sellerId.toString(),
            listingId: listingId.toString(),
            listingTitle: listing.title,
            listingImage: listing.images?.[0] || "",
            listingPrice: listing.price,
            amount: listing.price,
            status: "pending",
            paymentStatus: "unpaid",
            shippingAddress: parsed.data.shippingAddress,
            createdAt: now,
            updatedAt: now,
        };
        const result = await collections.orders.insertOne(order);
        const orderId = result.insertedId.toString();
        await createNotification({
            userId: order.sellerId,
            type: "order.created",
            category: "orders",
            priority: "high",
            title: "New order received",
            message: `${order.shippingAddress?.name || "A buyer"} placed an order for "${order.listingTitle}".`,
            image: buildNotificationImage(
                order.listingImage,
                order.listingTitle,
            ),
            link: `/dashboard/seller/sales?order=${orderId}`,
            actionLabel: "View sale",
            metadata: {
                orderId,
                listingId: order.listingId,
                buyerId: order.buyerId,
                amount: order.amount,
                status: order.status,
            },
        });
        return res.status(201).json({ order: { ...order, _id: result.insertedId } });
    } catch (err) {
        console.error("Failed to create order:", err.message);
        return res.status(500).json({ error: "Failed to create order." });
    }
});

router.get("/mine", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const orders = await collections.orders.find({ buyerId: req.user.userId }).sort({ createdAt: -1 }).toArray();
        return res.json({ orders });
    } catch (err) {
        console.error("Failed to fetch buyer orders:", err.message);
        return res.status(500).json({ error: "Failed to fetch orders." });
    }
});

router.get("/sales", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    try {
        const orders = await collections.orders.find({ sellerId: req.user.userId }).sort({ createdAt: -1 }).toArray();
        return res.json({ orders });
    } catch (err) {
        console.error("Failed to fetch sales:", err.message);
        return res.status(500).json({ error: "Failed to fetch sales." });
    }
});

router.get("/:id", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid order ID." });
    try {
        const order = await collections.orders.findOne({ _id: new ObjectId(req.params.id) });
        if (!order) return res.status(404).json({ error: "Order not found." });
        const allowed = order.buyerId === req.user.userId || order.sellerId === req.user.userId || req.user.role === "admin";
        if (!allowed) return res.status(403).json({ error: "Forbidden: order access required." });
        return res.json({ order });
    } catch (err) {
        console.error("Failed to fetch order:", err.message);
        return res.status(500).json({ error: "Failed to fetch order." });
    }
});

router.patch("/:id/status", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid order ID." });
    const status = req.body.status;
    if (!["shipped", "delivered", "cancelled", "refunded"].includes(status)) {
        return res.status(400).json({ error: "Invalid order status." });
    }
    try {
        const orderId = new ObjectId(req.params.id);
        const order = await collections.orders.findOne({ _id: orderId });
        if (!order) return res.status(404).json({ error: "Order not found." });

        const transitionError = getOrderStatusTransitionError(
            order,
            req.user,
            status,
        );
        if (transitionError) {
            return res
                .status(transitionError.statusCode)
                .json({ error: transitionError.message });
        }

        const now = new Date();
        await collections.orders.updateOne({ _id: orderId }, { $set: { status, updatedAt: now } });

        const orderIdString = orderId.toString();
        const listingTitle = order.listingTitle || "Marketplace order";
        const image = buildNotificationImage(
            order.listingImage,
            listingTitle,
        );
        const buyerLink = `/dashboard/user/orders/${orderIdString}`;
        const sellerLink = `/dashboard/seller/sales?order=${orderIdString}`;
        const metadata = {
            orderId: orderIdString,
            listingId: order.listingId,
            status,
        };

        if (status === "shipped") {
            await createNotification({
                userId: order.buyerId,
                type: "order.shipped",
                category: "orders",
                priority: "normal",
                title: "Order shipped",
                message: `"${listingTitle}" is on the way. Mark it delivered when it arrives.`,
                image,
                link: buyerLink,
                actionLabel: "View order",
                metadata,
            });
        } else if (status === "delivered") {
            await createNotification({
                userId: order.sellerId,
                type: "order.delivered",
                category: "orders",
                priority: "normal",
                title: "Order delivered",
                message: `"${listingTitle}" was marked as delivered by the buyer.`,
                image,
                link: sellerLink,
                actionLabel: "View sale",
                metadata,
            });
        } else if (status === "cancelled") {
            const notifications = [
                createNotification({
                    userId: order.sellerId,
                    type: "order.cancelled",
                    category: "orders",
                    priority: "normal",
                    title: "Order cancelled",
                    message: `The order for "${listingTitle}" was cancelled.`,
                    image,
                    link: sellerLink,
                    actionLabel: "View sale",
                    metadata,
                }),
            ];
            if (
                req.user.role === "admin" &&
                req.user.userId !== order.buyerId
            ) {
                notifications.push(
                    createNotification({
                        userId: order.buyerId,
                        type: "order.cancelled",
                        category: "orders",
                        priority: "normal",
                        title: "Order cancelled",
                        message: `Your order for "${listingTitle}" was cancelled by an admin.`,
                        image,
                        link: buyerLink,
                        actionLabel: "View order",
                        metadata,
                    }),
                );
            }
            await Promise.all(notifications);
        }

        return res.json({ order: { ...order, status, updatedAt: now } });
    } catch (err) {
        console.error("Failed to update order:", err.message);
        return res.status(500).json({ error: "Failed to update order." });
    }
});

export default router;

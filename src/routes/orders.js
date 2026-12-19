import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import { requireAuth, verifyToken } from "../middleware/auth.js";

const router = Router();
const createOrderSchema = z.object({
    listingId: z.string().trim().min(1),
    shippingAddress: z.object({
        name: z.string().trim().min(2).max(120),
        phone: z.string().trim().min(6).max(30),
        address: z.string().trim().min(10).max(500),
    }).strict(),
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

router.get("/sales", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (req.user.role !== "seller") return res.status(403).json({ error: "Seller access required." });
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

        if (status === "shipped" && (order.sellerId !== req.user.userId || req.user.role !== "seller")) {
            return res.status(403).json({ error: "Only the seller can mark an order shipped." });
        }
        if (status === "delivered" && order.buyerId !== req.user.userId) {
            return res.status(403).json({ error: "Only the buyer can mark an order delivered." });
        }
        if (status === "cancelled" && order.buyerId !== req.user.userId && req.user.role !== "admin") {
            return res.status(403).json({ error: "Only the buyer or admin can cancel this order." });
        }
        if (status === "refunded" && req.user.role !== "admin") {
            return res.status(403).json({ error: "Admin access required." });
        }

        const now = new Date();
        await collections.orders.updateOne({ _id: orderId }, { $set: { status, updatedAt: now } });
        if (status === "delivered" || status === "cancelled") {
            await collections.listings.updateOne(
                { _id: new ObjectId(order.listingId) },
                { $set: { status: status === "delivered" ? "sold" : "approved", updatedAt: now } },
            );
        }
        return res.json({ order: { ...order, status, updatedAt: now } });
    } catch (err) {
        console.error("Failed to update order:", err.message);
        return res.status(500).json({ error: "Failed to update order." });
    }
});

export default router;

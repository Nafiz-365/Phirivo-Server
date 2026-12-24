import { Router } from "express";
import { ObjectId } from "mongodb";
import Stripe from "stripe";
import { collections, getClient, isDbConnected } from "../db/client.js";
import { requireAuth, verifyToken } from "../middleware/auth.js";
import {
    buildNotificationImage,
    createNotification,
} from "../lib/notifications.js";

const router = Router();

router.post("/initiate", verifyToken, requireAuth, async (req, res) => {
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!ObjectId.isValid(req.body.orderId)) return res.status(400).json({ error: "Invalid order ID." });
    if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: "Stripe is not configured." });

    try {
        const order = await collections.orders.findOne({ _id: new ObjectId(req.body.orderId) });
        if (!order) return res.status(404).json({ error: "Order not found." });
        if (order.buyerId !== req.user.userId) return res.status(403).json({ error: "Only the buyer can pay for this order." });
        if (order.paymentStatus === "paid") return res.status(409).json({ error: "This order has already been paid." });
        if (order.status !== "pending" || order.paymentStatus !== "unpaid") {
            return res.status(400).json({ error: "Payment cannot be initiated for this order." });
        }

        const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
        const clientUrl = process.env.CLIENT_URL || "http://localhost:3000";
        const session = await stripe.checkout.sessions.create({
            mode: "payment",
            payment_method_types: ["card"],
            line_items: [{
                quantity: 1,
                price_data: {
                    currency: "bdt",
                    unit_amount: Math.round(order.amount * 100),
                    product_data: {
                        name: order.listingTitle,
                        description: "Secure Phirivo marketplace purchase",
                    },
                },
            }],
            metadata: { orderId: order._id.toString() },
            success_url: `${clientUrl}/dashboard/user/orders/${order._id.toString()}?payment=success`,
            cancel_url: `${clientUrl}/dashboard/user/orders/${order._id.toString()}?payment=cancelled`,
        });

        await collections.payments.updateOne(
            { orderId: order._id.toString(), status: "pending" },
            {
                $setOnInsert: {
                    orderId: order._id.toString(),
                    transactionId: session.id,
                    amount: order.amount,
                    method: "stripe",
                    status: "pending",
                    gatewayResponse: {},
                    createdAt: new Date(),
                },
            },
            { upsert: true },
        );
        return res.json({ url: session.url });
    } catch (err) {
        console.error("Stripe checkout failed:", err.message);
        return res.status(500).json({ error: "Failed to initiate secure payment." });
    }
});

router.post("/webhook", async (req, res) => {
    if (!process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).json({ error: "Stripe webhook is not configured." });
    if (!isDbConnected()) return res.status(503).json({ error: "Database not connected." });
    if (!process.env.STRIPE_SECRET_KEY) return res.status(503).json({ error: "Stripe is not configured." });

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    let event;
    try {
        event = stripe.webhooks.constructEvent(
            req.body,
            req.headers["stripe-signature"],
            process.env.STRIPE_WEBHOOK_SECRET,
        );
    } catch (err) {
        console.error("Stripe signature verification failed:", err.message);
        return res.status(400).json({ error: "Invalid Stripe signature." });
    }

    if (event.type === "checkout.session.completed") {
        const session = event.data.object;
        const orderId = session.metadata?.orderId;
        if (!ObjectId.isValid(orderId)) return res.status(400).json({ error: "Invalid order metadata." });
        if (
            session.mode !== "payment" ||
            session.payment_status !== "paid" ||
            session.currency !== "bdt"
        ) {
            return res.status(400).json({ error: "Stripe session is not a valid paid BDT checkout." });
        }
        try {
            const order = await collections.orders.findOne({ _id: new ObjectId(orderId) });
            if (!order) return res.status(404).json({ error: "Order not found." });
            if (order.paymentStatus === "paid") return res.json({ received: true });
            if (
                order.status !== "pending" ||
                order.paymentStatus !== "unpaid" ||
                session.amount_total !== Math.round(order.amount * 100)
            ) {
                return res.status(409).json({ error: "Stripe session does not match a payable order." });
            }

            const now = new Date();
            const mongoClient = getClient();
            if (!mongoClient) {
                return res.status(503).json({
                    error: "Payment processing unavailable — database not connected.",
                });
            }

            const transaction = mongoClient.startSession();
            let paymentProcessed = false;
            try {
                await transaction.withTransaction(
                    async () => {
                        const currentOrder = await collections.orders.findOne(
                            { _id: order._id },
                            { session: transaction },
                        );
                        if (!currentOrder || currentOrder.paymentStatus === "paid") {
                            return;
                        }

                        await collections.payments.updateOne(
                            { orderId, status: "pending" },
                            {
                                $set: {
                                    transactionId:
                                        session.payment_intent?.toString() ||
                                        session.id,
                                    status: "paid",
                                    amount: order.amount,
                                    gatewayResponse: session,
                                    createdAt: now,
                                },
                            },
                            { upsert: true, session: transaction },
                        );
                        await collections.orders.updateOne(
                            { _id: order._id },
                            {
                                $set: {
                                    paymentStatus: "paid",
                                    status: "confirmed",
                                    updatedAt: now,
                                },
                            },
                            { session: transaction },
                        );
                        await collections.listings.updateOne(
                            { _id: new ObjectId(order.listingId) },
                            {
                                $set: {
                                    status: "sold",
                                    updatedAt: now,
                                },
                            },
                            { session: transaction },
                        );
                        paymentProcessed = true;
                    },
                    {
                        readPreference: "primary",
                        readConcern: { level: "snapshot" },
                        writeConcern: { w: "majority" },
                    },
                );
            } finally {
                await transaction.endSession();
            }

            if (paymentProcessed) {
                const orderIdString = order._id.toString();
                const listingTitle = order.listingTitle || "Marketplace order";
                const amountLabel = `${Number(order.amount || 0).toLocaleString("en-BD")} BDT`;
                const image = buildNotificationImage(
                    order.listingImage,
                    listingTitle,
                );
                const metadata = {
                    orderId: orderIdString,
                    listingId: order.listingId,
                    amount: order.amount,
                    paymentStatus: "paid",
                };
                await Promise.all([
                    createNotification({
                        userId: order.buyerId,
                        type: "payment.paid",
                        category: "payments",
                        priority: "high",
                        title: "Payment successful",
                        message: `Your payment of ${amountLabel} for "${listingTitle}" was received.`,
                        image,
                        link: `/dashboard/user/orders/${orderIdString}`,
                        actionLabel: "View order",
                        metadata,
                    }),
                    createNotification({
                        userId: order.sellerId,
                        type: "payment.paid",
                        category: "payments",
                        priority: "high",
                        title: "Payment received",
                        message: `You received ${amountLabel} for "${listingTitle}".`,
                        image,
                        link: `/dashboard/seller/sales?order=${orderIdString}`,
                        actionLabel: "View sale",
                        metadata,
                    }),
                ]);
            }
        } catch (err) {
            console.error("Failed to process Stripe webhook:", err.message);
            return res.status(500).json({ error: "Webhook processing failed." });
        }
    }
    return res.json({ received: true });
});

export default router;

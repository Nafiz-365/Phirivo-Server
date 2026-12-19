export function getOrderStatusTransitionError(order, actor, nextStatus) {
    if (nextStatus === "shipped") {
        if (
            actor.role !== "seller" ||
            actor.sellerStatus !== "approved" ||
            order.sellerId !== actor.userId
        ) {
            return {
                statusCode: 403,
                message: "Only the approved seller can ship this order.",
            };
        }
        if (order.status !== "confirmed" || order.paymentStatus !== "paid") {
            return {
                statusCode: 400,
                message: "Only paid, confirmed orders can be shipped.",
            };
        }
        return null;
    }

    if (nextStatus === "delivered") {
        if (order.buyerId !== actor.userId) {
            return {
                statusCode: 403,
                message: "Only the buyer can mark this order delivered.",
            };
        }
        if (order.status !== "shipped" || order.paymentStatus !== "paid") {
            return {
                statusCode: 400,
                message: "Only paid, shipped orders can be marked delivered.",
            };
        }
        return null;
    }

    if (nextStatus === "cancelled") {
        if (order.buyerId !== actor.userId && actor.role !== "admin") {
            return {
                statusCode: 403,
                message: "Only the buyer or admin can cancel this order.",
            };
        }
        if (order.status !== "pending" || order.paymentStatus === "paid") {
            return {
                statusCode: 400,
                message: "Only unpaid pending orders can be cancelled.",
            };
        }
        return null;
    }

    return {
        statusCode: 400,
        message: "Refunds must be processed through the payment gateway.",
    };
}

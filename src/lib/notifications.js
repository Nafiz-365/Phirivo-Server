import { ObjectId } from "mongodb";
import { collections, isDbConnected } from "../db/client.js";
import { publishNotificationEvent } from "./notification-events.js";

export const NOTIFICATION_CATEGORIES = [
    "orders",
    "payments",
    "listings",
    "account",
    "reviews",
    "system",
];

const CATEGORY_SET = new Set(NOTIFICATION_CATEGORIES);
const PRIORITY_SET = new Set(["low", "normal", "high"]);

const CATEGORY_PATTERNS = [
    ["orders", /^(order$|order\.)/],
    ["payments", /^(payment$|payment\.|refund$|refund\.)/],
    ["listings", /^(listing$|listing_status$|listing\.)/],
    ["account", /^(seller_application$|seller_application\.|account\.)/],
    ["reviews", /^review(\.|$)/],
];

const LEGACY_CATEGORY_PATTERNS = {
    orders: "^(order$|order\\.)",
    payments: "^(payment$|payment\\.|refund$|refund\\.)",
    listings: "^(listing$|listing_status$|listing\\.)",
    account: "^(seller_application$|seller_application\\.|account\\.)",
    reviews: "^review(\\.|$)",
    system: "^system(\\.|$)",
};

const NORMALIZED_CATEGORY_EXPRESSION = {
    $switch: {
        branches: [
            {
                case: { $in: ["$category", NOTIFICATION_CATEGORIES] },
                then: "$category",
            },
            {
                case: {
                    $regexMatch: {
                        input: { $ifNull: ["$type", ""] },
                        regex: LEGACY_CATEGORY_PATTERNS.orders,
                    },
                },
                then: "orders",
            },
            {
                case: {
                    $regexMatch: {
                        input: { $ifNull: ["$type", ""] },
                        regex: LEGACY_CATEGORY_PATTERNS.payments,
                    },
                },
                then: "payments",
            },
            {
                case: {
                    $regexMatch: {
                        input: { $ifNull: ["$type", ""] },
                        regex: LEGACY_CATEGORY_PATTERNS.listings,
                    },
                },
                then: "listings",
            },
            {
                case: {
                    $regexMatch: {
                        input: { $ifNull: ["$type", ""] },
                        regex: LEGACY_CATEGORY_PATTERNS.account,
                    },
                },
                then: "account",
            },
            {
                case: {
                    $regexMatch: {
                        input: { $ifNull: ["$type", ""] },
                        regex: LEGACY_CATEGORY_PATTERNS.reviews,
                    },
                },
                then: "reviews",
            },
        ],
        default: "system",
    },
};

export function deriveNotificationCategory(type = "") {
    const value = String(type);
    for (const [category, pattern] of CATEGORY_PATTERNS) {
        if (pattern.test(value)) return category;
    }
    return "system";
}

export function normalizeNotificationCategory(category, type) {
    if (CATEGORY_SET.has(category)) return category;
    return deriveNotificationCategory(type);
}

export function normalizeNotificationImage(image) {
    if (!image) return null;
    if (typeof image === "string") {
        const url = image.trim();
        if (!/^https?:\/\//i.test(url)) return null;
        return { url, alt: "" };
    }
    if (typeof image === "object" && typeof image.url === "string") {
        const url = image.url.trim();
        if (!/^https?:\/\//i.test(url)) return null;
        return {
            url,
            alt:
                typeof image.alt === "string"
                    ? image.alt.slice(0, 180)
                    : "",
        };
    }
    return null;
}

export function sanitizeNotificationLink(link, fallback = "/dashboard") {
    if (
        typeof link === "string" &&
        link.startsWith("/") &&
        !link.startsWith("//")
    ) {
        return link.slice(0, 1000);
    }
    if (
        typeof fallback === "string" &&
        fallback.startsWith("/") &&
        !fallback.startsWith("//")
    ) {
        return fallback.slice(0, 1000);
    }
    return "/dashboard";
}

export function buildNotificationImage(url, alt = "") {
    if (typeof url !== "string" || !url.trim()) return null;
    return normalizeNotificationImage({ url, alt });
}

function normalizePriority(priority) {
    return PRIORITY_SET.has(priority) ? priority : "normal";
}

function toIsoString(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function serializeNotification(doc) {
    if (!doc) return null;
    const createdAt = toIsoString(doc.createdAt) || new Date().toISOString();
    const updatedAt = toIsoString(doc.updatedAt) || createdAt;
    const link =
        typeof doc.link === "string" &&
        doc.link.startsWith("/") &&
        !doc.link.startsWith("//")
            ? doc.link
            : null;

    return {
        _id: doc._id?.toString?.() ?? String(doc._id),
        type: doc.type || "system",
        category: normalizeNotificationCategory(doc.category, doc.type),
        priority: normalizePriority(doc.priority),
        title: doc.title || "Notification",
        message: doc.message || "",
        image: normalizeNotificationImage(doc.image),
        link,
        actionLabel:
            typeof doc.actionLabel === "string" && doc.actionLabel.trim()
                ? doc.actionLabel.trim()
                : null,
        metadata:
            doc.metadata && typeof doc.metadata === "object"
                ? doc.metadata
                : {},
        isRead: Boolean(doc.isRead),
        readAt: toIsoString(doc.readAt),
        createdAt,
        updatedAt,
    };
}

export function notificationCategoryCondition(category) {
    if (!CATEGORY_SET.has(category)) return null;
    const legacyPattern = LEGACY_CATEGORY_PATTERNS[category];
    return {
        $or: [
            { category },
            {
                $and: [
                    {
                        $or: [
                            { category: { $exists: false } },
                            { category: null },
                        ],
                    },
                    {
                        type: {
                            $regex: legacyPattern,
                        },
                    },
                ],
            },
        ],
    };
}

export function encodeNotificationCursor(doc) {
    if (!doc?.createdAt || !doc?._id) return null;
    const createdAt = new Date(doc.createdAt);
    if (Number.isNaN(createdAt.getTime())) return null;
    return Buffer.from(
        `${createdAt.toISOString()}|${doc._id.toString()}`,
        "utf8",
    ).toString("base64url");
}

export function decodeNotificationCursor(rawCursor) {
    if (typeof rawCursor !== "string" || !rawCursor) return null;
    try {
        const decoded = Buffer.from(rawCursor, "base64url").toString("utf8");
        const separator = decoded.indexOf("|");
        if (separator <= 0) return null;
        const iso = decoded.slice(0, separator);
        const id = decoded.slice(separator + 1);
        const createdAt = new Date(iso);
        if (Number.isNaN(createdAt.getTime()) || !ObjectId.isValid(id)) {
            return null;
        }
        return { createdAt, id: new ObjectId(id) };
    } catch {
        return null;
    }
}

export async function getNotificationCounts(userId) {
    if (!isDbConnected() || !collections.notifications) {
        return {
            all: 0,
            unread: 0,
            categories: Object.fromEntries(
                NOTIFICATION_CATEGORIES.map((category) => [category, 0]),
            ),
        };
    }

    const [result] = await collections.notifications
        .aggregate([
            { $match: { userId: String(userId) } },
            {
                $facet: {
                    total: [{ $count: "count" }],
                    unread: [
                        { $match: { isRead: false } },
                        { $count: "count" },
                    ],
                    categories: [
                        {
                            $addFields: {
                                normalizedCategory:
                                    NORMALIZED_CATEGORY_EXPRESSION,
                            },
                        },
                        {
                            $group: {
                                _id: "$normalizedCategory",
                                count: { $sum: 1 },
                            },
                        },
                    ],
                },
            },
        ])
        .toArray();

    const categories = Object.fromEntries(
        NOTIFICATION_CATEGORIES.map((category) => [category, 0]),
    );
    for (const row of result?.categories || []) {
        if (Object.hasOwn(categories, row._id)) {
            categories[row._id] = row.count;
        }
    }

    return {
        all: result?.total?.[0]?.count ?? 0,
        unread: result?.unread?.[0]?.count ?? 0,
        categories,
    };
}

export async function publishNotificationCounts(userId, event) {
    let counts = null;
    try {
        counts = await getNotificationCounts(userId);
    } catch (err) {
        console.error("Failed to load notification counts:", err.message);
    }
    publishNotificationEvent(userId, { ...event, counts });
    return counts;
}

export async function createNotification(input) {
    if (
        !isDbConnected() ||
        !collections.notifications ||
        !input?.userId
    ) {
        return null;
    }

    try {
        const now = new Date();
        const type = input.type || "system";
        const userId = String(input.userId);
        const doc = {
            userId,
            type,
            category: normalizeNotificationCategory(input.category, type),
            priority: normalizePriority(input.priority),
            title: String(input.title || "Notification").slice(0, 180),
            message: String(input.message || "").slice(0, 1200),
            image: normalizeNotificationImage(input.image),
            link: sanitizeNotificationLink(
                input.link,
                input.linkFallback || "/dashboard",
            ),
            actionLabel:
                typeof input.actionLabel === "string" && input.actionLabel.trim()
                    ? input.actionLabel.trim().slice(0, 60)
                    : null,
            metadata:
                input.metadata && typeof input.metadata === "object"
                    ? input.metadata
                    : {},
            isRead: false,
            readAt: null,
            createdAt: input.createdAt instanceof Date ? input.createdAt : now,
            updatedAt: now,
        };

        const result = await collections.notifications.insertOne(doc);
        const saved = { ...doc, _id: result.insertedId };
        await publishNotificationCounts(userId, {
            action: "created",
            notification: serializeNotification(saved),
        });
        return saved;
    } catch (err) {
        console.error("Failed to create notification:", err.message);
        return null;
    }
}

export async function notifyAdmins(payload) {
    if (
        !isDbConnected() ||
        !collections.users ||
        !collections.notifications
    ) {
        return [];
    }

    try {
        const admins = await collections.users
            .find({ role: "admin" }, { projection: { _id: 1 } })
            .toArray();
        const created = await Promise.all(
            admins.map((admin) =>
                createNotification({
                    ...payload,
                    userId: admin._id.toString(),
                }),
            ),
        );
        return created.filter(Boolean);
    } catch (err) {
        console.error("Failed to notify admins:", err.message);
        return [];
    }
}

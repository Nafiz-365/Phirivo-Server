import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";
import {
    requireApprovedSeller,
    verifyAdmin,
    verifyToken,
} from "../middleware/auth.js";
import {
    buildNotificationImage,
    createNotification,
    notifyAdmins,
} from "../lib/notifications.js";

const router = Router();

const conditions = ["new", "like-new", "used", "refurbished"];
const listingStatuses = ["pending", "approved", "rejected", "sold", "active"];

const listingCreateSchema = z.object({
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().min(20).max(5000),
    images: z.array(z.url()).min(1).max(10),
    price: z.number().finite().positive(),
    categoryId: z.string().trim().min(1),
    condition: z.enum(conditions),
    location: z.string().trim().min(2).max(120),
});

const listingPatchSchema = listingCreateSchema.partial().strict();

function zodError(result) {
    const issue = result.error.issues[0];
    return issue?.message || "Invalid listing data.";
}

function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function listingHasActiveOrder(listing) {
    if (listing.reservedOrderId) return true;
    const activeOrder = await collections.orders.findOne(
        {
            listingId: listing._id.toString(),
            status: { $in: ["pending", "confirmed", "shipped"] },
        },
        { projection: { _id: 1 } },
    );
    return Boolean(activeOrder);
}

function publicListingMatch(req, extraMatch = {}) {
    const match = {
        status: "approved",
        deletedAt: { $exists: false },
        ...extraMatch,
    };
    const q =
        typeof req.query.q === "string"
            ? req.query.q.trim()
            : typeof req.query.search === "string"
              ? req.query.search.trim()
              : "";
    const categoryId =
        typeof req.query.categoryId === "string"
            ? req.query.categoryId.trim()
            : "";
    const condition =
        typeof req.query.condition === "string"
            ? req.query.condition.trim()
            : "";
    const location =
        typeof req.query.location === "string"
            ? req.query.location.trim()
            : "";
    const minPrice =
        typeof req.query.minPrice === "string"
            ? Number(req.query.minPrice)
            : NaN;
    const maxPrice =
        typeof req.query.maxPrice === "string"
            ? Number(req.query.maxPrice)
            : NaN;

    if (q) {
        const search = new RegExp(escapeRegex(q), "i");
        match.$or = [{ title: search }, { description: search }];
    }
    if (ObjectId.isValid(categoryId)) {
        match.categoryId = new ObjectId(categoryId);
    }
    if (conditions.includes(condition)) {
        match.condition = condition;
    }
    if (location) {
        match.location = new RegExp(escapeRegex(location), "i");
    }
    if (Number.isFinite(minPrice) || Number.isFinite(maxPrice)) {
        match.price = {};
        if (Number.isFinite(minPrice) && minPrice >= 0) {
            match.price.$gte = minPrice;
        }
        if (Number.isFinite(maxPrice) && maxPrice >= 0) {
            match.price.$lte = maxPrice;
        }
    }

    return match;
}

router.get("/mine", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }

    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const limit = Math.min(
            50,
            Math.max(1, Number.parseInt(req.query.limit, 10) || 12),
        );
        const status =
            typeof req.query.status === "string"
                ? req.query.status.trim()
                : "";
        const match = {
            sellerId: new ObjectId(req.user.userId),
            deletedAt: { $exists: false },
        };
        if (listingStatuses.includes(status)) {
            match.status = status;
        }

        const [result] = await collections.listings
            .aggregate([
                { $match: match },
                { $sort: { createdAt: -1 } },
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
                    $facet: {
                        listings: [
                            { $skip: (page - 1) * limit },
                            { $limit: limit },
                        ],
                        metadata: [{ $count: "total" }],
                    },
                },
            ])
            .toArray();

        const listings = result?.listings || [];
        const total = result?.metadata?.[0]?.total || 0;
        return res.json({
            listings,
            total,
            page,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        });
    } catch (err) {
        console.error("Failed to fetch seller listings:", err.message);
        return res.status(500).json({
            error: "Failed to fetch seller listings.",
        });
    }
});

router.get("/mine/:id", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }

    try {
        const listing = await collections.listings.findOne({
            _id: new ObjectId(req.params.id),
            sellerId: new ObjectId(req.user.userId),
            deletedAt: { $exists: false },
        });
        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }
        return res.json({ listing });
    } catch (err) {
        console.error("Failed to fetch seller listing:", err.message);
        return res.status(500).json({
            error: "Failed to fetch seller listing.",
        });
    }
});

router.get("/", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }

    try {
        const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
        const limit = Math.min(
            50,
            Math.max(1, Number.parseInt(req.query.limit, 10) || 12),
        );
        const sortParam =
            typeof req.query.sort === "string" ? req.query.sort : "newest";
        const sort =
            sortParam === "priceAsc"
                ? { price: 1, createdAt: -1 }
                : sortParam === "priceDesc"
                  ? { price: -1, createdAt: -1 }
                  : sortParam === "popularity"
                    ? { views: -1, createdAt: -1 }
                    : { createdAt: -1 };

        const match = publicListingMatch(req);
        const pipeline = [
            { $match: match },
            {
                $lookup: {
                    from: "categories",
                    localField: "categoryId",
                    foreignField: "_id",
                    as: "category",
                },
            },
            { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
            {
                $lookup: {
                    from: "user",
                    localField: "sellerId",
                    foreignField: "_id",
                    as: "seller",
                },
            },
            { $unwind: { path: "$seller", preserveNullAndEmptyArrays: true } },
            {
                $match: {
                    "seller._id": { $exists: true },
                    "seller.role": "seller",
                    "seller.sellerStatus": "approved",
                    "seller.isBanned": { $ne: true },
                    "seller.status": { $ne: "suspended" },
                },
            },
            {
                $project: {
                    title: 1,
                    description: 1,
                    images: 1,
                    price: 1,
                    categoryId: 1,
                    condition: 1,
                    location: 1,
                    status: 1,
                    isFeatured: 1,
                    views: 1,
                    createdAt: 1,
                    updatedAt: 1,
                    category: 1,
                    seller: {
                        _id: "$seller._id",
                        name: "$seller.name",
                        businessName: "$seller.businessName",
                        businessDescription: "$seller.businessDescription",
                        image: "$seller.image",
                        shopBanner: "$seller.shopBanner",
                        shopTagline: "$seller.shopTagline",
                        shopSlug: "$seller.shopSlug",
                        shopLocation: "$seller.shopLocation",
                        createdAt: "$seller.createdAt",
                    },
                },
            },
            { $sort: sort },
            {
                $facet: {
                    listings: [
                        { $skip: (page - 1) * limit },
                        { $limit: limit },
                    ],
                    metadata: [{ $count: "total" }],
                },
            },
        ];

        const [result] = await collections.listings.aggregate(pipeline).toArray();
        const listings = result?.listings || [];
        const total = result?.metadata?.[0]?.total || 0;

        return res.json({
            listings,
            total,
            page,
            totalPages: Math.max(1, Math.ceil(total / limit)),
        });
    } catch (err) {
        console.error("Failed to fetch listings:", err.message);
        return res.status(500).json({ error: "Failed to fetch listings." });
    }
});

router.get("/featured", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    try {
        const limit = Math.min(
            20,
            Math.max(1, Number.parseInt(req.query.limit, 10) || 8),
        );
        const listings = await collections.listings
            .aggregate([
                {
                    $match: {
                        status: "approved",
                        isFeatured: true,
                        deletedAt: { $exists: false },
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
                { $sort: { createdAt: -1 } },
                { $limit: limit },
                {
                    $lookup: {
                        from: "categories",
                        localField: "categoryId",
                        foreignField: "_id",
                        as: "category",
                    },
                },
                { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
                { $project: { seller: 0 } },
            ])
            .toArray();
        return res.json({ listings });
    } catch (err) {
        console.error("Failed to fetch featured listings:", err.message);
        return res.status(500).json({
            error: "Failed to fetch featured listings.",
        });
    }
});

router.get("/:id", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }

    try {
        const listingId = new ObjectId(req.params.id);
        await collections.listings.updateOne(
            {
                _id: listingId,
                status: "approved",
                deletedAt: { $exists: false },
            },
            { $inc: { views: 1 } },
        );

        const [listing] = await collections.listings
            .aggregate([
                {
                    $match: {
                        _id: listingId,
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
                { $unwind: { path: "$category", preserveNullAndEmptyArrays: true } },
                {
                    $lookup: {
                        from: "user",
                        localField: "sellerId",
                        foreignField: "_id",
                        as: "seller",
                    },
                },
                { $unwind: { path: "$seller", preserveNullAndEmptyArrays: true } },
                {
                    $match: {
                        "seller._id": { $exists: true },
                        "seller.role": "seller",
                        "seller.sellerStatus": "approved",
                        "seller.isBanned": { $ne: true },
                        "seller.status": { $ne: "suspended" },
                    },
                },
                {
                    $project: {
                        title: 1,
                        description: 1,
                        images: 1,
                        price: 1,
                        categoryId: 1,
                        condition: 1,
                        location: 1,
                        status: 1,
                        isFeatured: 1,
                        views: 1,
                        createdAt: 1,
                        updatedAt: 1,
                        category: 1,
                        seller: {
                            _id: "$seller._id",
                            name: "$seller.name",
                            businessName: "$seller.businessName",
                            businessDescription:
                                "$seller.businessDescription",
                            image: "$seller.image",
                            shopBanner: "$seller.shopBanner",
                            shopTagline: "$seller.shopTagline",
                            shopSlug: "$seller.shopSlug",
                            shopLocation: "$seller.shopLocation",
                            createdAt: "$seller.createdAt",
                        },
                    },
                },
            ])
            .toArray();

        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }
        return res.json({ listing });
    } catch (err) {
        console.error("Failed to fetch listing:", err.message);
        return res.status(500).json({ error: "Failed to fetch listing." });
    }
});

router.post("/", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }

    const result = listingCreateSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ error: zodError(result) });
    }

    if (!ObjectId.isValid(result.data.categoryId)) {
        return res.status(400).json({ error: "Invalid category ID." });
    }

    try {
        const categoryId = new ObjectId(result.data.categoryId);
        const category = await collections.categories.findOne({
            _id: categoryId,
            isActive: true,
        });
        if (!category) {
            return res.status(400).json({
                error: "Category is invalid or inactive.",
            });
        }

        const now = new Date();
        const listing = {
            ...result.data,
            categoryId,
            sellerId: new ObjectId(req.user.userId),
            status: "pending",
            isFeatured: false,
            views: 0,
            createdAt: now,
            updatedAt: now,
        };

        const insertResult = await collections.listings.insertOne(listing);
        const listingId = insertResult.insertedId.toString();
        await notifyAdmins({
            type: "listing.submitted",
            category: "listings",
            priority: "high",
            title: "New listing needs review",
            message: `${req.user.name || "A seller"} submitted "${listing.title}" for approval.`,
            image: buildNotificationImage(
                listing.images?.[0],
                listing.title,
            ),
            link: `/dashboard/admin/listings?listing=${listingId}`,
            actionLabel: "Review listing",
            metadata: {
                listingId,
                sellerId: req.user.userId,
                categoryId: listing.categoryId.toString(),
            },
        });
        return res.status(201).json({
            listing: { ...listing, _id: insertResult.insertedId },
        });
    } catch (err) {
        console.error("Failed to create listing:", err.message);
        return res.status(500).json({ error: "Failed to create listing." });
    }
});

router.patch("/:id", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }

    const result = listingPatchSchema.safeParse(req.body);
    if (!result.success) {
        return res.status(400).json({ error: zodError(result) });
    }
    if (Object.keys(result.data).length === 0) {
        return res.status(400).json({ error: "No listing updates provided." });
    }

    try {
        const listingId = new ObjectId(req.params.id);
        const listing = await collections.listings.findOne({
            _id: listingId,
            deletedAt: { $exists: false },
        });
        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }
        if (listing.sellerId.toString() !== req.user.userId) {
            return res.status(403).json({
                error: "Forbidden: listing owner access required.",
            });
        }
        if (listing.status === "sold") {
            return res.status(400).json({
                error: "Sold listings cannot be edited.",
            });
        }
        if (await listingHasActiveOrder(listing)) {
            return res.status(409).json({
                error: "This listing has an active order and cannot be edited.",
            });
        }

        const update = { ...result.data };
        if (update.categoryId) {
            if (!ObjectId.isValid(update.categoryId)) {
                return res.status(400).json({ error: "Invalid category ID." });
            }
            const categoryId = new ObjectId(update.categoryId);
            const category = await collections.categories.findOne({
                _id: categoryId,
                isActive: true,
            });
            if (!category) {
                return res.status(400).json({
                    error: "Category is invalid or inactive.",
                });
            }
            update.categoryId = categoryId;
        }

        const now = new Date();
        update.updatedAt = now;
        // Any seller edit must pass through admin moderation again.
        update.status = "pending";
        update.isFeatured = false;

        const updated = await collections.listings.findOneAndUpdate(
            {
                _id: listingId,
                sellerId: new ObjectId(req.user.userId),
                deletedAt: { $exists: false },
                reservedOrderId: { $exists: false },
            },
            { $set: update },
            { returnDocument: "after" },
        );
        if (!updated) {
            return res.status(409).json({
                error: "Listing changed or has an active order. Refresh and try again.",
            });
        }
        if (listing.status !== "pending") {
            await notifyAdmins({
                type: "listing.submitted",
                category: "listings",
                priority: "high",
                title: "Listing resubmitted for review",
                message: `${req.user.name || "A seller"} edited "${updated.title}". Review the updated listing before approval.`,
                image: buildNotificationImage(
                    updated.images?.[0],
                    updated.title,
                ),
                link: `/dashboard/admin/listings?listing=${listingId.toString()}`,
                actionLabel: "Review listing",
                metadata: {
                    listingId: listingId.toString(),
                    sellerId: req.user.userId,
                    categoryId: updated.categoryId?.toString?.() || "",
                },
            }).catch((err) => {
                console.error("Failed to notify admins about listing edit:", err.message);
            });
        }
        return res.json({ listing: updated });
    } catch (err) {
        console.error("Failed to update listing:", err.message);
        return res.status(500).json({ error: "Failed to update listing." });
    }
});

router.delete("/:id", verifyToken, requireApprovedSeller, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }

    try {
        const listingId = new ObjectId(req.params.id);
        const listing = await collections.listings.findOne({
            _id: listingId,
            deletedAt: { $exists: false },
        });
        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }
        if (listing.sellerId.toString() !== req.user.userId) {
            return res.status(403).json({
                error: "Forbidden: listing owner access required.",
            });
        }
        if (listing.status === "sold") {
            return res.status(400).json({
                error: "Sold listings cannot be deleted.",
            });
        }
        if (await listingHasActiveOrder(listing)) {
            return res.status(409).json({
                error: "This listing has an active order and cannot be deleted.",
            });
        }

        const deletedAt = new Date();
        const result = await collections.listings.updateOne(
            {
                _id: listingId,
                sellerId: new ObjectId(req.user.userId),
                deletedAt: { $exists: false },
                reservedOrderId: { $exists: false },
            },
            { $set: { deletedAt, updatedAt: deletedAt } },
        );
        if (result.matchedCount === 0) {
            return res.status(409).json({
                error: "Listing changed or has an active order. Refresh and try again.",
            });
        }
        return res.json({ listing: { _id: listingId, deletedAt } });
    } catch (err) {
        console.error("Failed to delete listing:", err.message);
        return res.status(500).json({ error: "Failed to delete listing." });
    }
});

router.patch("/:id/status", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }
    if (!listingStatuses.includes(req.body.status)) {
        return res.status(400).json({
            error: "Invalid listing status.",
        });
    }

    try {
        const listingId = new ObjectId(req.params.id);
        const listing = await collections.listings.findOne({
            _id: listingId,
            deletedAt: { $exists: false },
        });
        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }

        const now = new Date();
        await collections.listings.updateOne(
            { _id: listingId },
            { $set: { status: req.body.status, updatedAt: now } },
        );
        if (["approved", "rejected"].includes(req.body.status)) {
            const approved = req.body.status === "approved";
            await createNotification({
                userId: listing.sellerId.toString(),
                type: approved ? "listing.approved" : "listing.rejected",
                category: "listings",
                priority: "normal",
                title: approved ? "Listing approved" : "Listing rejected",
                message: approved
                    ? `"${listing.title}" is now visible in the marketplace.`
                    : `"${listing.title}" was rejected by an admin. You can edit and resubmit it.`,
                image: buildNotificationImage(
                    listing.images?.[0],
                    listing.title,
                ),
                link: `/dashboard/seller/listings?listing=${listingId.toString()}`,
                actionLabel: approved ? "View listing" : "Review listing",
                metadata: {
                    listingId: listingId.toString(),
                    status: req.body.status,
                },
            });
        }
        return res.json({ listing: { ...listing, status: req.body.status, updatedAt: now } });
    } catch (err) {
        console.error("Failed to update listing status:", err.message);
        return res.status(500).json({
            error: "Failed to update listing status.",
        });
    }
});

router.patch("/:id/feature", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid listing ID." });
    }
    if (typeof req.body.isFeatured !== "boolean") {
        return res.status(400).json({
            error: "isFeatured must be a boolean.",
        });
    }

    try {
        const listingId = new ObjectId(req.params.id);
        const listing = await collections.listings.findOne({
            _id: listingId,
            deletedAt: { $exists: false },
        });
        if (!listing) {
            return res.status(404).json({ error: "Listing not found." });
        }

        const now = new Date();
        await collections.listings.updateOne(
            { _id: listingId },
            {
                $set: {
                    isFeatured: req.body.isFeatured,
                    updatedAt: now,
                },
            },
        );
        return res.json({
            listing: {
                ...listing,
                isFeatured: req.body.isFeatured,
                updatedAt: now,
            },
        });
    } catch (err) {
        console.error("Failed to update featured status:", err.message);
        return res.status(500).json({
            error: "Failed to update featured status.",
        });
    }
});

export default router;

import { Router } from "express";
import { collections, isDbConnected } from "../db/client.js";
import { PUBLIC_SELLER_PROJECTION } from "../lib/shop.js";

const router = Router();

router.get("/:slug", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }

    const slug = String(req.params.slug || "")
        .normalize("NFKC")
        .trim()
        .toLowerCase();
    if (!slug) {
        return res.status(404).json({ error: "Shop not found." });
    }

    try {
        const seller = await collections.users.findOne(
            {
                $or: [{ shopSlug: slug }, { shopSlugKeys: slug }],
                role: "seller",
                sellerStatus: "approved",
                isBanned: { $ne: true },
                status: { $ne: "suspended" },
            },
            { projection: PUBLIC_SELLER_PROJECTION },
        );
        if (!seller) {
            return res.status(404).json({ error: "Shop not found." });
        }

        const requestedPage = Math.max(
            1,
            Number.parseInt(req.query.page, 10) || 1,
        );
        const limit = Math.min(
            48,
            Math.max(1, Number.parseInt(req.query.limit, 10) || 12),
        );
        const listingMatch = {
            sellerId: seller._id,
            status: "approved",
            deletedAt: { $exists: false },
        };

        const [total, ratingResult] = await Promise.all([
            collections.listings.countDocuments(listingMatch),
            collections.reviews
                .aggregate([
                    { $match: { sellerId: seller._id.toString() } },
                    {
                        $group: {
                            _id: null,
                            average: { $avg: "$rating" },
                            count: { $sum: 1 },
                        },
                    },
                ])
                .toArray(),
        ]);

        const totalPages = Math.max(1, Math.ceil(total / limit));
        const page = Math.min(requestedPage, totalPages);
        const listings =
            total === 0
                ? []
                : await collections.listings
                      .aggregate([
                          { $match: listingMatch },
                          { $sort: { createdAt: -1 } },
                          { $skip: (page - 1) * limit },
                          { $limit: limit },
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
                          { $project: { sellerId: 0 } },
                      ])
                      .toArray();
        const rating = ratingResult[0];

        return res.json({
            shop: {
                ...seller,
                rating: {
                    average:
                        typeof rating?.average === "number"
                            ? Math.round(rating.average * 10) / 10
                            : null,
                    count: rating?.count || 0,
                },
            },
            listings,
            total,
            page,
            totalPages,
        });
    } catch (err) {
        console.error("Failed to fetch shop:", err.message);
        return res.status(500).json({ error: "Failed to fetch shop." });
    }
});

export default router;

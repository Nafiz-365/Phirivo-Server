import { ObjectId } from "mongodb";
import { collections } from "../db/client.js";

export const PUBLIC_SELLER_PROJECTION = {
    _id: 1,
    name: 1,
    businessName: 1,
    businessDescription: 1,
    image: 1,
    shopBanner: 1,
    shopTagline: 1,
    shopSlug: 1,
    shopLocation: 1,
    createdAt: 1,
};

export function slugifyShopName(value) {
    const slug = String(value || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60)
        .replace(/-+$/g, "");
    return slug || "shop";
}

export async function generateUniqueShopSlug(rawName, excludeUserId = null) {
    const base = slugifyShopName(rawName);
    let candidate = base;
    let suffix = 2;

    while (true) {
        const query = { shopSlug: candidate };
        if (excludeUserId) {
            query._id = { $ne: excludeUserId };
        }
        const existing = await collections.users.findOne(query, {
            projection: { _id: 1 },
        });
        if (!existing) {
            return candidate;
        }
        candidate = `${base}-${suffix}`;
        suffix += 1;
    }
}

export async function ensureUserShopSlug(userId, fallbackName = "") {
    const _id = userId instanceof ObjectId ? userId : new ObjectId(userId);
    const user = await collections.users.findOne(
        { _id },
        { projection: { shopSlug: 1, businessName: 1, name: 1 } },
    );
    if (!user) {
        return null;
    }
    if (typeof user.shopSlug === "string" && user.shopSlug.trim()) {
        return user.shopSlug;
    }

    const rawName = fallbackName || user.businessName || user.name || "shop";

    for (let attempt = 0; attempt < 8; attempt += 1) {
        const slug = await generateUniqueShopSlug(rawName, _id);
        try {
            const result = await collections.users.updateOne(
                {
                    _id,
                    $or: [
                        { shopSlug: { $exists: false } },
                        { shopSlug: null },
                        { shopSlug: "" },
                    ],
                },
                { $set: { shopSlug: slug, updatedAt: new Date() } },
            );
            if (result.matchedCount === 0) {
                const latest = await collections.users.findOne(
                    { _id },
                    { projection: { shopSlug: 1 } },
                );
                return latest?.shopSlug || slug;
            }
            return slug;
        } catch (err) {
            if (err?.code !== 11000) {
                throw err;
            }
        }
    }

    throw new Error("Could not generate a unique shop link.");
}

export async function backfillApprovedSellerSlugs() {
    const sellers = await collections.users
        .find(
            {
                role: "seller",
                sellerStatus: "approved",
                $or: [
                    { shopSlug: { $exists: false } },
                    { shopSlug: null },
                    { shopSlug: "" },
                ],
            },
            { projection: { _id: 1, businessName: 1, name: 1 } },
        )
        .toArray();

    for (const seller of sellers) {
        await ensureUserShopSlug(
            seller._id,
            seller.businessName || seller.name || "shop",
        );
    }

    if (sellers.length > 0) {
        console.log(`✓ Backfilled ${sellers.length} shop slug(s)`);
    }
}

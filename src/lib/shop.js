import { ObjectId } from "mongodb";
import { collections } from "../db/client.js";

const MAX_SHOP_SLUG_LENGTH = 60;
const RESERVED_SHOP_SLUGS = new Set([
    "admin",
    "api",
    "dashboard",
    "edit",
    "login",
    "new",
    "register",
    "settings",
]);
const MISSING_SHOP_SLUG_FILTER = {
    $or: [
        { shopSlug: { $exists: false } },
        { shopSlug: null },
        { shopSlug: "" },
    ],
};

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

function truncateSlug(value, maxLength) {
    const characters = Array.from(value);
    if (characters.length <= maxLength) {
        return value;
    }
    return characters
        .slice(0, maxLength)
        .join("")
        .replace(/\p{M}+$/u, "")
        .replace(/-+$/g, "");
}

function normalizeShopSlug(value) {
    const slug = String(value || "")
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
        .replace(/^-+|-+$/g, "");

    if (!/[\p{L}\p{N}]/u.test(slug)) {
        return "";
    }
    return truncateSlug(slug, MAX_SHOP_SLUG_LENGTH);
}

function shopSlugFallbackForUser(userId) {
    const raw =
        userId instanceof ObjectId
            ? userId.toHexString()
            : String(userId || "");
    const compact = raw.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    return compact ? `shop-${compact.slice(-6)}` : "shop";
}

function asObjectId(value) {
    if (value instanceof ObjectId) return value;
    if (typeof value === "string" && ObjectId.isValid(value)) {
        return new ObjectId(value);
    }
    return null;
}

function withSuffix(base, suffix) {
    const suffixText = `-${suffix}`;
    const maxBaseLength = Math.max(
        1,
        MAX_SHOP_SLUG_LENGTH - Array.from(suffixText).length,
    );
    return `${truncateSlug(base, maxBaseLength)}${suffixText}`;
}

function slugOwnershipQuery(candidate) {
    return {
        $or: [{ shopSlugKeys: candidate }, { shopSlug: candidate }],
    };
}

function hasShopSlugKey(user, slug) {
    return (
        Array.isArray(user.shopSlugKeys) && user.shopSlugKeys.includes(slug)
    );
}

export function slugifyShopName(value, fallback = "shop") {
    const slug = normalizeShopSlug(value);
    if (slug) {
        return slug;
    }
    return normalizeShopSlug(fallback) || "shop";
}

export async function generateUniqueShopSlug(rawName, excludeUserId = null) {
    const fallback = shopSlugFallbackForUser(excludeUserId);
    let base = slugifyShopName(rawName, fallback);
    if (RESERVED_SHOP_SLUGS.has(base)) {
        base = withSuffix(base, "shop");
    }

    const excludeId = asObjectId(excludeUserId);
    let candidate = base;
    let suffix = 2;

    while (true) {
        const query = slugOwnershipQuery(candidate);
        if (excludeId) {
            query._id = { $ne: excludeId };
        }
        const existing = await collections.users.findOne(query, {
            projection: { _id: 1 },
        });
        if (!existing) {
            return candidate;
        }
        candidate = withSuffix(base, suffix);
        suffix += 1;
    }
}

export async function ensureUserShopSlug(userId, fallbackName = "") {
    const _id = userId instanceof ObjectId ? userId : new ObjectId(userId);
    const user = await collections.users.findOne(
        { _id },
        { projection: { shopSlug: 1, shopSlugKeys: 1, businessName: 1, name: 1 } },
    );
    if (!user) {
        return null;
    }
    if (typeof user.shopSlug === "string" && user.shopSlug.trim()) {
        if (!hasShopSlugKey(user, user.shopSlug)) {
            await collections.users.updateOne(
                { _id },
                { $addToSet: { shopSlugKeys: user.shopSlug } },
            );
        }
        return user.shopSlug;
    }

    const rawName = String(
        fallbackName || user.businessName || user.name || "",
    ).trim();

    for (let attempt = 0; attempt < 10; attempt += 1) {
        const slug = await generateUniqueShopSlug(rawName, _id);
        try {
            const result = await collections.users.updateOne(
                { _id, ...MISSING_SHOP_SLUG_FILTER },
                {
                    $set: { shopSlug: slug, updatedAt: new Date() },
                    $addToSet: { shopSlugKeys: slug },
                },
            );
            if (result.matchedCount === 0) {
                const latest = await collections.users.findOne(
                    { _id },
                    { projection: { shopSlug: 1, shopSlugKeys: 1 } },
                );
                if (latest?.shopSlug) {
                    if (!hasShopSlugKey(latest, latest.shopSlug)) {
                        await collections.users.updateOne(
                            { _id },
                            { $addToSet: { shopSlugKeys: latest.shopSlug } },
                        );
                    }
                    return latest.shopSlug;
                }
                continue;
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

export async function updateSellerProfileWithShopSlug(userId, profileFields) {
    const _id = userId instanceof ObjectId ? userId : new ObjectId(userId);
    const fields = { ...profileFields };
    const hasBusinessName = typeof fields.businessName === "string";

    for (let attempt = 0; attempt < 10; attempt += 1) {
        const user = await collections.users.findOne(
            { _id },
            {
                projection: {
                    shopSlug: 1,
                    shopSlugKeys: 1,
                    businessName: 1,
                    name: 1,
                },
            },
        );
        if (!user) {
            return null;
        }

        const currentSlug =
            typeof user.shopSlug === "string" && user.shopSlug.trim()
                ? user.shopSlug
                : "";
        const storedBusinessName =
            typeof user.businessName === "string"
                ? user.businessName.trim()
                : "";
        const nextBusinessName = hasBusinessName
            ? fields.businessName.trim()
            : storedBusinessName;
        const businessNameChanged =
            hasBusinessName && nextBusinessName !== storedBusinessName;

        let candidate = currentSlug;
        if (!currentSlug || businessNameChanged) {
            const rawName = hasBusinessName
                ? nextBusinessName
                : storedBusinessName ||
                  (typeof user.name === "string" ? user.name : "");
            candidate = await generateUniqueShopSlug(rawName, _id);
        }

        const keysToOwn = [candidate];
        if (currentSlug && currentSlug !== candidate) {
            keysToOwn.unshift(currentSlug);
        }

        const filter = currentSlug
            ? { _id, shopSlug: currentSlug }
            : { _id, ...MISSING_SHOP_SLUG_FILTER };

        try {
            const result = await collections.users.updateOne(filter, {
                $set: {
                    ...fields,
                    shopSlug: candidate,
                    updatedAt: new Date(),
                },
                $addToSet: { shopSlugKeys: { $each: keysToOwn } },
            });
            if (result.matchedCount === 1) {
                return { shopSlug: candidate };
            }
        } catch (err) {
            if (err?.code !== 11000) {
                throw err;
            }
        }
    }

    throw new Error("Could not update your shop link. Please try again.");
}

async function repairShopSlugKeys() {
    const users = await collections.users
        .find(
            { shopSlug: { $type: "string" } },
            { projection: { _id: 1, shopSlug: 1, shopSlugKeys: 1 } },
        )
        .toArray();
    let repaired = 0;

    for (const user of users) {
        if (
            typeof user.shopSlug !== "string" ||
            !user.shopSlug.trim() ||
            hasShopSlugKey(user, user.shopSlug)
        ) {
            continue;
        }
        try {
            await collections.users.updateOne(
                { _id: user._id },
                { $addToSet: { shopSlugKeys: user.shopSlug } },
            );
            repaired += 1;
        } catch (err) {
            if (err?.code !== 11000) {
                throw err;
            }
            console.error(
                `Could not reserve shop slug key "${user.shopSlug}" for ${user._id}.`,
            );
        }
    }

    return repaired;
}

export async function backfillApprovedSellerSlugs() {
    const repairedKeys = await repairShopSlugKeys();
    const sellers = await collections.users
        .find(
            {
                role: "seller",
                sellerStatus: "approved",
                ...MISSING_SHOP_SLUG_FILTER,
            },
            { projection: { _id: 1, businessName: 1, name: 1 } },
        )
        .toArray();

    for (const seller of sellers) {
        await ensureUserShopSlug(
            seller._id,
            seller.businessName || seller.name || "",
        );
    }

    if (repairedKeys > 0 || sellers.length > 0) {
        const summaries = [];
        if (sellers.length > 0) {
            summaries.push(`backfilled ${sellers.length} shop slug(s)`);
        }
        if (repairedKeys > 0) {
            summaries.push(`reserved keys for ${repairedKeys} shop slug(s)`);
        }
        console.log(`✓ ${summaries.join("; ")}`);
    }
}

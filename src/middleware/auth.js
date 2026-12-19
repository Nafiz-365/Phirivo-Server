import { createRemoteJWKSet, jwtVerify } from "jose";
import { collections, isDbConnected } from "../db/client.js";

const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:3000";

// Remote JWKS from BetterAuth's /api/auth/jwks endpoint.
// Cached internally by jose — one network call per key rotation, not per request.
const JWKS = createRemoteJWKSet(new URL(`${CLIENT_URL}/api/auth/jwks`));

// Dev escape hatch: allows x-user-email header to bypass JWT.
// Strictly gated: NODE_ENV must be "development" (NOT just "not production").
// This is the fix from Salonique — a stricter check prevents accidental enable.
const ALLOW_DEV_FALLBACK =
    process.env.NODE_ENV === "development" &&
    process.env.ALLOW_DEV_AUTH_FALLBACK === "true";

if (ALLOW_DEV_FALLBACK) {
    console.warn(
        "⚠ WARNING: Dev auth fallback is ENABLED. Only use in local development.",
    );
}

/**
 * Verify JWT, then hydrate req.user from the database.
 * Refreshes role + sellerStatus + isBanned from DB so:
 *   - Admin promotes a user → they get seller capabilities immediately
 *   - Admin approves a seller → sellerStatus reflects immediately
 *   - Admin bans a user → blocked on their next request
 */
export async function verifyToken(req, res, next) {
    const authHeader = req.headers.authorization;

    // Dev fallback for local testing without BetterAuth
    if (!authHeader) {
        if (ALLOW_DEV_FALLBACK && req.headers["x-user-email"]) {
            req.user = {
                email: String(req.headers["x-user-email"]).toLowerCase(),
            };
            return hydrateUser(req, res, next);
        }
        return res.status(401).json({
            error: "Unauthorized: missing Authorization header.",
        });
    }

    if (!authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            error: "Unauthorized: Authorization header must be 'Bearer <token>'.",
        });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
        return res.status(401).json({
            error: "Unauthorized: empty token.",
        });
    }

    try {
        const { payload } = await jwtVerify(token, JWKS);
        if (typeof payload.email !== "string" || !payload.email.trim()) {
            return res.status(401).json({
                error: "Unauthorized: token has no valid email claim.",
            });
        }
        req.user = {
            email: payload.email.toLowerCase(),
            sub: payload.sub,
        };
        return hydrateUser(req, res, next);
    } catch (err) {
        if (ALLOW_DEV_FALLBACK && req.headers["x-user-email"]) {
            req.user = {
                email: String(req.headers["x-user-email"]).toLowerCase(),
            };
            return hydrateUser(req, res, next);
        }
        return res.status(401).json({
            error: "Unauthorized: invalid or expired token.",
        });
    }
}

/**
 * After JWT verify: fetch the user record from DB, check ban status,
 * and attach authoritative role/sellerStatus to req.user.
 */
async function hydrateUser(req, res, next) {
    if (!isDbConnected() || !collections.users) {
        return res.status(503).json({
            error: "User verification unavailable — database not connected.",
        });
    }

    try {
        const dbUser = await collections.users.findOne({
            email: req.user.email,
        });
        if (!dbUser) {
            return res.status(401).json({
                error: "Unauthorized: user account not found.",
            });
        }
        if (dbUser.isBanned === true || dbUser.status === "suspended") {
            return res.status(403).json({
                error: "Account banned. Contact support if you believe this is a mistake.",
            });
        }

        // Refresh from DB — JWT claims may be stale (e.g., after role change)
        req.user.userId = dbUser._id.toString();
        req.user.name = dbUser.name || "";
        req.user.role = dbUser.role || "user";
        req.user.sellerStatus = dbUser.sellerStatus || "";
        req.user.isBanned = Boolean(dbUser.isBanned);

        return next();
    } catch (err) {
        console.error("Auth hydration failed:", err.message);
        return res.status(503).json({
            error: "User verification failed. Please try again.",
        });
    }
}

/**
 * Admin-only gate. Must be chained AFTER verifyToken.
 */
export function verifyAdmin(req, res, next) {
    if (req.user?.role !== "admin") {
        return res.status(403).json({
            error: "Forbidden: admin access required.",
        });
    }
    return next();
}

/**
 * Seller-only gate — requires sellerStatus === "approved".
 * Pending sellers CANNOT create listings or access seller APIs.
 * Must be chained AFTER verifyToken.
 */
export function requireApprovedSeller(req, res, next) {
    if (req.user?.role !== "seller") {
        return res.status(403).json({
            error: "Forbidden: seller account required.",
        });
    }
    if (req.user?.sellerStatus !== "approved") {
        return res.status(403).json({
            error: "Seller account pending admin approval.",
        });
    }
    return next();
}

/**
 * Any authenticated user (buyer, seller, admin). Used for buyer-capable
 * actions (creating orders, wishlist, reviews). Sellers and admins also
 * have buyer capabilities.
 */
export function requireAuth(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: "Unauthorized." });
    }
    return next();
}

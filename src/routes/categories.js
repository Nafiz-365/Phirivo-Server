import { Router } from "express";
import { collections, isDbConnected } from "../db/client.js";

const router = Router();

/**
 * GET /categories — public, returns active categories.
 * Used by the home page (Popular Categories) and the browse filter.
 */
router.get("/", async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({
            error: "Database not connected.",
        });
    }
    try {
        const categories = await collections.categories
            .find({ isActive: true })
            .sort({ name: 1 })
            .toArray();
        res.json({ categories });
    } catch (err) {
        res.status(500).json({
            error: "Failed to fetch categories.",
            details: err.message,
        });
    }
});

export default router;

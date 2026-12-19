import { Router } from "express";
import OpenAI from "openai";
import { z } from "zod";
import { collections, isDbConnected } from "../db/client.js";

const router = Router();
const chatSchema = z.object({
    message: z.string().trim().min(2).max(2000),
});

router.post("/chat", async (req, res) => {
    if (!process.env.OPENAI_API_KEY) {
        return res.status(503).json({ error: "AI assistant is not configured." });
    }
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({
            error: parsed.error.issues[0]?.message || "Invalid message.",
        });
    }

    try {
        const safeListings = await collections.listings
            .find(
                { status: "approved", deletedAt: { $exists: false } },
                {
                    projection: {
                        title: 1,
                        description: 1,
                        price: 1,
                        condition: 1,
                        location: 1,
                        images: 1,
                        categoryId: 1,
                    },
                },
            )
            .sort({ createdAt: -1 })
            .limit(50)
            .toArray();

        const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
        const completion = await openai.chat.completions.create({
            model: "gpt-4o-mini",
            temperature: 0.3,
            messages: [
                {
                    role: "system",
                    content:
                        "You are Bechedaw Assistant, the Phirivo marketplace assistant. Recommend only listings from the supplied approved platform data. Never invent listings, prices, availability, or categories. If no suitable listing exists, say so clearly. Answer concise questions about buying, selling, payments, reviews, and seller verification.",
                },
                {
                    role: "system",
                    content: `Approved platform listings JSON: ${JSON.stringify(safeListings)}`,
                },
                { role: "user", content: parsed.data.message },
            ],
        });

        return res.json({
            reply:
                completion.choices[0]?.message?.content ||
                "I could not prepare a response. Please try again.",
        });
    } catch (err) {
        console.error("AI assistant failed:", err.message);
        return res.status(500).json({
            error: "The AI assistant is temporarily unavailable.",
        });
    }
});

export default router;

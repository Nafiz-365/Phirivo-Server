import { Router } from "express";
import { ObjectId } from "mongodb";
import { collections, isDbConnected } from "../db/client.js";
import { verifyToken, verifyAdmin } from "../middleware/auth.js";

const router = Router();

router.post("/", verifyToken, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (req.user.role === "seller") {
        return res.status(400).json({ error: "You are already a seller." });
    }
    if (req.user.role === "admin") {
        return res
            .status(400)
            .json({ error: "Admins cannot apply to become sellers." });
    }

    const { businessName, businessDescription, nidOrDocument } = req.body;

    if (
        typeof businessName !== "string" ||
        !businessName.trim() ||
        typeof businessDescription !== "string" ||
        !businessDescription.trim()
    ) {
        return res.status(400).json({
            error: "Business name and description are required.",
        });
    }

    try {
        const existing = await collections.sellerApplications.findOne({
            userId: req.user.userId,
            status: "pending",
        });
        if (existing) {
            return res.status(409).json({
                error: "You already have a pending application.",
            });
        }

        const now = new Date();
        const application = {
            userId: req.user.userId,
            businessName: businessName.trim(),
            businessDescription: businessDescription.trim(),
            nidOrDocument:
                typeof nidOrDocument === "string" ? nidOrDocument.trim() : "",
            status: "pending",
            reviewedBy: null,
            reviewedAt: null,
            createdAt: now,
        };

        const result =
            await collections.sellerApplications.insertOne(application);

        return res.status(201).json({
            application: { ...application, _id: result.insertedId },
        });
    } catch (err) {
        console.error("Seller application failed:", err.message);
        return res.status(500).json({ error: "Failed to submit application." });
    }
});

router.get("/me", verifyToken, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    try {
        const application = await collections.sellerApplications.findOne(
            { userId: req.user.userId },
            { sort: { createdAt: -1 } },
        );
        return res.json({ application: application || null });
    } catch (err) {
        console.error("Fetch application failed:", err.message);
        return res.status(500).json({ error: "Failed to fetch application." });
    }
});

router.get("/", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    try {
        const { status } = req.query;
        const query = {};
        if (status && ["pending", "approved", "rejected"].includes(status)) {
            query.status = status;
        }
        const applications = await collections.sellerApplications
            .find(query)
            .sort({ createdAt: -1 })
            .limit(200)
            .toArray();
        return res.json({ applications });
    } catch (err) {
        console.error("List applications failed:", err.message);
        return res.status(500).json({ error: "Failed to list applications." });
    }
});

router.patch("/:id", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    const { id } = req.params;
    const { status } = req.body;

    if (!["approved", "rejected"].includes(status)) {
        return res.status(400).json({
            error: "Status must be 'approved' or 'rejected'.",
        });
    }

    if (!ObjectId.isValid(id)) {
        return res.status(400).json({ error: "Invalid application ID." });
    }

    try {
        const app = await collections.sellerApplications.findOne({
            _id: new ObjectId(id),
        });
        if (!app) {
            return res.status(404).json({ error: "Application not found." });
        }
        if (app.status !== "pending") {
            return res.status(400).json({
                error: "Application has already been reviewed.",
            });
        }

        const now = new Date();

        await collections.sellerApplications.updateOne(
            { _id: app._id },
            {
                $set: {
                    status,
                    reviewedBy: req.user.userId,
                    reviewedAt: now,
                },
            },
        );

        if (status === "approved") {
            await collections.users.updateOne(
                { _id: new ObjectId(app.userId) },
                {
                    $set: {
                        role: "seller",
                        sellerStatus: "approved",
                        businessName: app.businessName,
                        businessDescription: app.businessDescription,
                        updatedAt: now,
                    },
                },
            );
        }

        return res.json({ success: true, status });
    } catch (err) {
        console.error("Review application failed:", err.message);
        return res.status(500).json({ error: "Failed to review application." });
    }
});

export default router;

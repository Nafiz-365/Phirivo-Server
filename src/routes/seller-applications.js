import { Router } from "express";
import { ObjectId } from "mongodb";
import { collections, isDbConnected } from "../db/client.js";
import { verifyToken, verifyAdmin } from "../middleware/auth.js";
import {
    isIdentityDocumentOwnedBy,
    parseIdentityDocumentReference,
} from "../lib/identity-document.js";
import { updateSellerProfileWithShopSlug } from "../lib/shop.js";
import {
    buildNotificationImage,
    createNotification,
    notifyAdmins,
} from "../lib/notifications.js";

const router = Router();

router.post("/", verifyToken, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (
        req.user.role === "seller" &&
        req.user.sellerStatus !== "rejected"
    ) {
        return res.status(400).json({ error: "You are already a seller." });
    }
    if (req.user.role === "admin") {
        return res
            .status(400)
            .json({ error: "Admins cannot apply to become sellers." });
    }

    const { businessName, businessDescription, nidOrDocument } = req.body;
    const documentReference = parseIdentityDocumentReference(nidOrDocument);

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
    if (
        !documentReference ||
        documentReference.uploadedBy !== req.user.userId
    ) {
        return res.status(400).json({
            error: "Upload your identity document before applying.",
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
            nidOrDocument: JSON.stringify(documentReference),
            status: "pending",
            reviewedBy: null,
            reviewedAt: null,
            createdAt: now,
        };

        const result =
            await collections.sellerApplications.insertOne(application);
        const applicationId = result.insertedId.toString();

        // Promote buyer applicants into the pending-seller workspace.
        // Rejected sellers are already role "seller" and move back to pending.
        await collections.users.updateOne(
            { _id: new ObjectId(req.user.userId) },
            {
                $set: {
                    role: "seller",
                    sellerStatus: "pending",
                    updatedAt: now,
                },
            },
        );
        const applicant = ObjectId.isValid(req.user.userId)
            ? await collections.users.findOne(
                  { _id: new ObjectId(req.user.userId) },
                  { projection: { image: 1, name: 1 } },
              )
            : null;

        await notifyAdmins({
            type: "seller_application.submitted",
            category: "account",
            priority: "high",
            title: "New seller application",
            message: `${businessName.trim()} applied to become a seller. Review the business details and identity document.`,
            image: buildNotificationImage(
                applicant?.image,
                applicant?.name || businessName.trim(),
            ),
            link: `/dashboard/admin/sellers?application=${applicationId}`,
            actionLabel: "Review application",
            metadata: {
                applicationId,
                applicantId: req.user.userId,
                businessName: businessName.trim(),
            },
        });

        return res.status(201).json({
            application: { ...application, _id: result.insertedId },
        });
    } catch (err) {
        console.error("Seller application failed:", err.message);
        return res.status(500).json({ error: "Failed to submit application." });
    }
});

router.patch("/me/document", verifyToken, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    const documentReference = parseIdentityDocumentReference(
        req.body.nidOrDocument,
    );
    if (
        !documentReference ||
        documentReference.uploadedBy !== req.user.userId
    ) {
        return res.status(400).json({ error: "Upload a valid identity document." });
    }

    try {
        const application = await collections.sellerApplications.findOne(
            { userId: req.user.userId, status: "pending" },
            { sort: { createdAt: -1 } },
        );
        if (!application) {
            return res.status(404).json({ error: "Pending application not found." });
        }
        await collections.sellerApplications.updateOne(
            { _id: application._id },
            { $set: { nidOrDocument: JSON.stringify(documentReference) } },
        );
        return res.json({ success: true });
    } catch (err) {
        console.error("Attach identity document failed:", err.message);
        return res.status(500).json({ error: "Failed to attach identity document." });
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

router.get("/:id/document", verifyToken, verifyAdmin, async (req, res) => {
    if (!isDbConnected()) {
        return res.status(503).json({ error: "Database not connected." });
    }
    if (!ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ error: "Invalid application ID." });
    }
    try {
        const application = await collections.sellerApplications.findOne(
            { _id: new ObjectId(req.params.id) },
            { projection: { nidOrDocument: 1, userId: 1 } },
        );
        if (!application) {
            return res.status(404).json({ error: "Application not found." });
        }
        const reference = parseIdentityDocumentReference(
            application.nidOrDocument,
        );
        if (!reference) {
            return res.status(404).json({ error: "Identity document not found." });
        }
        if (!isIdentityDocumentOwnedBy(application.nidOrDocument, application.userId)) {
            return res.status(404).json({ error: "Identity document not found." });
        }
        return res.json({ reference });
    } catch (err) {
        console.error("Fetch identity document reference failed:", err.message);
        return res.status(500).json({ error: "Failed to fetch identity document." });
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
        const applicationsWithUser = await Promise.all(
            applications.map(async (application) => {
                const user = ObjectId.isValid(application.userId)
                    ? await collections.users.findOne(
                        { _id: new ObjectId(application.userId) },
                        { projection: { sellerStatus: 1, isBanned: 1 } },
                    )
                    : null;
                return {
                    ...application,
                    sellerStatus: user?.sellerStatus || application.status,
                    isBanned: Boolean(user?.isBanned),
                };
            }),
        );
        return res.json({ applications: applicationsWithUser });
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
        if (
            status === "approved" &&
            !isIdentityDocumentOwnedBy(app.nidOrDocument, app.userId)
        ) {
            return res.status(400).json({
                error: "The applicant must upload an identity document before approval.",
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
            const sellerId = new ObjectId(app.userId);
            await updateSellerProfileWithShopSlug(sellerId, {
                role: "seller",
                sellerStatus: "approved",
                businessName: app.businessName,
                businessDescription: app.businessDescription,
            });
        } else {
            await collections.users.updateOne(
                { _id: new ObjectId(app.userId), role: "seller" },
                { $set: { sellerStatus: "rejected", updatedAt: now } },
            );
        }

        const approved = status === "approved";
        await createNotification({
            userId: app.userId,
            type: approved
                ? "seller_application.approved"
                : "seller_application.rejected",
            category: "account",
            priority: approved ? "normal" : "high",
            title: approved
                ? "Seller application approved"
                : "Seller application rejected",
            message: approved
                ? `Your seller account for "${app.businessName}" is approved. You can now create listings.`
                : `Your seller application for "${app.businessName}" was rejected. Update and resubmit it from your dashboard.`,
            image: null,
            link: approved ? "/dashboard/seller" : "/dashboard/user/become-seller",
            actionLabel: approved
                ? "Open seller dashboard"
                : "Update application",
            metadata: {
                applicationId: app._id.toString(),
                status,
                businessName: app.businessName,
            },
        });

        return res.json({ success: true, status });
    } catch (err) {
        console.error("Review application failed:", err.message);
        return res.status(500).json({ error: "Failed to review application." });
    }
});

export default router;

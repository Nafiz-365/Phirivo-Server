import { z } from "zod";

const identityDocumentReferenceSchema = z.object({
    provider: z.literal("cloudinary"),
    publicId: z.string().min(1).max(255),
    format: z.enum(["pdf", "jpg", "jpeg", "png", "webp"]),
    version: z.number().int().positive(),
    uploadedBy: z.string().min(1),
}).strict();

export function parseIdentityDocumentReference(value) {
    if (typeof value !== "string" || !value) return null;
    try {
        const parsed = identityDocumentReferenceSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function isIdentityDocumentOwnedBy(value, userId) {
    return parseIdentityDocumentReference(value)?.uploadedBy === userId;
}

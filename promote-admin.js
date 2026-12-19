import "dotenv/config";
import { MongoClient } from "mongodb";

const email = process.argv[2]?.toLowerCase();
if (!email) {
    console.error("Usage: npm run promote <email>");
    process.exit(1);
}

const uri = process.env.MONGODB_URI;
if (!uri) {
    console.error("MONGODB_URI not set in .env.local");
    process.exit(1);
}

const client = new MongoClient(uri);
await client.connect();
const db = client.db(process.env.MONGODB_DB_NAME || "phirivo");
// BetterAuth uses the singular "user" collection
const users = db.collection("user");

const result = await users.updateOne(
    { email },
    {
        $set: {
            role: "admin",
            sellerStatus: "",
            updatedAt: new Date(),
        },
    },
);

if (result.matchedCount === 0) {
    console.error(`✗ No user found with email: ${email}`);
    console.error(
        "  Register through the app first, then run this script again.",
    );
} else {
    console.log(`✓ Promoted ${email} to admin`);
}
await client.close();

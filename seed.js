import "dotenv/config";
import { MongoClient } from "mongodb";

const CATEGORIES = [
    {
        name: "Electronics",
        description: "Phones, laptops, cameras, and other gadgets",
        image: "https://images.unsplash.com/photo-1498049794561-7780e7231661?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Furniture",
        description: "Chairs, tables, shelves, and home furniture",
        image: "https://images.unsplash.com/photo-1555041469-a586c61ea9bc?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Vehicles",
        description: "Cars, bikes, and other vehicles",
        image: "https://images.unsplash.com/photo-1486262715619-67b85e0b08d3?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Books",
        description: "Textbooks, novels, and reading material",
        image: "https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Fashion",
        description: "Clothing, shoes, and accessories",
        image: "https://images.unsplash.com/photo-1483985988355-763728e1935b?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Home Appliances",
        description: "Kitchen and household appliances",
        image: "https://images.unsplash.com/photo-1556909114-f6e7ad7d3136?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Sports & Outdoors",
        description: "Fitness gear, bicycles, camping equipment",
        image: "https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
    {
        name: "Toys & Games",
        description: "Children's toys, board games, collectibles",
        image: "https://images.unsplash.com/photo-1558060370-d644479cb6f7?auto=format&fit=crop&w=800&q=80",
        isActive: true,
    },
];

async function seed() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error("✗ MONGODB_URI not set in .env.local");
        process.exit(1);
    }

    const client = new MongoClient(uri);
    await client.connect();
    const db = client.db(process.env.MONGODB_DB_NAME || "phirivo");
    const categories = db.collection("categories");

    let inserted = 0;
    let skipped = 0;

    for (const cat of CATEGORIES) {
        const exists = await categories.findOne({ name: cat.name });
        if (exists) {
            skipped++;
            continue;
        }
        await categories.insertOne({ ...cat, createdAt: new Date() });
        inserted++;
    }

    console.log(`✓ Categories: inserted ${inserted}, skipped ${skipped}`);
    console.log("\nNext: create an admin account.");
    console.log(
        "  1. Register through the app at http://localhost:3000 (Step 3).",
    );
    console.log("  2. Run: npm run promote <your-email>");

    await client.close();
}

seed().catch((err) => {
    console.error("✗ Seed failed:", err);
    process.exit(1);
});

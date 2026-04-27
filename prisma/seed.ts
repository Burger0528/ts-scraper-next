import { PrismaClient } from "../src/generated/prisma";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import bcrypt from "bcrypt";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

async function main() {
    const adminPassword = await bcrypt.hash("admin123", 10);
    const userPassword = await bcrypt.hash("user123", 10);

    await prisma.user.upsert({
        where: { email: "andres@admin.com" },
        update: {},
        create: {
            email: "andres@admin.com",
            password: adminPassword,
            role: "ADMIN",
        },
    });

    await prisma.user.upsert({
        where: { email: "andres@user.com" },
        update: {},
        create: {
            email: "andres@user.com",
            password: userPassword,
            role: "USER",
        },
    });

    console.log("Seed completado: andres@admin.com (ADMIN) y andres@user.com (USER)");
}

main()
    .catch((e) => { console.error(e); process.exit(1); })
    .finally(() => prisma.$disconnect());

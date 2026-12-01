const { PrismaClient } = require("@prisma/client");

const createPrismaClient = () =>
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"]
  });

const prisma = globalThis.__neovietPrisma || createPrismaClient();

if (!globalThis.__neovietPrisma) {
  globalThis.__neovietPrisma = prisma;
}

module.exports = prisma;

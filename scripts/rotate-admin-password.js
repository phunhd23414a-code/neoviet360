#!/usr/bin/env node
/**
 * Rotates an admin user's bcrypt password hash using environment variables:
 *   ADMIN_EMAIL        - target user email
 *   ADMIN_NEW_PASSWORD - new password (min 12 characters)
 *
 * Usage:
 *   ADMIN_EMAIL=admin@neoviet360.vn ADMIN_NEW_PASSWORD=... node scripts/rotate-admin-password.js
 */
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const MIN_ADMIN_PASSWORD_LENGTH = 12;
const BCRYPT_ROUNDS = 12;

function validateRotationEnv(env = process.env) {
  const email = String(env.ADMIN_EMAIL || "").trim().toLowerCase();
  const newPassword = String(env.ADMIN_NEW_PASSWORD || "");

  if (!email || !email.includes("@")) {
    throw new Error("ADMIN_EMAIL environment variable is required and must be a valid email.");
  }
  if (!newPassword || newPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
    throw new Error(
      `ADMIN_NEW_PASSWORD environment variable is required and must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`
    );
  }
  return { email, newPassword };
}

async function rotateAdminPassword({ prismaClient, env = process.env } = {}) {
  const { email, newPassword } = validateRotationEnv(env);
  const prisma = prismaClient || new PrismaClient();
  const shouldDisconnect = !prismaClient;

  try {
    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true }
    });
    if (!existing) {
      throw new Error(`Admin user not found for email: ${email}`);
    }

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await prisma.user.update({
      where: { email },
      data: { passwordHash }
    });

    return { ok: true, email };
  } finally {
    if (shouldDisconnect && typeof prisma.$disconnect === "function") {
      await prisma.$disconnect();
    }
  }
}

module.exports = { rotateAdminPassword, validateRotationEnv };

if (require.main === module) {
  rotateAdminPassword()
    .then(({ email }) => {
      console.log(`Password hash updated successfully for ${email}.`);
    })
    .catch((err) => {
      console.error(`Failed to rotate admin password: ${err.message || err}`);
      process.exitCode = 1;
    });
}

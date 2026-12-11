const prisma = require("./src/config/prisma");
const bcrypt = require("bcryptjs");

async function test() {
  const email = process.env.TEST_EMAIL;
  const password = process.env.TEST_PASSWORD;
  if (!email || !password) {
    throw new Error("Set TEST_EMAIL and TEST_PASSWORD env vars to run test-hash.js");
  }

  const user = await prisma.user.findUnique({ where: { email } });
  console.log("User found:", !!user);
  console.log("Has passwordHash:", !!user?.passwordHash);
  console.log("PasswordHash length:", user?.passwordHash?.length);

  if (user?.passwordHash) {
    const ok = await bcrypt.compare(password, user.passwordHash);
    console.log("Password match:", ok);
  }

  await prisma.$disconnect();
}

test().catch(console.error);

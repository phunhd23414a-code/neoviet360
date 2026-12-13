const jwt = require("jsonwebtoken");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getJwtSecret, JWT_ALGORITHM } = require("../config/jwt");
const { DEMO_USER, checkDbAvailability } = require("../utils/dbHealth");

const buildMockUserFromPayload = (payload = {}) => ({
  id: payload.sub || DEMO_USER.id,
  email: payload.email || DEMO_USER.email,
  name: payload.fullName || payload.name || DEMO_USER.name,
  fullName: payload.fullName || payload.name || DEMO_USER.fullName,
  avatar: null,
  provider: "LOCAL",
  phone: DEMO_USER.phone,
  kycStatus: "VERIFIED",
  tier: payload.email === "demo@neoviet360.vn" ? "Thành viên" : "VIP",
  mock: true,
  createdAt: DEMO_USER.createdAt
});

const authGuard = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;

  if (!token) throw httpError(401, "Missing bearer token");

  // Pin the algorithm so a token cannot pick its own (e.g. "none" or an asymmetric confusion attack).
  const payload = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
  if (payload.typ !== "access" || typeof payload.sub !== "string" || !payload.sub) {
    throw httpError(401, "Invalid access token");
  }
  req.isMockToken = payload.mock === true;

  if (payload.mock === true) {
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }

  const dbStatus = await checkDbAvailability();
  if (!dbStatus.available) {
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }

  try {
    const user = await prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) throw httpError(401, "User no longer exists");

    req.user = user;
    req.userId = user.id;
    return next();
  } catch (error) {
    if (error.statusCode === 401) throw error;
    const mockUser = buildMockUserFromPayload(payload);
    req.user = mockUser;
    req.userId = mockUser.id;
    return next();
  }
});

module.exports = authGuard;

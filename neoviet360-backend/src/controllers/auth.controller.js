const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const axios = require("axios");
const { OAuth2Client } = require("google-auth-library");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getJwtSecret, JWT_ALGORITHM } = require("../config/jwt");
const {
  DEMO_USERS,
  DEMO_PASSWORDS,
  checkDbAvailability,
  triggerSupabaseRestore
} = require("../utils/dbHealth");

const signToken = (user, { mock = false } = {}) =>
  jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name || user.fullName,
      fullName: user.fullName || user.name,
      ...(mock ? { mock: true } : {})
    },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: process.env.JWT_EXPIRES_IN || (mock ? "24h" : "7d") }
  );

const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  name: user.name || user.fullName,
  fullName: user.fullName || user.name,
  avatar: user.avatar || null,
  provider: user.provider || "LOCAL",
  phone: user.phone || null,
  kycStatus: user.kycStatus || "VERIFIED",
  tier: user.tier || "Thành viên",
  createdAt: user.createdAt
});

const triggerRestoreInBackground = () => {
  if (process.env.SUPABASE_ACCESS_TOKEN && process.env.SUPABASE_PROJECT_REF) {
    Promise.resolve()
      .then(() => triggerSupabaseRestore())
      .catch(() => {});
  }
};

const register = asyncHandler(async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password) throw httpError(400, "Email và mật khẩu là bắt buộc.");

  const normalizedEmail = String(email).trim().toLowerCase();
  const dbStatus = await checkDbAvailability({ timeoutMs: 2500 });

  if (!dbStatus.available) {
    triggerRestoreInBackground();
    const displayName = (name && String(name).trim()) || normalizedEmail.split("@")[0];
    const demoUser = {
      id: `mock-${Date.now()}`,
      email: normalizedEmail,
      name: displayName,
      fullName: displayName,
      avatar: null,
      provider: "LOCAL",
      phone: "0909123456",
      kycStatus: "VERIFIED",
      tier: "Thành viên",
      createdAt: new Date().toISOString()
    };

    return res.status(201).json({
      token: signToken(demoUser, { mock: true }),
      user: publicUser(demoUser),
      mode: "demo",
      dbStatus: "paused_or_unreachable",
      _mock: true,
      _notice: "Registered in instant demo mode while database wakes up"
    });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        name: name || normalizedEmail.split("@")[0],
        provider: "LOCAL"
      }
    });

    return res.status(201).json({
      token: signToken(user),
      user: publicUser(user),
      mode: "live",
      dbStatus: "connected"
    });
  } catch (error) {
    if (error.code === "P2002") {
      throw httpError(409, "Email này đã được đăng ký.");
    }
    triggerRestoreInBackground();
    const displayName = (name && String(name).trim()) || normalizedEmail.split("@")[0];
    const demoUser = {
      id: `mock-${Date.now()}`,
      email: normalizedEmail,
      name: displayName,
      fullName: displayName,
      avatar: null,
      provider: "LOCAL",
      phone: "0909123456",
      kycStatus: "VERIFIED",
      tier: "Thành viên",
      createdAt: new Date().toISOString()
    };
    return res.status(201).json({
      token: signToken(demoUser, { mock: true }),
      user: publicUser(demoUser),
      mode: "demo",
      dbStatus: "paused_or_unreachable",
      _mock: true
    });
  }
});

const login = asyncHandler(async (req, res) => {
  const { email, username, password } = req.body || {};
  const loginEmail = String(email || username || "").trim().toLowerCase();
  if (!loginEmail || !password) {
    throw httpError(400, "Vui lòng nhập đầy đủ email và mật khẩu.");
  }

  let user = null;
  let dbAvailable = false;

  const dbStatus = await checkDbAvailability({ timeoutMs: 2500 });
  dbAvailable = dbStatus.available;

  if (dbAvailable) {
    try {
      user = await prisma.user.findUnique({ where: { email: loginEmail } });
    } catch (dbError) {
      console.warn("[Auth] Database query failed, falling back to demo mode:", dbError.message);
      dbAvailable = false;
    }
  }

  if (dbAvailable && user) {
    if (!user.passwordHash) throw httpError(401, "Email hoặc mật khẩu không chính xác.");

    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) throw httpError(401, "Email hoặc mật khẩu không chính xác.");

    return res.json({
      token: signToken(user),
      user: publicUser(user),
      mode: "live",
      dbStatus: "connected"
    });
  }

  if (!dbAvailable) {
    triggerRestoreInBackground();
  }

  const mockUser = DEMO_USERS.find((u) => u.email.toLowerCase() === loginEmail);
  const mockPassword = DEMO_PASSWORDS[loginEmail];

  if (mockUser && mockPassword === password) {
    const mockToken = signToken(mockUser, { mock: true });
    return res.json({
      token: mockToken,
      user: publicUser(mockUser),
      mode: "demo",
      dbStatus: dbAvailable ? "connected_unseeded" : "paused_or_unreachable",
      _mock: true,
      _notice: "Logged in with demo credentials (database unavailable)"
    });
  }

  throw httpError(401, "Email hoặc mật khẩu không chính xác.");
});

const me = asyncHandler(async (req, res) => {
  res.json({
    user: publicUser(req.user),
    mode: req.user?.mock ? "demo" : "live"
  });
});

const googleStart = (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID || "",
    redirect_uri: process.env.GOOGLE_CALLBACK_URL || "http://localhost:3001/api/auth/google/callback",
    response_type: "code",
    scope: "openid email profile",
    access_type: "offline",
    prompt: "consent"
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
};

const googleCallback = asyncHandler(async (req, res) => {
  const { code } = req.query;
  if (!code) throw httpError(400, "Missing Google authorization code");

  const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
  const { tokens } = await client.getToken({
    code,
    redirect_uri: process.env.GOOGLE_CALLBACK_URL || "http://localhost:3001/api/auth/google/callback"
  });

  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: process.env.GOOGLE_CLIENT_ID
  });

  const profile = ticket.getPayload();
  const user = await prisma.user.upsert({
    where: { email: profile.email },
    update: {
      name: profile.name || profile.email,
      avatar: profile.picture,
      provider: "GOOGLE",
      providerId: profile.sub
    },
    create: {
      email: profile.email,
      name: profile.name || profile.email,
      avatar: profile.picture,
      provider: "GOOGLE",
      providerId: profile.sub
    }
  });

  const token = signToken(user);
  res.redirect(`${process.env.FRONTEND_AUTH_REDIRECT || "http://localhost:5500/#/login"}?token=${encodeURIComponent(token)}`);
});

const zaloStart = (req, res) => {
  const params = new URLSearchParams({
    app_id: process.env.ZALO_APP_ID || "",
    redirect_uri: process.env.ZALO_CALLBACK_URL || "http://localhost:3001/api/auth/zalo/callback"
  });
  res.redirect(`https://oauth.zaloapp.com/v4/permission?${params.toString()}`);
};

const zaloCallback = asyncHandler(async (req, res) => {
  const { code } = req.query;
  if (!code) throw httpError(400, "Missing Zalo authorization code");

  const tokenResponse = await axios.post("https://oauth.zaloapp.com/v4/access_token", new URLSearchParams({
    code,
    app_id: process.env.ZALO_APP_ID || "",
    grant_type: "authorization_code"
  }), {
    headers: {
      secret_key: process.env.ZALO_APP_SECRET || "",
      "Content-Type": "application/x-www-form-urlencoded"
    }
  });

  const accessToken = tokenResponse.data.access_token;
  const profileResponse = await axios.get("https://graph.zalo.me/v2.0/me?fields=id,name,picture", {
    headers: { access_token: accessToken }
  });

  const profile = profileResponse.data;
  const email = `zalo-${profile.id}@neoviet360.local`;
  const user = await prisma.user.upsert({
    where: { email },
    update: {
      name: profile.name || "Zalo User",
      avatar: profile.picture?.data?.url,
      provider: "ZALO",
      providerId: String(profile.id)
    },
    create: {
      email,
      name: profile.name || "Zalo User",
      avatar: profile.picture?.data?.url,
      provider: "ZALO",
      providerId: String(profile.id)
    }
  });

  const token = signToken(user);
  res.redirect(`${process.env.FRONTEND_AUTH_REDIRECT || "http://localhost:5500/#/login"}?token=${encodeURIComponent(token)}`);
});

module.exports = {
  register,
  login,
  me,
  googleStart,
  googleCallback,
  zaloStart,
  zaloCallback,
  signToken,
  publicUser
};

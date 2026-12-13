const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const axios = require("axios");
const { OAuth2Client } = require("google-auth-library");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const { httpError } = require("../utils/httpError");
const { getJwtSecret, JWT_ALGORITHM, ACCESS_TOKEN_TTL, isProductionRuntime } = require("../config/jwt");
const {
  DEMO_USERS,
  DEMO_PASSWORDS,
  checkDbAvailability,
  triggerSupabaseRestore
} = require("../utils/dbHealth");

const STEP_UP_TTL_SECONDS = 300;
const DEMO_REGISTERED_PASSWORDS = new Map();
const MAX_DEMO_REGISTERED_ENTRIES = 500;

function rememberDemoPasswordHash(userId, hash) {
  if (DEMO_REGISTERED_PASSWORDS.size >= MAX_DEMO_REGISTERED_ENTRIES) {
    const oldestKey = DEMO_REGISTERED_PASSWORDS.keys().next().value;
    DEMO_REGISTERED_PASSWORDS.delete(oldestKey);
  }
  DEMO_REGISTERED_PASSWORDS.set(userId, hash);
}

const signToken = (user, { mock = false } = {}) =>
  jwt.sign(
    {
      sub: user.id,
      typ: "access",
      email: user.email,
      name: user.name || user.fullName,
      fullName: user.fullName || user.name,
      ...(mock ? { mock: true } : {})
    },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: ACCESS_TOKEN_TTL }
  );

const signStepUpToken = (userId, purpose = "transfer") =>
  jwt.sign(
    {
      sub: userId,
      purpose,
      typ: "step_up"
    },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: STEP_UP_TTL_SECONDS }
  );

const verifyStepUpToken = (token, { userId, purpose = "transfer" } = {}) => {
  if (!token || typeof token !== "string") {
    throw httpError(403, "Yêu cầu xác thực mật khẩu trước khi chuyển tiền.");
  }
  let payload;
  try {
    payload = jwt.verify(token.trim(), getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
  } catch {
    throw httpError(403, "Mã xác thực chuyển tiền không hợp lệ hoặc đã hết hạn. Vui lòng xác nhận lại mật khẩu.");
  }
  if (
    !payload ||
    payload.typ !== "step_up" ||
    payload.purpose !== purpose ||
    !userId ||
    payload.sub !== userId
  ) {
    throw httpError(403, "Mã xác thực chuyển tiền không khớp người dùng hoặc mục đích giao dịch.");
  }
  return payload;
};

const publicUser = (user) => ({
  id: user.id,
  email: user.email,
  name: user.name || user.fullName,
  fullName: user.fullName || user.name,
  avatar: user.avatar || null,
  provider: user.provider || "LOCAL",
  hasPassword:
    user.hasPassword !== undefined
      ? Boolean(user.hasPassword)
      : user.mock
        ? (user.provider || "LOCAL") === "LOCAL"
        : Boolean(user.passwordHash),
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
  const dbStatus = await checkDbAvailability();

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
      hasPassword: true,
      phone: "0909123456",
      kycStatus: "VERIFIED",
      tier: "Thành viên",
      createdAt: new Date().toISOString()
    };
    const demoPasswordHash = await bcrypt.hash(password, 10);
    rememberDemoPasswordHash(demoUser.id, demoPasswordHash);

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
      hasPassword: true,
      phone: "0909123456",
      kycStatus: "VERIFIED",
      tier: "Thành viên",
      createdAt: new Date().toISOString()
    };
    const demoPasswordHash = await bcrypt.hash(password, 10);
    rememberDemoPasswordHash(demoUser.id, demoPasswordHash);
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

  const dbStatus = await checkDbAvailability();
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

const verifyPassword = asyncHandler(async (req, res) => {
  const { password } = req.body || {};
  if (!password || typeof password !== "string") {
    throw httpError(400, "Vui lòng nhập mật khẩu để xác nhận.");
  }

  // Demo/mock session verification
  if (req.user?.mock) {
    if (req.isMockToken === false) {
      throw httpError(503, "Không thể xác minh mật khẩu khi cơ sở dữ liệu chưa sẵn sàng.");
    }
    const emailKey = String(req.user.email || "").toLowerCase();
    const expectedDemoPassword = DEMO_PASSWORDS[emailKey];
    if (expectedDemoPassword !== undefined) {
      if (expectedDemoPassword !== password) {
        throw httpError(401, "Mật khẩu xác nhận không chính xác.");
      }
    } else if (DEMO_REGISTERED_PASSWORDS.has(req.user.id)) {
      const storedHash = DEMO_REGISTERED_PASSWORDS.get(req.user.id);
      const okDemo = await bcrypt.compare(password, storedHash);
      if (!okDemo) {
        throw httpError(401, "Mật khẩu xác nhận không chính xác.");
      }
    }
    else {
      throw httpError(503, "Không thể xác minh mật khẩu lúc này. Vui lòng đăng nhập lại khi dịch vụ khôi phục.");
    }
    return res.json({
      ok: true,
      verified: true,
      mode: "demo",
      stepUpToken: signStepUpToken(req.userId, "transfer"),
      expiresInSeconds: STEP_UP_TTL_SECONDS
    });
  }

  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  if (!user) throw httpError(401, "Người dùng không tồn tại.");
  if (!user.passwordHash) {
    throw httpError(400, "Tài khoản đăng nhập qua OAuth chưa thiết lập mật khẩu cục bộ.");
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    throw httpError(401, "Mật khẩu xác nhận không chính xác.");
  }

  return res.json({
    ok: true,
    verified: true,
    mode: "live",
    stepUpToken: signStepUpToken(user.id, "transfer"),
    expiresInSeconds: STEP_UP_TTL_SECONDS
  });
});

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

function getOAuthStateCookieConfig(provider) {
  return {
    name: `nv_${provider}_state`,
    options: {
      httpOnly: true,
      secure: isProductionRuntime(),
      sameSite: "lax",
      path: `/api/auth/${provider}`
    }
  };
}

function issueOAuthStateCookie(res, provider) {
  const { name, options } = getOAuthStateCookieConfig(provider);
  const state = jwt.sign(
    { typ: "oauth_state", provider, nonce: crypto.randomBytes(32).toString("hex") },
    getJwtSecret(),
    { algorithm: JWT_ALGORITHM, expiresIn: "10m" }
  );
  res.cookie(name, state, { ...options, maxAge: OAUTH_STATE_TTL_MS });
  return state;
}

function verifyOAuthStateCookie(req, res, provider, invalidMessage) {
  const { name, options } = getOAuthStateCookieConfig(provider);
  const prefix = `${name}=`;
  const rawCookie = String(req.headers?.cookie || "")
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(prefix))
    ?.slice(prefix.length);
  const state = req.query?.state;
  res.clearCookie(name, options);
  try {
    const cookie = rawCookie ? decodeURIComponent(rawCookie) : "";
    if (typeof state !== "string" || !cookie) {
      throw new Error("missing state");
    }
    const cookieBuf = Buffer.from(cookie, "utf8");
    const stateBuf = Buffer.from(state, "utf8");
    if (cookieBuf.length !== stateBuf.length || !crypto.timingSafeEqual(cookieBuf, stateBuf)) {
      throw new Error("state mismatch");
    }
    const claims = jwt.verify(state, getJwtSecret(), { algorithms: [JWT_ALGORITHM] });
    if (claims.typ !== "oauth_state" || claims.provider !== provider || !claims.nonce) {
      throw new Error("invalid state");
    }
  } catch {
    throw httpError(400, invalidMessage);
  }
}

const googleStart = (req, res) => {
  const state = issueOAuthStateCookie(res, "google");
  const params = new URLSearchParams({
    state,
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
  verifyOAuthStateCookie(
    req,
    res,
    "google",
    "Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn. Vui lòng thử lại."
  );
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
  const state = issueOAuthStateCookie(res, "zalo");
  const params = new URLSearchParams({
    state,
    app_id: process.env.ZALO_APP_ID || "",
    redirect_uri: process.env.ZALO_CALLBACK_URL || "http://localhost:3001/api/auth/zalo/callback"
  });
  res.redirect(`https://oauth.zaloapp.com/v4/permission?${params.toString()}`);
};

const zaloCallback = asyncHandler(async (req, res) => {
  verifyOAuthStateCookie(
    req,
    res,
    "zalo",
    "Phiên đăng nhập Zalo không hợp lệ hoặc đã hết hạn. Vui lòng thử lại."
  );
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
  verifyPassword,
  googleStart,
  googleCallback,
  zaloStart,
  zaloCallback,
  signToken,
  signStepUpToken,
  verifyStepUpToken,
  STEP_UP_TTL_SECONDS,
  publicUser
};

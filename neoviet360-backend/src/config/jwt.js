// Single source of truth for the JWT signing secret.
//
// Production (NODE_ENV=production or any Vercel deployment) FAILS CLOSED: a missing or short
// JWT_SECRET makes sign/verify throw instead of silently falling back to a value that is public in
// this repository (anyone could otherwise forge a login token for any account).
// Local development and the test suite keep a fixed fallback so they work without configuration.

const DEV_FALLBACK_SECRET = "dev-only-secret-change-me";
const MIN_SECRET_LENGTH = 32;
const JWT_ALGORITHM = "HS256";
const ACCESS_TOKEN_TTL = process.env.JWT_EXPIRES_IN || "2h";

const isProductionRuntime = () =>
  process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);

function getJwtSecret() {
  const secret = (process.env.JWT_SECRET || "").trim();
  if (secret.length >= MIN_SECRET_LENGTH) return secret;
  if (isProductionRuntime()) {
    const err = new Error(
      `JWT_SECRET is missing or shorter than ${MIN_SECRET_LENGTH} characters; refusing to sign or verify tokens in production.`
    );
    err.status = 500;
    err.expose = false;
    throw err;
  }
  return secret || DEV_FALLBACK_SECRET;
}

module.exports = { getJwtSecret, isProductionRuntime, JWT_ALGORITHM, ACCESS_TOKEN_TTL, MIN_SECRET_LENGTH, DEV_FALLBACK_SECRET };

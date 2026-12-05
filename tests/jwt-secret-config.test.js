// JWT secret handling must fail closed in production (no public fallback secret on Vercel).
const assert = require('assert');
const path = require('path');

const MODULE = path.join(__dirname, '../neoviet360-backend/src/config/jwt');

function loadWithEnv(env) {
  const saved = { NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL, JWT_SECRET: process.env.JWT_SECRET };
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  delete require.cache[require.resolve(MODULE)];
  try {
    return require(MODULE);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function withEnv(env, fn) {
  const saved = { NODE_ENV: process.env.NODE_ENV, VERCEL: process.env.VERCEL, JWT_SECRET: process.env.JWT_SECRET };
  for (const key of Object.keys(saved)) delete process.env[key];
  Object.assign(process.env, env);
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const jwtConfig = loadWithEnv({});
const strong = 'x'.repeat(48);

// 1. Development / tests: fallback keeps local runs working without configuration.
withEnv({}, () => assert.strictEqual(jwtConfig.getJwtSecret(), jwtConfig.DEV_FALLBACK_SECRET));

// 2. Production without a secret must throw (never sign with the public fallback).
withEnv({ NODE_ENV: 'production' }, () => assert.throws(() => jwtConfig.getJwtSecret(), /JWT_SECRET/));
withEnv({ VERCEL: '1' }, () => assert.throws(() => jwtConfig.getJwtSecret(), /JWT_SECRET/));

// 3. Production with a short secret must throw too.
withEnv({ VERCEL: '1', JWT_SECRET: 'short-secret' }, () => assert.throws(() => jwtConfig.getJwtSecret(), /32/));

// 4. Production with a strong secret returns it.
withEnv({ VERCEL: '1', JWT_SECRET: strong }, () => assert.strictEqual(jwtConfig.getJwtSecret(), strong));

// 5. Tokens signed with the old public fallback are rejected once a real secret is configured.
const jwt = require('jsonwebtoken');
const forged = jwt.sign({ sub: 'attacker', email: 'victim@example.com' }, jwtConfig.DEV_FALLBACK_SECRET, { algorithm: 'HS256' });
withEnv({ VERCEL: '1', JWT_SECRET: strong }, () => {
  assert.throws(() => jwt.verify(forged, jwtConfig.getJwtSecret(), { algorithms: [jwtConfig.JWT_ALGORITHM] }), /invalid signature/);
});

// 6. Unsigned ("alg: none") tokens are rejected by the pinned algorithm list.
const unsigned = jwt.sign({ sub: 'attacker' }, null, { algorithm: 'none' });
withEnv({ VERCEL: '1', JWT_SECRET: strong }, () => {
  assert.throws(() => jwt.verify(unsigned, jwtConfig.getJwtSecret(), { algorithms: [jwtConfig.JWT_ALGORITHM] }));
});

console.log('jwt-secret-config: all assertions passed');

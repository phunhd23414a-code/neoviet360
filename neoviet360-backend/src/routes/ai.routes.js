const express = require("express");
const authGuard = require("../middleware/authGuard");
const { createRateLimiter, globalLlmRateLimiter } = require("../middleware/rateLimit");
const {
  nl2sqlHandler,
  kbSearchHandler,
  bootstrapKbHandler,
  triageHandler,
  streamCopilotHandler,
  listActionsHandler,
  confirmActionHandler,
  rejectActionHandler
} = require("../controllers/ai.controller");

const router = express.Router();

// All AI & KB endpoints require a verified JWT session.
router.use(authGuard);

const aiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.AI_SQL_MAX_PER_MIN || 20),
  message: "AI rate limit reached; retry in a minute."
});

const kbRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.AI_KB_MAX_PER_MIN || 30),
  message: "KB search rate limit reached; retry in a minute."
});

router.post("/sql", aiRateLimiter, globalLlmRateLimiter, nl2sqlHandler);
router.get("/kb/search", kbRateLimiter, kbSearchHandler);
router.post("/triage", aiRateLimiter, globalLlmRateLimiter, triageHandler);
router.post("/stream", aiRateLimiter, globalLlmRateLimiter, streamCopilotHandler);

// Human-in-the-Loop state mutations & admin pgvector bootstrap
router.post("/kb/bootstrap", aiRateLimiter, bootstrapKbHandler);
router.get("/actions", listActionsHandler);
router.post("/actions/:actionId/confirm", confirmActionHandler);
router.post("/actions/:actionId/reject", rejectActionHandler);

module.exports = router;

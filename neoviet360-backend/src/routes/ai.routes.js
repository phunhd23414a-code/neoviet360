const express = require("express");
const authGuard = require("../middleware/authGuard");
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

// Optional JWT attach for read/proposal routes so authenticated users own their HITL action proposals.
const optionalAuth = (req, res, next) => {
  if (!req.headers.authorization) return next();
  return authGuard(req, res, (err) => {
    if (err) return next(); // invalid/stale token falls back to demo user for read/propose endpoints
    return next();
  });
};

router.post("/sql", nl2sqlHandler);
router.get("/kb/search", kbSearchHandler);
router.post("/triage", optionalAuth, triageHandler);
router.post("/stream", optionalAuth, streamCopilotHandler);

// Human-in-the-Loop state mutations & admin pgvector bootstrap strictly require a verified JWT session.
router.post("/kb/bootstrap", authGuard, bootstrapKbHandler);
router.get("/actions", authGuard, listActionsHandler);
router.post("/actions/:actionId/confirm", authGuard, confirmActionHandler);
router.post("/actions/:actionId/reject", authGuard, rejectActionHandler);

module.exports = router;

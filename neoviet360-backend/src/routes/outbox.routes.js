const express = require("express");
const prisma = require("../config/prisma");
const asyncHandler = require("../utils/asyncHandler");
const dispatcher = require("../outbox/dispatcher");

const router = express.Router();

// Called by the scheduled GitHub Action (and Vercel cron, which sends GET). Not for browsers.
const handle = asyncHandler(async (req, res) => {
  const auth = dispatcher.authorize(req.headers.authorization);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.error });
  const result = await dispatcher.runDispatch({ prisma });
  res.set("Cache-Control", "no-store");
  return res.json(result);
});

router.post("/dispatch", handle);
router.get("/dispatch", handle);

module.exports = router;

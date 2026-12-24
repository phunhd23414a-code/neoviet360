const express = require("express");
const authGuard = require("../middleware/authGuard");
const { createRateLimiter, globalLlmRateLimiter } = require("../middleware/rateLimit");
const requireLive = require("../middleware/requireLive");
const { exchange } = require("../controllers/fx.controller");
const { cryptoPrices } = require("../controllers/invest.controller");
const e = require("../controllers/external.controller");

const router = express.Router();

const chatRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: Number(process.env.CHAT_RATE_LIMIT_MAX || 20),
  message: "Chat rate limit reached; retry in a minute."
});

router.get("/fx-rates", e.getFxRates);
router.post("/fx/exchange", authGuard, requireLive, exchange);
router.get("/crypto", cryptoPrices);
router.post("/chat", authGuard, chatRateLimiter, globalLlmRateLimiter, e.chat);
router.get("/carbon", authGuard, e.getCarbonTracks);
router.post("/carbon", authGuard, e.addCarbonTrack);

module.exports = router;

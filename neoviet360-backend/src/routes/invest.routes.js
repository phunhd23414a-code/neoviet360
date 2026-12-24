const express = require("express");
const authGuard = require("../middleware/authGuard");
const requireLive = require("../middleware/requireLive");
const { createRateLimiter } = require("../middleware/rateLimit");
const invest = require("../controllers/invest.controller");

const router = express.Router();
router.use(authGuard);

// Every asset has its own history at the source, so one person cannot ask for all of them at once.
const historyLimiter = createRateLimiter({ windowMs: 60_000, max: 60, message: "Bạn đã xem quá nhiều biểu đồ. Vui lòng thử lại sau một phút." });

router.get("/market", invest.market);
router.get("/history", historyLimiter, invest.history);
router.get("/portfolio", requireLive, invest.portfolio);
router.get("/portfolio/history", requireLive, invest.portfolioHistory);
router.get("/orders", requireLive, invest.orders);
router.post("/orders", requireLive, invest.createOrder);
router.put("/watchlist/:kind/:symbol", requireLive, invest.watch);
router.delete("/watchlist/:kind/:symbol", requireLive, invest.unwatch);

module.exports = router;

const express = require("express");
const authGuard = require("../middleware/authGuard");
const { createRateLimiter } = require("../middleware/rateLimit");
const requireLive = require("../middleware/requireLive");
const { transfer } = require("../controllers/transfer.controller");
const recipients = require("../controllers/recipients.controller");

const router = express.Router();

router.use(authGuard);
router.post("/", transfer);

// A lookup names the holder of an account, so nobody may run through the numbers.
const lookupLimiter = createRateLimiter({ windowMs: 60_000, max: 30, message: "Bạn đã kiểm tra quá nhiều số tài khoản. Vui lòng thử lại sau một phút." });
router.get("/recipient", lookupLimiter, requireLive, recipients.lookup);
router.get("/recipients", requireLive, recipients.list);
router.post("/recipients", lookupLimiter, requireLive, recipients.save);
router.delete("/recipients/:id", requireLive, recipients.remove);

module.exports = router;
const express = require("express");
const authGuard = require("../middleware/authGuard");
const { loginLimiter, registerLimiter, verifyPasswordLimiter } = require("../middleware/authRateLimit");
const auth = require("../controllers/auth.controller");

const router = express.Router();

router.post("/register", registerLimiter, auth.register);
router.post("/login", loginLimiter, auth.login);
router.get("/me", authGuard, auth.me);
router.post("/verify-password", authGuard, verifyPasswordLimiter, auth.verifyPassword);

router.get("/google", auth.googleStart);
router.get("/google/callback", auth.googleCallback);

router.get("/zalo", auth.zaloStart);
router.get("/zalo/callback", auth.zaloCallback);

module.exports = router;
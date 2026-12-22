const express = require("express");
const cardAuth = require("../controllers/cardAuth.controller");

// Machine-to-machine routes (cron / ops). Each handler checks its own Bearer secret
// and fails closed (503) when the secret is not configured.
const router = express.Router();

router.post("/cards/recover", cardAuth.recoverCardAuthorizations);

module.exports = router;

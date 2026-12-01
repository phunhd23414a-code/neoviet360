const express = require("express");
const a = require("../controllers/analytics.controller");

// Public, read-only analytics endpoints (aggregated synthetic data, no PII).
// Intentionally not behind authGuard so recruiters, curl and health checks can inspect them.
const router = express.Router();

router.get("/dashboard", a.getFullDashboard);
router.get("/summary", a.getSummary);
router.get("/monthly-spending", a.getMonthlySpending);
router.get("/category-breakdown", a.getCategoryBreakdown);
router.get("/cashflow", a.getCashflow);
router.get("/cohort-retention", a.getCohortRetention);
router.get("/anomalies", a.getAnomalies);
router.get("/forecast", a.getForecast);
router.get("/user-segments", a.getUserSegments);

module.exports = router;

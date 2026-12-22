const express = require("express");
const authGuard = require("../middleware/authGuard");
const f = require("../controllers/features.controller");
const cardAuth = require("../controllers/cardAuth.controller");

const router = express.Router();

router.get("/budgets", authGuard, f.getBudgets);
router.post("/budgets", authGuard, f.createBudget);
router.put("/budgets/:id", authGuard, f.updateBudget);
router.delete("/budgets/:id", authGuard, f.deleteBudget);

router.get("/savings", authGuard, f.getSavingsGoals);
router.post("/savings", authGuard, f.createSavingsGoal);
router.put("/savings/:id", authGuard, f.updateSavingsGoal);

router.get("/loans", authGuard, f.getLoans);
router.post("/loans", authGuard, f.createLoan);

router.get("/cards", authGuard, f.getCards);
router.post("/cards", authGuard, f.createCard);
router.put("/cards/:id/freeze", authGuard, f.toggleCardFreeze);
router.post("/cards/:id/authorize", authGuard, cardAuth.authorizeCardPayment);

router.get("/bills", authGuard, f.getBills);
router.post("/bills", authGuard, f.createBill);
router.put("/bills/:id", authGuard, f.updateBill);
router.delete("/bills/:id", authGuard, f.deleteBill);

router.get("/split-bills", authGuard, f.getSplitBills);
router.post("/split-bills", authGuard, f.createSplitBill);

router.get("/rewards", authGuard, f.getRewards);

router.get("/notifications", authGuard, f.getNotifications);
router.put("/notifications/:id/read", authGuard, f.markNotificationRead);

router.get("/chat-history", authGuard, f.getChatHistory);
router.post("/chat-history", authGuard, f.addChatMessage);

module.exports = router;

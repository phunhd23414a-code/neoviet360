const express = require("express");
const authGuard = require("../middleware/authGuard");
const f = require("../controllers/features.controller");
const cardAuth = require("../controllers/cardAuth.controller");
const { createDeadlineAuthGuard } = require("../middleware/authGuard");
const { authLookupBudgetMs } = require("../cards/cardAuth.service");

// Card authorization has a hard request deadline (counted from req.startedAt): its auth
// lookup is bounded by the time left and fails fast with 503 instead of eating it.
const cardAuthGuard = createDeadlineAuthGuard({ budgetMs: (req, now) => authLookupBudgetMs(req.startedAt, now) });

const router = express.Router();

router.get("/budgets", authGuard, f.getBudgets);
router.post("/budgets", authGuard, f.createBudget);
router.put("/budgets/:id", authGuard, f.updateBudget);
router.delete("/budgets/:id", authGuard, f.deleteBudget);

router.get("/savings", authGuard, f.getSavingsGoals);
router.post("/savings", authGuard, f.createSavingsGoal);
router.put("/savings/:id", authGuard, f.updateSavingsGoal);
router.delete("/savings/:id", authGuard, f.deleteSavingsGoal);

router.get("/loans", authGuard, f.getLoans);
router.post("/loans", authGuard, f.createLoan);

router.get("/cards", authGuard, f.getCards);
router.post("/cards", authGuard, f.createCard);
router.put("/cards/:id/freeze", authGuard, f.toggleCardFreeze);
router.post("/cards/:id/authorize", cardAuthGuard, cardAuth.authorizeCardPayment);

router.get("/bills", authGuard, f.getBills);
router.post("/bills", authGuard, f.createBill);
router.put("/bills/:id", authGuard, f.updateBill);
router.delete("/bills/:id", authGuard, f.deleteBill);

router.get("/split-bills", authGuard, f.getSplitBills);
router.post("/split-bills", authGuard, f.createSplitBill);
router.patch("/split-bills/:id", authGuard, f.updateSplitBill);

router.get("/rewards", authGuard, f.getRewards);

router.get("/notifications", authGuard, f.getNotifications);
router.post("/notifications/read-all", authGuard, f.markAllNotificationsRead);
router.put("/notifications/:id/read", authGuard, f.markNotificationRead);

router.get("/chat-history", authGuard, f.getChatHistory);
router.post("/chat-history", authGuard, f.addChatMessage);

module.exports = router;

// Equal monthly instalments (annuity). interestRate is percent per year.
const factor = ({ interestRate, termMonths }) => {
  const r = Number(interestRate) / 1200;
  return r > 0 ? r / (1 - (1 + r) ** -termMonths) : 1 / termMonths;
};

/** Whole đồng per month, rounded up so that the last payment is never short. */
const monthlyLoanPayment = (loan) => Math.ceil(Number(loan.amount) * factor(loan));

/** Principal left after `paid` instalments. */
function remainingLoan(loan, paid) {
  const r = Number(loan.interestRate) / 1200;
  let left = Number(loan.amount);
  for (let i = 0; i < paid; i += 1) left = left * (1 + r) - monthlyLoanPayment(loan);
  return Math.max(0, Math.round(left));
}

module.exports = { monthlyLoanPayment, remainingLoan };

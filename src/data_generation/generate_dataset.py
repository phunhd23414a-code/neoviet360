"""Generate a reproducible, CV-grade synthetic NeoViet360 multi-currency personal finance dataset.

Outputs CSV files and metadata into data/generated/ (gitignored):
  - users.csv
  - accounts.csv
  - budgets.csv
  - transactions.csv
  - dataset_metadata.json

Simulates 200 users across 18 months (2025-06-01 to 2026-11-30, ~60,000+ transactions) with:
  - 4 distinct behavioral archetypes (Disciplined Saver, Lifestyle Spender, Budget-Strained, Global Professional)
  - Fixed monthly salary paydays & recurring bills (Housing, Utilities, Subscriptions)
  - Weekend spending surge (~1.35x) & holiday/Tet seasonal peaks (Jan-Feb, Nov-Dec)
  - Multi-currency NeoBank transactions (VND, USD, EUR, SGD, JPY) across 3 partner banks
  - Category budgets calibrated per user/archetype
  - Ground-truth labeled synthetic anomalies (~1.5% of expense transactions)
"""

from __future__ import annotations

import argparse
import calendar
import csv
import json
import logging
import math
import random
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from src.config import (
    ALL_CATEGORIES,
    ARCHETYPES,
    BANKS,
    DATASET_VERSION,
    DEFAULT_END_DATE,
    DEFAULT_SEED,
    DEFAULT_START_DATE,
    DEFAULT_USERS,
    EXPENSE_CATEGORIES,
    FX_RATES_TO_VND,
    GENERATED_DIR,
    HOLIDAY_MONTHS,
    HOLIDAY_SURGE_CATEGORIES,
    RECURRING_CATEGORIES,
    WEEKEND_SURGE_CATEGORIES,
    ArchetypeSpec,
)

LOGGER = logging.getLogger(__name__)

# Expected monthly transaction frequency per variable expense category
CATEGORY_MONTHLY_TX_COUNTS: dict[str, tuple[int, int]] = {
    "FOOD_DINING": (5, 11),
    "GROCERIES": (3, 7),
    "TRANSPORT": (3, 7),
    "SHOPPING": (1, 4),
    "ENTERTAINMENT": (1, 3),
    "HEALTHCARE": (0, 2),
    "EDUCATION": (0, 2),
    "TRAVEL_FX": (0, 3),
    "INVESTMENT": (0, 2),
}

FOREIGN_CURRENCIES: tuple[str, ...] = ("USD", "EUR", "SGD", "JPY")
FOREIGN_CURRENCY_WEIGHTS: tuple[float, ...] = (0.48, 0.22, 0.18, 0.12)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--users", type=int, default=DEFAULT_USERS)
    parser.add_argument("--start-date", type=str, default=DEFAULT_START_DATE)
    parser.add_argument("--end-date", type=str, default=DEFAULT_END_DATE)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--output-dir", type=Path, default=GENERATED_DIR)
    return parser.parse_args()


def _month_sequence(start: date, end: date) -> list[tuple[int, int]]:
    months: list[tuple[int, int]] = []
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        months.append((year, month))
        if month == 12:
            year += 1
            month = 1
        else:
            month += 1
    return months


def _clamp_day(year: int, month: int, day: int) -> int:
    last_day = calendar.monthrange(year, month)[1]
    return max(1, min(day, last_day))


def _round_currency_amount(amount_vnd: float, currency: str) -> tuple[float, float]:
    fx_rate = FX_RATES_TO_VND[currency]
    if currency == "VND":
        rounded_vnd = float(max(10_000, int(round(amount_vnd / 1_000.0) * 1_000)))
        return rounded_vnd, rounded_vnd
    if currency == "JPY":
        raw_fx = max(100.0, round(amount_vnd / fx_rate))
        return float(raw_fx), round(raw_fx * fx_rate, 2)
    raw_fx = max(1.0, round(amount_vnd / fx_rate, 2))
    return raw_fx, round(raw_fx * fx_rate, 2)


def _select_archetype(rng: random.Random) -> ArchetypeSpec:
    weights = [spec.weight for spec in ARCHETYPES]
    return rng.choices(ARCHETYPES, weights=weights, k=1)[0]


def _pick_day_with_weekend_bias(
    rng: random.Random,
    year: int,
    month: int,
    weekend_multiplier: float,
    apply_weekend_bias: bool,
) -> int:
    days_in_month = calendar.monthrange(year, month)[1]
    days = list(range(1, days_in_month + 1))
    if not apply_weekend_bias:
        return rng.choice(days)
    weights = [
        weekend_multiplier if date(year, month, d).weekday() >= 5 else 1.0
        for d in days
    ]
    return rng.choices(days, weights=weights, k=1)[0]


def _make_timestamp(
    rng: random.Random,
    year: int,
    month: int,
    day: int,
    late_night: bool = False,
) -> datetime:
    if late_night:
        hour = rng.randint(1, 4)
    else:
        # Realistic daytime/evening spending hours (07:00 to 22:59)
        hour = rng.choices(
            population=list(range(7, 23)),
            weights=[2, 4, 6, 7, 8, 12, 11, 7, 6, 6, 7, 10, 12, 11, 8, 5],
            k=1,
        )[0]
    minute = rng.randint(0, 59)
    second = rng.randint(0, 59)
    return datetime(year, month, day, hour, minute, second, tzinfo=timezone.utc)


def build_dataset(
    user_count: int = DEFAULT_USERS,
    start_date_str: str = DEFAULT_START_DATE,
    end_date_str: str = DEFAULT_END_DATE,
    seed: int = DEFAULT_SEED,
) -> dict[str, Any]:
    """Generate deterministic multi-table synthetic financial data."""
    if user_count < 1:
        raise ValueError("user_count must be positive")

    start_d = date.fromisoformat(start_date_str)
    end_d = date.fromisoformat(end_date_str)
    if end_d < start_d:
        raise ValueError("end_date must be on or after start_date")

    rng = random.Random(seed)
    months = _month_sequence(start_d, end_d)
    if not months:
        raise ValueError("Date range must span at least one month")

    users: list[dict[str, Any]] = []
    accounts: list[dict[str, Any]] = []
    budgets: list[dict[str, Any]] = []
    transactions: list[dict[str, Any]] = []

    # Cohort onboarding spread across the first 6 months (heavier on Month 0 so forecasting has deep history)
    max_cohort_idx = min(5, len(months) - 1)
    cohort_weights = [0.55, 0.13, 0.10, 0.08, 0.08, 0.06][: max_cohort_idx + 1]

    for user_idx in range(1, user_count + 1):
        user_id = f"nv360-user-{user_idx:05d}"
        archetype = _select_archetype(rng)

        cohort_month_idx = rng.choices(range(max_cohort_idx + 1), weights=cohort_weights, k=1)[0]
        c_year, c_month = months[cohort_month_idx]
        signup_day = rng.randint(1, 5)
        created_date = date(c_year, c_month, signup_day)

        # Realistic slight churn/inactivity (~16% of users stop transacting after 2-12 months)
        will_churn = rng.random() < 0.16
        if will_churn and (len(months) - cohort_month_idx) > 4:
            churn_after_months = rng.randint(2, max(3, len(months) - cohort_month_idx - 2))
            active_end_idx = min(len(months) - 1, cohort_month_idx + churn_after_months)
        else:
            active_end_idx = len(months) - 1

        base_income = rng.randrange(
            archetype.income_range_vnd[0],
            archetype.income_range_vnd[1] + 1,
            500_000,
        )
        expense_ratio = rng.uniform(*archetype.expense_to_income_range)
        salary_payday = rng.choice([1, 2, 3, 5, 25, 26, 27, 28])
        rent_day = rng.randint(1, 5)
        utility_day = rng.randint(10, 15)
        sub_count = rng.randint(1, 3)
        sub_days = sorted(rng.sample(range(5, 24), k=sub_count))

        users.append(
            {
                "id": user_id,
                "email": f"user{user_idx:05d}@neoviet360.synthetic",
                "income_monthly": float(base_income),
                "archetype_true": archetype.code,
                "country": "VN",
                "primary_currency": "VND",
                "created_at": created_date.isoformat(),
            }
        )

        # Accounts per user (2-3 accounts across NeoViet 360's 3-bank global network)
        checking_acc_id = f"acc-{user_idx:05d}-chk"
        savings_acc_id = f"acc-{user_idx:05d}-sav"
        accounts.append(
            {
                "id": checking_acc_id,
                "user_id": user_id,
                "bank_code": "NEOVIET_VN",
                "bank_name": BANKS["NEOVIET_VN"]["name"],
                "account_type": "CHECKING",
                "currency": "VND",
                "created_at": created_date.isoformat(),
            }
        )
        accounts.append(
            {
                "id": savings_acc_id,
                "user_id": user_id,
                "bank_code": "NEOVIET_VN",
                "bank_name": BANKS["NEOVIET_VN"]["name"],
                "account_type": "SAVINGS",
                "currency": "VND",
                "created_at": created_date.isoformat(),
            }
        )

        fx_accounts: dict[str, str] = {}
        has_fx_account = archetype.code == "GLOBAL_PROFESSIONAL" or rng.random() < 0.35
        if has_fx_account:
            usd_acc_id = f"acc-{user_idx:05d}-usd"
            accounts.append(
                {
                    "id": usd_acc_id,
                    "user_id": user_id,
                    "bank_code": "GLOBALBANK_US_EU",
                    "bank_name": BANKS["GLOBALBANK_US_EU"]["name"],
                    "account_type": "MULTI_CURRENCY",
                    "currency": "USD",
                    "created_at": created_date.isoformat(),
                }
            )
            fx_accounts["USD"] = usd_acc_id
            fx_accounts["EUR"] = usd_acc_id

            if archetype.code == "GLOBAL_PROFESSIONAL" or rng.random() < 0.45:
                apac_acc_id = f"acc-{user_idx:05d}-sgd"
                accounts.append(
                    {
                        "id": apac_acc_id,
                        "user_id": user_id,
                        "bank_code": "ASIALINK_SG_JP",
                        "bank_name": BANKS["ASIALINK_SG_JP"]["name"],
                        "account_type": "MULTI_CURRENCY",
                        "currency": "SGD",
                        "created_at": created_date.isoformat(),
                    }
                )
                fx_accounts["SGD"] = apac_acc_id
                fx_accounts["JPY"] = apac_acc_id

        # Per-user category target monthly spend & budgets
        target_monthly_expense = base_income * expense_ratio
        user_cat_shares: dict[str, float] = {}
        raw_shares = {
            cat: max(0.002, w * rng.uniform(0.85, 1.15))
            for cat, w in archetype.category_weights.items()
        }
        share_sum = sum(raw_shares.values())
        for cat, val in raw_shares.items():
            user_cat_shares[cat] = val / share_sum

        user_cat_expected: dict[str, float] = {}
        for cat in EXPENSE_CATEGORIES:
            expected_cat_spend = target_monthly_expense * user_cat_shares[cat]
            user_cat_expected[cat] = expected_cat_spend
            budget_vnd = max(
                100_000.0,
                round((expected_cat_spend * archetype.budget_tightness * rng.uniform(0.92, 1.08)) / 50_000.0)
                * 50_000.0,
            )
            budgets.append(
                {
                    "id": f"bdg-{user_idx:05d}-{cat.lower()}",
                    "user_id": user_id,
                    "category": cat,
                    "monthly_limit_vnd": float(budget_vnd),
                    "currency": "VND",
                }
            )

        # Smooth AR(1) spending factor so time-series forecasting models learn real autocorrelation + seasonality
        ar_state = rng.uniform(-0.04, 0.04)
        income_growth_monthly = rng.uniform(0.001, 0.005)
        has_freelance = rng.random() < (0.45 if archetype.code == "GLOBAL_PROFESSIONAL" else 0.25)

        for m_idx in range(cohort_month_idx, active_end_idx + 1):
            year, month = months[m_idx]
            months_since_start = m_idx - cohort_month_idx
            is_holiday = month in HOLIDAY_MONTHS

            # Update AR(1) factor
            ar_state = 0.65 * ar_state + rng.gauss(0.0, 0.035)
            ar_state = max(-0.18, min(0.18, ar_state))

            # Mild seasonal wave + holiday bump + gradual drift
            seasonal_wave = 1.0 + 0.04 * math.sin(2.0 * math.pi * month / 12.0)
            holiday_boost = archetype.holiday_multiplier if is_holiday else 1.0
            monthly_scale = (1.0 + ar_state) * seasonal_wave * (1.0 + income_growth_monthly * months_since_start)

            # 1. Fixed monthly salary income
            sal_day = _clamp_day(year, month, salary_payday)
            sal_amount_vnd = base_income * (1.0 + income_growth_monthly * months_since_start) * rng.uniform(0.98, 1.03)
            if month == 1:  # Tet bonus
                sal_amount_vnd *= rng.uniform(1.15, 1.45)
            sal_amt, sal_vnd = _round_currency_amount(sal_amount_vnd, "VND")
            transactions.append(
                {
                    "id": str(uuid.UUID(int=rng.getrandbits(128))),
                    "user_id": user_id,
                    "account_id": checking_acc_id,
                    "amount": sal_amt,
                    "amount_vnd": sal_vnd,
                    "currency": "VND",
                    "category": "SALARY",
                    "type": "INCOME",
                    "status": "COMPLETED",
                    "is_recurring": True,
                    "is_anomaly_true": False,
                    "anomaly_reason": "",
                    "created_at": datetime(year, month, sal_day, 9, rng.randint(0, 30), rng.randint(0, 59), tzinfo=timezone.utc).isoformat(),
                }
            )

            # Optional freelance income (can be in USD for Global Professionals)
            if has_freelance and rng.random() < 0.32:
                fl_day = _clamp_day(year, month, rng.randint(8, 24))
                fl_vnd_raw = base_income * rng.uniform(0.08, 0.25)
                fl_curr = "USD" if (archetype.code == "GLOBAL_PROFESSIONAL" and "USD" in fx_accounts and rng.random() < 0.65) else "VND"
                fl_acc = fx_accounts.get(fl_curr, checking_acc_id)
                fl_amt, fl_vnd = _round_currency_amount(fl_vnd_raw, fl_curr)
                transactions.append(
                    {
                        "id": str(uuid.UUID(int=rng.getrandbits(128))),
                        "user_id": user_id,
                        "account_id": fl_acc,
                        "amount": fl_amt,
                        "amount_vnd": fl_vnd,
                        "currency": fl_curr,
                        "category": "FREELANCE",
                        "type": "INCOME",
                        "status": "COMPLETED",
                        "is_recurring": False,
                        "is_anomaly_true": False,
                        "anomaly_reason": "",
                        "created_at": _make_timestamp(rng, year, month, fl_day).isoformat(),
                    }
                )

            # 2. Recurring expenses: HOUSING_RENT, UTILITIES, SUBSCRIPTION
            rent_vnd_raw = user_cat_expected["HOUSING_RENT"] * (1.0 + 0.002 * months_since_start)
            rent_amt, rent_vnd = _round_currency_amount(rent_vnd_raw, "VND")
            transactions.append(
                {
                    "id": str(uuid.UUID(int=rng.getrandbits(128))),
                    "user_id": user_id,
                    "account_id": checking_acc_id,
                    "amount": rent_amt,
                    "amount_vnd": rent_vnd,
                    "currency": "VND",
                    "category": "HOUSING_RENT",
                    "type": "EXPENSE",
                    "status": "COMPLETED",
                    "is_recurring": True,
                    "is_anomaly_true": False,
                    "anomaly_reason": "",
                    "created_at": datetime(year, month, _clamp_day(year, month, rent_day), 8, rng.randint(0, 45), rng.randint(0, 59), tzinfo=timezone.utc).isoformat(),
                }
            )

            util_vnd_raw = user_cat_expected["UTILITIES"] * rng.uniform(0.88, 1.16)
            util_amt, util_vnd = _round_currency_amount(util_vnd_raw, "VND")
            transactions.append(
                {
                    "id": str(uuid.UUID(int=rng.getrandbits(128))),
                    "user_id": user_id,
                    "account_id": checking_acc_id,
                    "amount": util_amt,
                    "amount_vnd": util_vnd,
                    "currency": "VND",
                    "category": "UTILITIES",
                    "type": "EXPENSE",
                    "status": "COMPLETED",
                    "is_recurring": True,
                    "is_anomaly_true": False,
                    "anomaly_reason": "",
                    "created_at": datetime(year, month, _clamp_day(year, month, utility_day), 10, rng.randint(0, 50), rng.randint(0, 59), tzinfo=timezone.utc).isoformat(),
                }
            )

            per_sub_vnd = user_cat_expected["SUBSCRIPTION"] / max(1, sub_count)
            for s_day in sub_days:
                sub_curr = "USD" if ("USD" in fx_accounts and rng.random() < (0.55 if archetype.code == "GLOBAL_PROFESSIONAL" else 0.15)) else "VND"
                sub_acc = fx_accounts.get(sub_curr, checking_acc_id)
                sub_amt, sub_vnd = _round_currency_amount(per_sub_vnd * rng.uniform(0.96, 1.04), sub_curr)
                transactions.append(
                    {
                        "id": str(uuid.UUID(int=rng.getrandbits(128))),
                        "user_id": user_id,
                        "account_id": sub_acc,
                        "amount": sub_amt,
                        "amount_vnd": sub_vnd,
                        "currency": sub_curr,
                        "category": "SUBSCRIPTION",
                        "type": "EXPENSE",
                        "status": "COMPLETED",
                        "is_recurring": True,
                        "is_anomaly_true": False,
                        "anomaly_reason": "",
                        "created_at": datetime(year, month, _clamp_day(year, month, s_day), 7, rng.randint(0, 59), rng.randint(0, 59), tzinfo=timezone.utc).isoformat(),
                    }
                )

            # 3. Variable expense categories
            for cat in EXPENSE_CATEGORIES:
                if cat in RECURRING_CATEGORIES:
                    continue

                min_n, max_n = CATEGORY_MONTHLY_TX_COUNTS[cat]
                # Scale count subtly by category weight
                if user_cat_shares[cat] < 0.025 and min_n == 0:
                    tx_count = 1 if rng.random() < 0.45 else 0
                else:
                    tx_count = rng.randint(min_n, max_n)
                    if is_holiday and cat in HOLIDAY_SURGE_CATEGORIES:
                        tx_count += rng.randint(0, 2)
                if tx_count == 0:
                    continue

                cat_month_budget = user_cat_expected[cat] * monthly_scale
                if is_holiday and cat in HOLIDAY_SURGE_CATEGORIES:
                    cat_month_budget *= holiday_boost

                # Split monthly category budget across tx_count with realistic log-normal variation
                raw_weights = [rng.lognormvariate(0.0, 0.35) for _ in range(tx_count)]
                w_total = sum(raw_weights)

                for w_i in raw_weights:
                    tx_vnd_raw = cat_month_budget * (w_i / w_total)
                    apply_wknd = cat in WEEKEND_SURGE_CATEGORIES
                    tx_day = _pick_day_with_weekend_bias(
                        rng, year, month, archetype.weekend_multiplier, apply_wknd
                    )
                    if apply_wknd and date(year, month, tx_day).weekday() >= 5:
                        tx_vnd_raw *= rng.uniform(1.12, 1.32)

                    # Choose currency & account
                    is_fx_tx = False
                    if cat == "TRAVEL_FX" and fx_accounts:
                        is_fx_tx = rng.random() < (0.85 if archetype.code == "GLOBAL_PROFESSIONAL" else 0.40)
                    elif fx_accounts and cat in {"SHOPPING", "FOOD_DINING", "EDUCATION", "ENTERTAINMENT"}:
                        is_fx_tx = rng.random() < archetype.fx_tx_prob

                    if is_fx_tx:
                        avail_fx = [c for c in FOREIGN_CURRENCIES if c in fx_accounts]
                        avail_w = [FOREIGN_CURRENCY_WEIGHTS[FOREIGN_CURRENCIES.index(c)] for c in avail_fx]
                        currency = rng.choices(avail_fx, weights=avail_w, k=1)[0]
                        account_id = fx_accounts[currency]
                    else:
                        currency = "VND"
                        account_id = savings_acc_id if cat == "INVESTMENT" else checking_acc_id

                    # Inject labeled synthetic anomalies (~1.5% of variable expense transactions)
                    is_anomaly = False
                    anomaly_reason = ""
                    late_night = False
                    if rng.random() < 0.0155:
                        is_anomaly = True
                        roll = rng.random()
                        if roll < 0.50:
                            anomaly_reason = "EXTREME_AMOUNT_SPIKE"
                            tx_vnd_raw *= rng.uniform(7.5, 16.0)
                        elif roll < 0.80:
                            anomaly_reason = "LATE_NIGHT_HIGH_VALUE"
                            late_night = True
                            tx_vnd_raw *= rng.uniform(5.0, 10.5)
                        else:
                            anomaly_reason = "UNUSUAL_FX_CHARGE"
                            currency = rng.choices(FOREIGN_CURRENCIES, weights=FOREIGN_CURRENCY_WEIGHTS, k=1)[0]
                            account_id = fx_accounts.get(currency, checking_acc_id)
                            tx_vnd_raw = max(tx_vnd_raw * rng.uniform(6.5, 13.0), 12_000_000.0)
                            if rng.random() < 0.45:
                                late_night = True

                    tx_amt, tx_vnd = _round_currency_amount(tx_vnd_raw, currency)
                    tx_ts = _make_timestamp(rng, year, month, tx_day, late_night=late_night)
                    transactions.append(
                        {
                            "id": str(uuid.UUID(int=rng.getrandbits(128))),
                            "user_id": user_id,
                            "account_id": account_id,
                            "amount": tx_amt,
                            "amount_vnd": tx_vnd,
                            "currency": currency,
                            "category": cat,
                            "type": "EXPENSE",
                            "status": "COMPLETED",
                            "is_recurring": False,
                            "is_anomaly_true": is_anomaly,
                            "anomaly_reason": anomaly_reason,
                            "created_at": tx_ts.isoformat(),
                        }
                    )

    # Sort transactions chronologically for clean downstream processing
    transactions.sort(key=lambda row: (row["created_at"], row["id"]))

    expense_txs = [t for t in transactions if t["type"] == "EXPENSE"]
    anomaly_txs = [t for t in expense_txs if t["is_anomaly_true"]]
    fx_txs = [t for t in transactions if t["currency"] != "VND"]

    metadata: dict[str, Any] = {
        "dataset_version": DATASET_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "seed": seed,
        "date_range": {"start": start_date_str, "end": end_date_str, "months": len(months)},
        "counts": {
            "users": len(users),
            "accounts": len(accounts),
            "budgets": len(budgets),
            "transactions": len(transactions),
            "expense_transactions": len(expense_txs),
            "income_transactions": len(transactions) - len(expense_txs),
            "true_anomalies": len(anomaly_txs),
            "anomaly_rate_expense_pct": round(100.0 * len(anomaly_txs) / max(1, len(expense_txs)), 3),
            "fx_transactions": len(fx_txs),
            "fx_tx_share_pct": round(100.0 * len(fx_txs) / max(1, len(transactions)), 2),
        },
        "categories": list(ALL_CATEGORIES),
        "currencies": list(FX_RATES_TO_VND.keys()),
        "fx_rates_to_vnd": FX_RATES_TO_VND,
        "synthetic_disclaimer": "100% synthetic portfolio dataset with no real PII.",
    }

    return {
        "users": users,
        "accounts": accounts,
        "budgets": budgets,
        "transactions": transactions,
        "metadata": metadata,
    }


def write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as output:
        writer = csv.DictWriter(output, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def generate_and_save(
    user_count: int = DEFAULT_USERS,
    start_date_str: str = DEFAULT_START_DATE,
    end_date_str: str = DEFAULT_END_DATE,
    seed: int = DEFAULT_SEED,
    output_dir: Path = GENERATED_DIR,
) -> dict[str, Any]:
    dataset = build_dataset(
        user_count=user_count,
        start_date_str=start_date_str,
        end_date_str=end_date_str,
        seed=seed,
    )
    output_dir.mkdir(parents=True, exist_ok=True)

    write_csv(
        output_dir / "users.csv",
        ["id", "email", "income_monthly", "archetype_true", "country", "primary_currency", "created_at"],
        dataset["users"],
    )
    write_csv(
        output_dir / "accounts.csv",
        ["id", "user_id", "bank_code", "bank_name", "account_type", "currency", "created_at"],
        dataset["accounts"],
    )
    write_csv(
        output_dir / "budgets.csv",
        ["id", "user_id", "category", "monthly_limit_vnd", "currency"],
        dataset["budgets"],
    )
    write_csv(
        output_dir / "transactions.csv",
        [
            "id",
            "user_id",
            "account_id",
            "amount",
            "amount_vnd",
            "currency",
            "category",
            "type",
            "status",
            "is_recurring",
            "is_anomaly_true",
            "anomaly_reason",
            "created_at",
        ],
        dataset["transactions"],
    )
    with (output_dir / "dataset_metadata.json").open("w", encoding="utf-8") as f:
        json.dump(dataset["metadata"], f, indent=2, ensure_ascii=False)

    LOGGER.info(
        "Generated %d users, %d accounts, %d budgets, %d transactions (%d labeled anomalies, %.2f%%) -> %s",
        dataset["metadata"]["counts"]["users"],
        dataset["metadata"]["counts"]["accounts"],
        dataset["metadata"]["counts"]["budgets"],
        dataset["metadata"]["counts"]["transactions"],
        dataset["metadata"]["counts"]["true_anomalies"],
        dataset["metadata"]["counts"]["anomaly_rate_expense_pct"],
        output_dir.resolve(),
    )
    return dataset["metadata"]


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    args = parse_args()
    metadata = generate_and_save(
        user_count=args.users,
        start_date_str=args.start_date,
        end_date_str=args.end_date,
        seed=args.seed,
        output_dir=args.output_dir,
    )
    print(json.dumps(metadata["counts"], indent=2))


if __name__ == "__main__":
    main()

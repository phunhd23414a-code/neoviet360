"""Central configuration for NeoViet360 data generation, ETL, and ML pipelines."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PROJECT_ROOT / "data"
GENERATED_DIR = DATA_DIR / "generated"
SNAPSHOT_PATH = DATA_DIR / "analytics_snapshot.json"
MODELS_DIR = PROJECT_ROOT / "models"
MODEL_REGISTRY_PATH = MODELS_DIR / "model_registry.json"

DATASET_VERSION = "v2.0-synthetic-star-schema"
DEFAULT_SEED = 42
DEFAULT_USERS = 200
DEFAULT_START_DATE = "2025-06-01"
DEFAULT_END_DATE = "2026-11-30"
DEFAULT_MONTHS = 18

# Reference FX rates to VND (NeoViet 360 multi-currency theme)
FX_RATES_TO_VND: dict[str, float] = {
    "VND": 1.0,
    "USD": 25_400.0,
    "EUR": 27_500.0,
    "SGD": 18_900.0,
    "JPY": 168.0,
}

# 3-bank global ecosystem matching NeoViet 360
BANKS: dict[str, dict[str, str]] = {
    "NEOVIET_VN": {"name": "NeoViet Bank Vietnam", "region": "VN", "default_currency": "VND"},
    "GLOBALBANK_US_EU": {"name": "GlobalBank US/EU", "region": "US/EU", "default_currency": "USD"},
    "ASIALINK_SG_JP": {"name": "AsiaLink Bank SG/JP", "region": "APAC", "default_currency": "SGD"},
}

INCOME_CATEGORIES: tuple[str, ...] = ("SALARY", "FREELANCE")

EXPENSE_CATEGORIES: tuple[str, ...] = (
    "FOOD_DINING",
    "GROCERIES",
    "TRANSPORT",
    "HOUSING_RENT",
    "UTILITIES",
    "SHOPPING",
    "ENTERTAINMENT",
    "HEALTHCARE",
    "EDUCATION",
    "TRAVEL_FX",
    "INVESTMENT",
    "SUBSCRIPTION",
)

ALL_CATEGORIES: tuple[str, ...] = INCOME_CATEGORIES + EXPENSE_CATEGORIES

CATEGORY_METADATA: dict[str, dict[str, str | bool]] = {
    "SALARY": {"label_vi": "Lương cố định", "label_en": "Monthly Salary", "group": "INCOME", "is_income": True, "is_expense": False},
    "FREELANCE": {"label_vi": "Thu nhập tự do", "label_en": "Freelance & Bonus", "group": "INCOME", "is_income": True, "is_expense": False},
    "FOOD_DINING": {"label_vi": "Ăn uống & Nhà hàng", "label_en": "Food & Dining", "group": "LIFESTYLE", "is_income": False, "is_expense": True},
    "GROCERIES": {"label_vi": "Đi chợ & Siêu thị", "label_en": "Groceries", "group": "ESSENTIAL", "is_income": False, "is_expense": True},
    "TRANSPORT": {"label_vi": "Di chuyển & Xăng xe", "label_en": "Transport", "group": "ESSENTIAL", "is_income": False, "is_expense": True},
    "HOUSING_RENT": {"label_vi": "Nhà ở & Tiền thuê", "label_en": "Housing & Rent", "group": "ESSENTIAL", "is_income": False, "is_expense": True},
    "UTILITIES": {"label_vi": "Điện nước & Internet", "label_en": "Utilities", "group": "ESSENTIAL", "is_income": False, "is_expense": True},
    "SHOPPING": {"label_vi": "Mua sắm & Thời trang", "label_en": "Shopping", "group": "LIFESTYLE", "is_income": False, "is_expense": True},
    "ENTERTAINMENT": {"label_vi": "Giải trí & Sự kiện", "label_en": "Entertainment", "group": "LIFESTYLE", "is_income": False, "is_expense": True},
    "HEALTHCARE": {"label_vi": "Y tế & Sức khỏe", "label_en": "Healthcare", "group": "ESSENTIAL", "is_income": False, "is_expense": True},
    "EDUCATION": {"label_vi": "Giáo dục & Kỹ năng", "label_en": "Education", "group": "GROWTH", "is_income": False, "is_expense": True},
    "TRAVEL_FX": {"label_vi": "Du lịch & Ngoại tệ", "label_en": "Travel & Cross-Border FX", "group": "LIFESTYLE", "is_income": False, "is_expense": True},
    "INVESTMENT": {"label_vi": "Đầu tư & Tích lũy", "label_en": "Investment", "group": "GROWTH", "is_income": False, "is_expense": True},
    "SUBSCRIPTION": {"label_vi": "Đăng ký định kỳ", "label_en": "Subscriptions", "group": "RECURRING", "is_income": False, "is_expense": True},
}

WEEKEND_SURGE_CATEGORIES: frozenset[str] = frozenset({"FOOD_DINING", "ENTERTAINMENT", "SHOPPING"})
HOLIDAY_MONTHS: frozenset[int] = frozenset({1, 2, 11, 12})
HOLIDAY_SURGE_CATEGORIES: frozenset[str] = frozenset({"SHOPPING", "TRAVEL_FX", "FOOD_DINING", "ENTERTAINMENT"})
RECURRING_CATEGORIES: frozenset[str] = frozenset({"HOUSING_RENT", "UTILITIES", "SUBSCRIPTION"})


@dataclass(frozen=True)
class ArchetypeSpec:
    code: str
    weight: float
    income_range_vnd: tuple[int, int]
    expense_to_income_range: tuple[float, float]
    fx_tx_prob: float
    budget_tightness: float  # > 1.0 means budgets are comfortably above spend; < 1.0 means frequent overruns
    weekend_multiplier: float
    holiday_multiplier: float
    category_weights: dict[str, float]


ARCHETYPES: tuple[ArchetypeSpec, ...] = (
    ArchetypeSpec(
        code="DISCIPLINED_SAVER",
        weight=0.30,
        income_range_vnd=(26_000_000, 48_000_000),
        expense_to_income_range=(0.50, 0.64),
        fx_tx_prob=0.03,
        budget_tightness=1.22,
        weekend_multiplier=1.20,
        holiday_multiplier=1.15,
        category_weights={
            "HOUSING_RENT": 0.22,
            "GROCERIES": 0.16,
            "FOOD_DINING": 0.10,
            "INVESTMENT": 0.18,
            "UTILITIES": 0.06,
            "TRANSPORT": 0.06,
            "HEALTHCARE": 0.06,
            "EDUCATION": 0.06,
            "SHOPPING": 0.04,
            "ENTERTAINMENT": 0.02,
            "TRAVEL_FX": 0.02,
            "SUBSCRIPTION": 0.02,
        },
    ),
    ArchetypeSpec(
        code="LIFESTYLE_SPENDER",
        weight=0.25,
        income_range_vnd=(24_000_000, 44_000_000),
        expense_to_income_range=(0.78, 0.90),
        fx_tx_prob=0.07,
        budget_tightness=0.92,
        weekend_multiplier=1.52,
        holiday_multiplier=1.36,
        category_weights={
            "HOUSING_RENT": 0.18,
            "FOOD_DINING": 0.20,
            "SHOPPING": 0.19,
            "ENTERTAINMENT": 0.12,
            "TRAVEL_FX": 0.08,
            "GROCERIES": 0.07,
            "TRANSPORT": 0.05,
            "UTILITIES": 0.03,
            "SUBSCRIPTION": 0.03,
            "HEALTHCARE": 0.02,
            "EDUCATION": 0.02,
            "INVESTMENT": 0.01,
        },
    ),
    ArchetypeSpec(
        code="BUDGET_STRAINED",
        weight=0.25,
        income_range_vnd=(10_500_000, 19_500_000),
        expense_to_income_range=(0.93, 1.07),
        fx_tx_prob=0.015,
        budget_tightness=0.78,
        weekend_multiplier=1.32,
        holiday_multiplier=1.24,
        category_weights={
            "HOUSING_RENT": 0.29,
            "GROCERIES": 0.20,
            "FOOD_DINING": 0.14,
            "UTILITIES": 0.09,
            "TRANSPORT": 0.08,
            "SHOPPING": 0.08,
            "HEALTHCARE": 0.04,
            "ENTERTAINMENT": 0.03,
            "SUBSCRIPTION": 0.02,
            "EDUCATION": 0.02,
            "TRAVEL_FX": 0.005,
            "INVESTMENT": 0.005,
        },
    ),
    ArchetypeSpec(
        code="GLOBAL_PROFESSIONAL",
        weight=0.20,
        income_range_vnd=(52_000_000, 96_000_000),
        expense_to_income_range=(0.62, 0.76),
        fx_tx_prob=0.34,
        budget_tightness=1.10,
        weekend_multiplier=1.35,
        holiday_multiplier=1.30,
        category_weights={
            "HOUSING_RENT": 0.18,
            "TRAVEL_FX": 0.19,
            "FOOD_DINING": 0.14,
            "INVESTMENT": 0.14,
            "SHOPPING": 0.11,
            "EDUCATION": 0.06,
            "GROCERIES": 0.05,
            "ENTERTAINMENT": 0.04,
            "HEALTHCARE": 0.03,
            "TRANSPORT": 0.02,
            "UTILITIES": 0.02,
            "SUBSCRIPTION": 0.02,
        },
    ),
)

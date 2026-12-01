"""Compact benchmark statistics computed from real public datasets in ``data/external/``.

Datasets are downloaded by ``python -m src.pipeline.fetch_public_datasets``.
Every function degrades gracefully: missing or malformed files never raise,
they simply mark that section as unavailable.

Example:
  python -m src.pipeline.external_benchmarks
"""

from __future__ import annotations

import json
import logging
import math
from pathlib import Path
from typing import Any

import pandas as pd

LOGGER = logging.getLogger(__name__)

DEFAULT_EXTERNAL_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "external"

FX_FILE = "ecb_fx_rates_daily.csv"
UCI_FILE = "uci_bank_marketing_full.csv"
MANIFEST_FILE = "manifest.json"

FX_SUMMARY_CURRENCIES = ("EUR", "GBP", "JPY", "SGD", "AUD")
FX_MONTHLY_CURRENCIES = ("EUR", "GBP", "JPY", "SGD")
TRADING_DAYS_PER_YEAR = 252


def _round(value: Any, digits: int = 4) -> float | None:
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) or math.isinf(f) else round(f, digits)


def _load_manifest(external_dir: Path) -> list[dict[str, Any]]:
    path = external_dir / MANIFEST_FILE
    if not path.exists():
        return []
    try:
        manifest = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        LOGGER.warning("Could not read %s: %s", path, exc)
        return []
    return [
        {
            "name": ds.get("name"),
            "file": ds.get("file"),
            "rows": ds.get("rows"),
            "license": ds.get("license"),
            "size_kb": ds.get("size_kb"),
        }
        for ds in manifest.get("datasets", [])
        if isinstance(ds, dict)
    ]


def _compute_ecb_fx(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    df = pd.read_csv(path, parse_dates=["date"]).sort_values("date").reset_index(drop=True)
    if df.empty:
        return None

    currencies: list[dict[str, Any]] = []
    for ccy in FX_SUMMARY_CURRENCIES:
        if ccy not in df.columns:
            continue
        series = pd.to_numeric(df[ccy], errors="coerce").dropna()
        if series.empty:
            continue
        log_returns = (series / series.shift(1)).apply(math.log).dropna()
        vol = log_returns.std(ddof=1) * math.sqrt(TRADING_DAYS_PER_YEAR) * 100 if len(log_returns) > 1 else None
        currencies.append(
            {
                "currency": ccy,
                "latest_rate": _round(series.iloc[-1]),
                "min_rate": _round(series.min()),
                "max_rate": _round(series.max()),
                "pct_change_period": _round((series.iloc[-1] / series.iloc[0] - 1) * 100, 2),
                "annualized_volatility_pct": _round(vol, 2),
            }
        )

    monthly_cols = [c for c in FX_MONTHLY_CURRENCIES if c in df.columns]
    monthly = (
        df.assign(month=df["date"].dt.strftime("%Y-%m"))
        .groupby("month")[monthly_cols]
        .mean()
        .sort_index()
        .tail(12)
    )
    monthly_rates = [
        {"month": month, **{c: _round(row[c]) for c in monthly_cols}}
        for month, row in monthly.iterrows()
    ]

    base = str(df["base_currency"].iloc[0]) if "base_currency" in df.columns else "USD"
    return {
        "base_currency": base,
        "date_range": {
            "start": df["date"].iloc[0].strftime("%Y-%m-%d"),
            "end": df["date"].iloc[-1].strftime("%Y-%m-%d"),
        },
        "trading_days": int(len(df)),
        "currencies": currencies,
        "monthly_rates": monthly_rates,
    }


def _conversion_pct(flags: pd.Series) -> float | None:
    return _round(flags.mean() * 100, 2) if len(flags) else None


def _compute_uci_bank_marketing(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    df = pd.read_csv(
        path,
        sep=";",
        usecols=["age", "job", "marital", "education", "housing", "loan", "contact", "campaign", "y"],
    )
    if df.empty:
        return None

    subscribed = df["y"].astype(str).str.strip().str.lower().eq("yes")
    df = df.assign(_conv=subscribed)

    by_channel = [
        {
            "channel": str(channel),
            "count": int(len(grp)),
            "conversion_rate_pct": _conversion_pct(grp["_conv"]),
        }
        for channel, grp in df.groupby("contact")
    ]
    by_channel.sort(key=lambda r: r["count"], reverse=True)

    jobs = df[df["job"].astype(str).str.lower() != "unknown"].groupby("job")["_conv"].agg(["count", "mean"])
    jobs = jobs.sort_values("mean", ascending=False).head(6)
    top_jobs = [
        {
            "job": str(job),
            "count": int(row["count"]),
            "conversion_rate_pct": _round(row["mean"] * 100, 2),
        }
        for job, row in jobs.iterrows()
    ]

    housing_yes = df["housing"].astype(str).str.lower().eq("yes")
    loan_yes = df["loan"].astype(str).str.lower().eq("yes")

    return {
        "total_customers": int(len(df)),
        "subscribed_count": int(subscribed.sum()),
        "conversion_rate_pct": _conversion_pct(subscribed),
        "by_contact_channel": by_channel,
        "top_converting_jobs": top_jobs,
        "loan_profile": {
            "with_housing_loan_pct": _round(housing_yes.mean() * 100, 2),
            "with_personal_loan_pct": _round(loan_yes.mean() * 100, 2),
            "housing_conversion_pct": _conversion_pct(df.loc[housing_yes, "_conv"]),
            "personal_loan_conversion_pct": _conversion_pct(df.loc[loan_yes, "_conv"]),
        },
    }


def compute_external_benchmarks(external_dir: Path | str | None = None) -> dict[str, Any]:
    """Return a compact, JSON-serializable summary of the public benchmark datasets.

    Returns ``{"available": False, "datasets": []}`` when nothing usable is present.
    """
    external_dir = Path(external_dir) if external_dir is not None else DEFAULT_EXTERNAL_DIR
    unavailable: dict[str, Any] = {"available": False, "datasets": []}
    if not external_dir.is_dir():
        return unavailable

    result: dict[str, Any] = {"available": False, "datasets": _load_manifest(external_dir)}

    for key, fn, filename in (
        ("ecb_fx", _compute_ecb_fx, FX_FILE),
        ("uci_bank_marketing", _compute_uci_bank_marketing, UCI_FILE),
    ):
        try:
            section = fn(external_dir / filename)
        except Exception as exc:  # noqa: BLE001 - benchmarks must never break the pipeline
            LOGGER.warning("Skipping %s benchmark (%s): %s", key, filename, exc)
            section = None
        if section is not None:
            result[key] = section

    result["available"] = "ecb_fx" in result or "uci_bank_marketing" in result
    if not result["available"]:
        return {"available": False, "datasets": result["datasets"]} if result["datasets"] else unavailable
    return result


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    payload = compute_external_benchmarks()
    text = json.dumps(payload, indent=2)
    print(text)
    print(f"\n# size: {len(text.encode('utf-8')) / 1024:.1f} KB")

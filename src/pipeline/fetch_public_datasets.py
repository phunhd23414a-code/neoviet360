"""Fetch free, no-auth public financial & banking datasets into data/external/.

Datasets:
1. ECB Historical Daily FX Rates (Frankfurter Open API, Public Domain / ECB Reference Rates)
   - Multi-currency daily rates (EUR, GBP, JPY, SGD, AUD, CHF, CAD vs USD)
   - Directly powers NeoViet 360's 3-bank global multi-currency FX analytics.
2. UCI Retail Bank Marketing Dataset (41,188 real retail banking records, CC BY 4.0)
   - Real customer demographics, loan/housing/default flags, campaign contacts, and term-deposit conversion outcomes.
   - Ideal for BA/DA customer conversion & banking cross-sell portfolio analysis.
3. Open Personal Purchases Log (Apress Personal Finance with Python, MIT/Public GitHub)
   - Clean real-format personal expense log for benchmarking transaction categorization.
"""

from __future__ import annotations

import csv
import json
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXTERNAL_DIR = ROOT / "data" / "external"


def download_bytes(url: str, timeout: int = 30) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "NeoViet360-DataPipeline/2.0"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_ecb_fx_rates() -> dict:
    url = "https://api.frankfurter.dev/v1/2024-01-01..2026-11-30?base=USD&symbols=EUR,GBP,JPY,SGD,AUD,CHF,CAD"
    raw = download_bytes(url)
    payload = json.loads(raw.decode("utf-8"))
    rates_by_date = payload.get("rates", {})

    out_path = EXTERNAL_DIR / "ecb_fx_rates_daily.csv"
    currencies = ["EUR", "GBP", "JPY", "SGD", "AUD", "CHF", "CAD"]
    rows_written = 0
    dates = sorted(rates_by_date.keys())
    with out_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["date", "base_currency", *currencies])
        for dt in dates:
            day_rates = rates_by_date[dt]
            writer.writerow([dt, "USD", *[day_rates.get(c, "") for c in currencies]])
            rows_written += 1

    return {
        "name": "ECB Historical Daily FX Rates (Frankfurter API)",
        "file": "data/external/ecb_fx_rates_daily.csv",
        "source_url": url,
        "license": "Public Domain / ECB Reference Rates (No API Key)",
        "rows": rows_written,
        "date_range": f"{dates[0]} to {dates[-1]}" if dates else "N/A",
        "size_kb": round(out_path.stat().st_size / 1024, 1),
    }


def fetch_uci_bank_marketing() -> dict:
    url = "https://raw.githubusercontent.com/llhthinker/MachineLearningLab/master/UCI%20Bank%20Marketing%20Data%20Set/data/bank-additional/bank-additional-full.csv"
    raw = download_bytes(url)
    out_path = EXTERNAL_DIR / "uci_bank_marketing_full.csv"
    out_path.write_bytes(raw)

    lines = raw.decode("utf-8", errors="replace").splitlines()
    row_count = max(0, len(lines) - 1)
    return {
        "name": "UCI Retail Bank Marketing Dataset (Full)",
        "file": "data/external/uci_bank_marketing_full.csv",
        "source_url": url,
        "license": "CC BY 4.0 (Moro et al., UCI ML Repository)",
        "rows": row_count,
        "columns": lines[0].split(";") if lines else [],
        "size_kb": round(out_path.stat().st_size / 1024, 1),
    }


def fetch_apress_purchases() -> dict:
    url = "https://raw.githubusercontent.com/Apress/personal-finance-with-python/master/data/purchases.csv"
    raw = download_bytes(url)
    out_path = EXTERNAL_DIR / "apress_personal_purchases.csv"
    out_path.write_bytes(raw)

    lines = raw.decode("utf-8", errors="replace").splitlines()
    row_count = max(0, len(lines) - 1)
    return {
        "name": "Personal Finance Purchases Log (Apress Open Dataset)",
        "file": "data/external/apress_personal_purchases.csv",
        "source_url": url,
        "license": "Open GitHub Educational Dataset",
        "rows": row_count,
        "size_kb": round(out_path.stat().st_size / 1024, 1),
    }


def main() -> None:
    EXTERNAL_DIR.mkdir(parents=True, exist_ok=True)
    manifest = {
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "datasets": [],
        "errors": [],
    }

    for fn in (fetch_ecb_fx_rates, fetch_uci_bank_marketing, fetch_apress_purchases):
        try:
            meta = fn()
            manifest["datasets"].append(meta)
            print(f"[OK] {meta['name']}: {meta['rows']} rows ({meta['size_kb']} KB) -> {meta['file']}")
        except Exception as exc:
            manifest["errors"].append({"fetcher": fn.__name__, "error": str(exc)})
            print(f"[WARN] {fn.__name__} failed: {exc}")

    manifest_path = EXTERNAL_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[DONE] Saved manifest to {manifest_path}")


if __name__ == "__main__":
    main()

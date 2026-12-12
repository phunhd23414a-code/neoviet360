"""Download the free CC0-1.0 Sparkov credit card fraud dataset via plain HTTPS.

Source: https://huggingface.co/datasets/tripathyShaswata/ledgerfm-demo-sparkov
File:   sparkov.parquet (~23 MB, ~1.85M simulated card transactions)

The raw Parquet file is written to data/external/sparkov/sparkov.parquet (gitignored).
A small reproducible manifest (sha256, row count, schema, date range, licence) is
committed at data/external/sparkov_manifest.json.

Example:
  python -m src.pipeline.fetch_sparkov
"""

from __future__ import annotations

import argparse
import hashlib
import json
import logging
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

LOGGER = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SPARKOV_DIR = PROJECT_ROOT / "data" / "external" / "sparkov"
SPARKOV_PARQUET_PATH = SPARKOV_DIR / "sparkov.parquet"
SPARKOV_MANIFEST_PATH = PROJECT_ROOT / "data" / "external" / "sparkov_manifest.json"

SPARKOV_REPO = "tripathyShaswata/ledgerfm-demo-sparkov"
SPARKOV_CARD_URL = f"https://huggingface.co/datasets/{SPARKOV_REPO}"
SPARKOV_PARQUET_URL = f"https://huggingface.co/datasets/{SPARKOV_REPO}/resolve/main/sparkov.parquet"
SPARKOV_LICENSE = "CC0-1.0"
SPARKOV_LICENSE_URL = "https://creativecommons.org/publicdomain/zero/1.0/"


def compute_sha256(path: Path, chunk_size: int = 1024 * 1024) -> str:
    """Compute SHA-256 hex digest of a file in streaming chunks."""
    digest = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def download_file_https(
    url: str,
    dest_path: Path,
    timeout: int = 120,
    chunk_size: int = 1024 * 1024,
) -> tuple[str, int]:
    """Stream-download a file via plain HTTPS and return (sha256_hex, size_bytes)."""
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_suffix(dest_path.suffix + ".tmp")

    req = urllib.request.Request(
        url,
        headers={"User-Agent": "NeoViet360-FraudPipeline/1.0"},
    )
    digest = hashlib.sha256()
    total_bytes = 0
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp, tmp_path.open("wb") as out:
            while True:
                chunk = resp.read(chunk_size)
                if not chunk:
                    break
                out.write(chunk)
                digest.update(chunk)
                total_bytes += len(chunk)
        tmp_path.replace(dest_path)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    return digest.hexdigest(), total_bytes


def inspect_sparkov_parquet(parquet_path: Path) -> dict[str, Any]:
    """Read schema, row count, fraud prevalence, and time span from sparkov.parquet."""
    df = pd.read_parquet(parquet_path)
    row_count = int(len(df))
    columns = [str(c) for c in df.columns]

    ts = pd.to_datetime(df["ts"], utc=True, errors="coerce") if "ts" in df.columns else pd.Series(dtype="datetime64[ns, UTC]")
    min_ts = ts.min().isoformat() if len(ts) and ts.notna().any() else None
    max_ts = ts.max().isoformat() if len(ts) and ts.notna().any() else None

    fraud_count = int(pd.to_numeric(df["label"], errors="coerce").fillna(0).astype(int).sum()) if "label" in df.columns else None
    fraud_rate = round(fraud_count / row_count, 6) if fraud_count is not None and row_count > 0 else None
    distinct_accounts = int(df["account"].nunique()) if "account" in df.columns else None

    return {
        "row_count": row_count,
        "columns": columns,
        "fraud_count": fraud_count,
        "fraud_rate": fraud_rate,
        "distinct_accounts": distinct_accounts,
        "date_range": {
            "min_ts": min_ts,
            "max_ts": max_ts,
        },
    }


def fetch_sparkov(
    output_path: Path = SPARKOV_PARQUET_PATH,
    manifest_path: Path = SPARKOV_MANIFEST_PATH,
    url: str = SPARKOV_PARQUET_URL,
    force: bool = False,
) -> dict[str, Any]:
    """Download sparkov.parquet (unless already present and not forced) and write manifest."""
    if output_path.is_file() and not force:
        LOGGER.info("Using existing Sparkov parquet at %s", output_path)
        sha256_hex = compute_sha256(output_path)
        size_bytes = int(output_path.stat().st_size)
    else:
        LOGGER.info("Downloading Sparkov parquet from %s -> %s", url, output_path)
        sha256_hex, size_bytes = download_file_https(url, output_path)

    stats = inspect_sparkov_parquet(output_path)
    try:
        rel_local_path = output_path.relative_to(PROJECT_ROOT).as_posix()
    except ValueError:
        rel_local_path = output_path.as_posix()

    manifest: dict[str, Any] = {
        "dataset_name": "Sparkov Credit Card Fraud (LedgerFM Parquet Mirror)",
        "dataset_repo": SPARKOV_REPO,
        "dataset_card_url": SPARKOV_CARD_URL,
        "source_url": url,
        "license": SPARKOV_LICENSE,
        "license_url": SPARKOV_LICENSE_URL,
        "simulated": True,
        "local_path": rel_local_path,
        "gitignored": True,
        "sha256": sha256_hex,
        "size_bytes": size_bytes,
        "row_count": stats["row_count"],
        "fraud_count": stats["fraud_count"],
        "fraud_rate": stats["fraud_rate"],
        "distinct_accounts": stats["distinct_accounts"],
        "date_range": stats["date_range"],
        "columns": stats["columns"],
        "downloaded_at": datetime.now(timezone.utc).isoformat(),
    }

    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    LOGGER.info(
        "Sparkov manifest written to %s (rows=%d, sha256=%s..., size=%.2f MB)",
        manifest_path,
        manifest["row_count"],
        sha256_hex[:12],
        size_bytes / (1024 * 1024),
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=SPARKOV_PARQUET_PATH)
    parser.add_argument("--manifest", type=Path, default=SPARKOV_MANIFEST_PATH)
    parser.add_argument("--url", type=str, default=SPARKOV_PARQUET_URL)
    parser.add_argument("--force", action="store_true", help="Re-download even if file exists.")
    return parser.parse_args()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    args = parse_args()
    manifest = fetch_sparkov(
        output_path=args.output,
        manifest_path=args.manifest,
        url=args.url,
        force=args.force,
    )
    print(json.dumps(manifest, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

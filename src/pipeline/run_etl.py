"""End-to-end NeoViet360 DE + DA + ML pipeline orchestrator.

Single command executes:
  generate -> extract -> dq_check -> transform -> feature_engineering -> train_models -> export_snapshot

Example:
  python -m src.pipeline.run_etl
  python -m src.pipeline.run_etl --skip-generate
  python -m src.pipeline.run_etl --source postgres --load-db
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path
from typing import Any

# Ensure project root is importable when invoked directly via `python src/pipeline/run_etl.py`
_PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

from src.config import (
    DATA_DIR,
    DEFAULT_END_DATE,
    DEFAULT_SEED,
    DEFAULT_START_DATE,
    DEFAULT_USERS,
    GENERATED_DIR,
    MODEL_REGISTRY_PATH,
    PROJECT_ROOT,
    SNAPSHOT_PATH,
)
from src.data_generation.generate_dataset import generate_and_save
from src.features.build_features import (
    build_anomaly_features,
    build_forecasting_features,
    build_segmentation_features,
)
from src.models.train_all import train_all_models
from src.pipeline.data_quality import run_data_quality_checks
from src.pipeline.external_benchmarks import compute_external_benchmarks
from src.pipeline.extract import extract_data
from src.pipeline.load import assemble_snapshot, load_star_schema_to_postgres, save_json_artifacts
from src.pipeline.transform import build_star_schema

LOGGER = logging.getLogger(__name__)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=("csv", "postgres"), default="csv")
    parser.add_argument("--input-dir", type=Path, default=GENERATED_DIR)
    parser.add_argument("--skip-generate", action="store_true", help="Reuse existing CSVs in input-dir.")
    parser.add_argument("--users", type=int, default=DEFAULT_USERS)
    parser.add_argument("--start-date", type=str, default=DEFAULT_START_DATE)
    parser.add_argument("--end-date", type=str, default=DEFAULT_END_DATE)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--snapshot-path", type=Path, default=SNAPSHOT_PATH)
    parser.add_argument("--registry-path", type=Path, default=MODEL_REGISTRY_PATH)
    parser.add_argument("--load-db", action="store_true", help="Also refresh PostgreSQL analytics.* tables.")
    return parser.parse_args()


def run_pipeline(
    source: str = "csv",
    input_dir: Path = GENERATED_DIR,
    skip_generate: bool = False,
    users: int = DEFAULT_USERS,
    start_date: str = DEFAULT_START_DATE,
    end_date: str = DEFAULT_END_DATE,
    seed: int = DEFAULT_SEED,
    snapshot_path: Path = SNAPSHOT_PATH,
    registry_path: Path = MODEL_REGISTRY_PATH,
    load_db: bool = False,
) -> dict[str, Any]:
    """Execute the full NeoViet360 data engineering, analytics, and ML pipeline."""
    LOGGER.info("=== Starting NeoViet360 End-to-End Analytics & ML Pipeline ===")

    # 1. Generate synthetic dataset (when source is csv and not skipped)
    if source == "csv" and not skip_generate:
        generate_and_save(
            user_count=users,
            start_date_str=start_date,
            end_date_str=end_date,
            seed=seed,
            output_dir=input_dir,
        )

    # 2. Extract
    raw = extract_data(source=source, input_dir=input_dir)

    # 3. Data Quality Validation
    dq_scorecard = run_data_quality_checks(
        users=raw["users"],
        accounts=raw["accounts"],
        budgets=raw["budgets"],
        transactions=raw["transactions"],
        min_users=min(users, 10),
        min_transactions=100,
    )
    if dq_scorecard["status"] == "FAIL":
        failed = [c["id"] for c in dq_scorecard["checks"] if not c["passed"]]
        raise RuntimeError(f"Pipeline halted: critical Data Quality checks failed: {failed}")

    # 4. Star Schema Transform & Analytical Aggregates
    transformed = build_star_schema(
        users=raw["users"],
        accounts=raw["accounts"],
        budgets=raw["budgets"],
        transactions=raw["transactions"],
    )

    # 5. Leak-Free Feature Engineering
    forecast_bundle = build_forecasting_features(raw["transactions"], raw["users"])
    anomaly_bundle = build_anomaly_features(raw["transactions"])
    seg_bundle = build_segmentation_features(raw["transactions"], raw["users"], raw["budgets"])

    # 6. Train & Evaluate ML Models (Forecasting, Anomaly Detection, Segmentation)
    ml_outputs = train_all_models(
        forecast_bundle=forecast_bundle,
        anomaly_bundle=anomaly_bundle,
        seg_bundle=seg_bundle,
        monthly_spending=transformed["monthly_spending"],
        seed=seed,
    )

    # 7. Assemble & Save Serving Artifacts
    snapshot = assemble_snapshot(
        transformed=transformed,
        dq_scorecard=dq_scorecard,
        ml_outputs=ml_outputs,
        metadata=raw["metadata"],
    )
    # 7b. Attach real public benchmark stats (data/external/); never fails the pipeline
    snapshot["external_benchmarks"] = compute_external_benchmarks(DATA_DIR / "external")
    sizes = save_json_artifacts(
        snapshot=snapshot,
        model_registry=ml_outputs["model_registry"],
        snapshot_path=snapshot_path,
        registry_path=registry_path,
    )

    # 8. Optional PostgreSQL Star Schema Refresh
    if load_db:
        refresh_sql = PROJECT_ROOT / "analytics" / "sql" / "99_refresh_analytics.sql"
        load_star_schema_to_postgres(sql_refresh_path=refresh_sql)

    LOGGER.info(
        "=== Pipeline Completed Successfully | Snapshot: %.1f KB | Registry: %.1f KB ===",
        sizes["snapshot_bytes"] / 1024.0,
        sizes["registry_bytes"] / 1024.0,
    )
    return {
        "snapshot": snapshot,
        "model_registry": ml_outputs["model_registry"],
        "sizes": sizes,
    }


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    args = parse_args()
    run_pipeline(
        source=args.source,
        input_dir=args.input_dir,
        skip_generate=args.skip_generate,
        users=args.users,
        start_date=args.start_date,
        end_date=args.end_date,
        seed=args.seed,
        snapshot_path=args.snapshot_path,
        registry_path=args.registry_path,
        load_db=args.load_db,
    )


if __name__ == "__main__":
    main()

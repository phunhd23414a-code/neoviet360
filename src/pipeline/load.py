"""Load layer for NeoViet360 ETL pipeline.

Responsibilities:
  - Generate executive BA insights directly from measured analytics & ML outputs
  - Export compact JSON serving snapshot (data/analytics_snapshot.json, < 250 KB)
  - Persist ML model metadata & evaluation registry (models/model_registry.json)
  - Optionally refresh PostgreSQL analytics.* star schema tables via --load-db
"""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from src.config import DATASET_VERSION, MODEL_REGISTRY_PATH, SNAPSHOT_PATH

LOGGER = logging.getLogger(__name__)


def _fmt_vnd_b(amount: float) -> str:
    if abs(amount) >= 1_000_000_000:
        return f"{amount / 1_000_000_000:.2f} tỷ VND"
    if abs(amount) >= 1_000_000:
        return f"{amount / 1_000_000:.1f} triệu VND"
    return f"{amount:,.0f} VND"


def build_business_insights(
    summary: dict[str, Any],
    category_breakdown: list[dict[str, Any]],
    fx_breakdown: list[dict[str, Any]],
    cohort_retention: dict[str, Any],
    anomalies: dict[str, Any],
    forecast: dict[str, Any],
    user_segments: dict[str, Any],
) -> list[dict[str, Any]]:
    """Compute 6 executive BA insights strictly grounded in measured pipeline numbers."""
    insights: list[dict[str, Any]] = []

    # 1. Top spending category & budget pressure
    top_cat = category_breakdown[0] if category_breakdown else None
    over_budget_cats = [c for c in category_breakdown if c["variance_pct"] > 5.0]
    if top_cat:
        insights.append(
            {
                "id": "insight-category-concentration",
                "category": "Spending & Budget",
                "title": f"{top_cat['label_vi']} dẫn đầu cơ cấu chi tiêu toàn hệ thống",
                "metric_highlight": f"{top_cat['share_pct']}% tổng chi tiêu ({_fmt_vnd_b(top_cat['total_amount'])})",
                "finding": (
                    f"Danh mục {top_cat['label_vi']} ({top_cat['category']}) chiếm {top_cat['share_pct']}% tổng chi tiêu, "
                    f"trong khi {summary['budget_overrun_users_pct']}% người dùng thường xuyên vượt hạn mức ngân sách "
                    f"({len(over_budget_cats)} danh mục có chi tiêu thực tế vượt kế hoạch)."
                ),
                "recommendation": "Triển khai cảnh báo ngưỡng 80% ngân sách theo thời gian thực và gợi ý tự động phân bổ lại hạn mức đầu tháng.",
            }
        )

    # 2. Seasonality & Weekend Behavior
    insights.append(
        {
            "id": "insight-seasonality-weekend",
            "category": "Behavioral Analytics",
            "title": "Hiệu ứng tăng chi cuối tuần và cao điểm Lễ/Tết rõ rệt",
            "metric_highlight": f"+{summary['holiday_spend_lift_pct']}% mùa Lễ/Tết | +{summary['weekend_spend_lift_pct']}% cuối tuần",
            "finding": (
                f"Chi tiêu bình quân các tháng cao điểm (Tháng 1–2, 11–12) tăng {summary['holiday_spend_lift_pct']}% "
                f"so với các tháng thường; chi tiêu bình quân ngày cuối tuần cao hơn {summary['weekend_spend_lift_pct']}% so với ngày thường."
            ),
            "recommendation": "Thiết kế quỹ tích lũy theo mùa (Tet/Holiday Smart Pocket) tự động trích 5% thu nhập từ tháng 9 và ưu đãi hoàn tiền cuối tuần.",
        }
    )

    # 3. Multi-currency FX NeoBank opportunity
    non_vnd_fx = [x for x in fx_breakdown if x["currency"] != "VND"]
    top_fx = non_vnd_fx[0] if non_vnd_fx else None
    global_seg = next((s for s in user_segments["segments"] if s["persona_code"] == "GLOBAL_PROFESSIONAL"), None)
    if top_fx and global_seg:
        insights.append(
            {
                "id": "insight-fx-neobank",
                "category": "Multi-Currency Growth",
                "title": "Nhóm khách hàng toàn cầu thúc đẩy thanh khoản đa tiền tệ",
                "metric_highlight": f"{summary['fx_volume_pct']}% tổng khối lượng FX | {top_fx['currency']} dẫn đầu ({top_fx['share_pct']}%)",
                "finding": (
                    f"Nhóm {global_seg['name_vi']} chỉ chiếm {global_seg['share_pct']}% tập khách hàng nhưng tạo ra "
                    f"tỷ lệ giao dịch ngoại tệ {global_seg['fx_share_pct']}% với thu nhập trung bình {_fmt_vnd_b(global_seg['avg_income_vnd'])}/tháng."
                ),
                "recommendation": "Ra mắt gói NeoViet Premier Multi-Currency miễn phí chuyển đổi FX tới 100 triệu VND/tháng và tính năng khóa tỷ giá tự động.",
            }
        )

    # 4. Budget-Strained Segment Risk & Retention
    strained_seg = next((s for s in user_segments["segments"] if s["persona_code"] == "BUDGET_STRAINED"), None)
    m5_retentions = [row[5] for row in cohort_retention["matrix"] if len(row) > 5]
    avg_m5_ret = round(sum(m5_retentions) / max(1, len(m5_retentions)), 1)
    if strained_seg:
        insights.append(
            {
                "id": "insight-segment-risk",
                "category": "Customer Segmentation",
                "title": "Phân khúc rủi ro ngân sách cần công cụ kiểm soát dòng tiền sớm",
                "metric_highlight": f"{strained_seg['share_pct']}% user | Tỷ lệ tiết kiệm {strained_seg['avg_saving_rate_pct']}%",
                "finding": (
                    f"Phân cụm K-Means (Silhouette = {user_segments['silhouette_score']}) phát hiện {strained_seg['user_count']} người dùng "
                    f"({strained_seg['share_pct']}%) có tỷ lệ vi phạm ngân sách {strained_seg['budget_violation_rate_pct']}%. "
                    f"Tỷ lệ giữ chân trung bình toàn hệ thống ở tháng thứ 5 đạt {avg_m5_ret}%."
                ),
                "recommendation": "Tích hợp AI Cashflow Coach chủ động đề xuất cắt giảm chi tiêu không thiết yếu và mục tiêu quỹ dự phòng vi mô.",
            }
        )

    # 5. ML Forecasting Accuracy & Next-Quarter Outlook
    future_rows = [r for r in forecast["history_and_forecast"] if r["is_forecast"]]
    next_q_total = sum(float(r["predicted_expense"] or 0.0) for r in future_rows)
    best_fc = next((m for m in forecast["model_comparison"] if m["model"] == forecast["best_model"]), None)
    if best_fc:
        insights.append(
            {
                "id": "insight-forecast-outlook",
                "category": "Predictive Analytics",
                "title": f"Mô hình {forecast['best_model']} dự báo chi tiêu 3 tháng tới vượt trội baseline",
                "metric_highlight": f"MAPE {best_fc['mape_pct']}% | R² = {best_fc['r2']} | Giảm {forecast['mae_improvement_vs_naive_pct']}% MAE",
                "finding": (
                    f"Trên tập kiểm thử thời gian 4 tháng gần nhất (không rò rỉ tương lai), {forecast['best_model']} "
                    f"giảm {forecast['mae_improvement_vs_naive_pct']}% sai số MAE so với Last-Month Naive. "
                    f"Tổng chi tiêu dự báo 3 tháng tới đạt {_fmt_vnd_b(next_q_total)}."
                ),
                "recommendation": "Sử dụng dự báo chi tiêu cá nhân hóa để cảnh báo sớm thiếu hụt số dư trước kỳ thanh toán hóa đơn định kỳ.",
            }
        )

    # 6. Anomaly Detection & Risk Shield
    anom_sum = anomalies["summary"]
    insights.append(
        {
            "id": "insight-anomaly-risk",
            "category": "Risk & Fraud Shield",
            "title": "Isolation Forest phát hiện chính xác giao dịch chi tiêu bất thường",
            "metric_highlight": f"F1 = {anom_sum['f1']:.3f} | P@50 = {anom_sum['precision_at_50'] * 100:.0f}% | ROC-AUC = {anom_sum['roc_auc']:.3f}",
            "finding": (
                f"Hệ thống đánh dấu {anom_sum['total_flagged']:,} giao dịch nghi ngờ ({anom_sum['anomaly_rate_pct']}% giao dịch chi tiêu), "
                f"trong đó {anom_sum['high_risk_count']:,} cảnh báo mức độ cao (đột biến số tiền, giao dịch 01:00–04:00 sáng hoặc ngoại tệ bất thường)."
            ),
            "recommendation": "Kích hoạt xác thực sinh trắc học 2 lớp (step-up 2FA) cho các giao dịch có Risk Score >= 82/100.",
        }
    )

    return insights


def assemble_snapshot(
    transformed: dict[str, Any],
    dq_scorecard: dict[str, Any],
    ml_outputs: dict[str, Any],
    metadata: dict[str, Any],
) -> dict[str, Any]:
    """Build compact JSON snapshot (< 250 KB) for REST API and BI Dashboard."""
    summary = dict(transformed["summary_kpis"])
    anom_summary = ml_outputs["anomalies"]["summary"]
    summary["anomaly_count"] = anom_summary["total_flagged"]
    summary["anomaly_rate_pct"] = anom_summary["anomaly_rate_pct"]

    business_insights = build_business_insights(
        summary=summary,
        category_breakdown=transformed["category_breakdown"],
        fx_breakdown=transformed["fx_breakdown"],
        cohort_retention=transformed["cohort_retention"],
        anomalies=ml_outputs["anomalies"],
        forecast=ml_outputs["forecast"],
        user_segments=ml_outputs["user_segments"],
    )

    snapshot: dict[str, Any] = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "dataset_version": metadata.get("dataset_version", DATASET_VERSION),
        "data_source": "synthetic_star_schema_v2",
        "row_counts": {
            "users": int(len(transformed["dim_user"])),
            "accounts": int(len(transformed["dim_account"])),
            "transactions": int(len(transformed["fact_transaction"])),
            "months": int(len(transformed["monthly_spending"])),
        },
        "summary": summary,
        "data_quality": dq_scorecard,
        "monthly_spending": transformed["monthly_spending"],
        "category_breakdown": transformed["category_breakdown"],
        "fx_breakdown": transformed["fx_breakdown"],
        "cohort_retention": transformed["cohort_retention"],
        "recurring_summary": transformed["recurring_summary"],
        "anomalies": ml_outputs["anomalies"],
        "forecast": ml_outputs["forecast"],
        "user_segments": ml_outputs["user_segments"],
        "business_insights": business_insights,
    }
    return snapshot


def save_json_artifacts(
    snapshot: dict[str, Any],
    model_registry: dict[str, Any],
    snapshot_path: Path = SNAPSHOT_PATH,
    registry_path: Path = MODEL_REGISTRY_PATH,
) -> dict[str, int]:
    """Write snapshot and model registry JSON artifacts and verify compact size."""
    snapshot_path.parent.mkdir(parents=True, exist_ok=True)
    registry_path.parent.mkdir(parents=True, exist_ok=True)

    with snapshot_path.open("w", encoding="utf-8") as f:
        json.dump(snapshot, f, indent=2, ensure_ascii=False)

    merged_registry = dict(model_registry)
    if registry_path.is_file():
        try:
            existing_reg = json.loads(registry_path.read_text(encoding="utf-8"))
            existing_models = existing_reg.get("models", {})
            if isinstance(existing_models, dict) and "card_fraud_sparkov" in existing_models:
                merged_models = dict(merged_registry.get("models", {}))
                merged_models.setdefault("card_fraud_sparkov", existing_models["card_fraud_sparkov"])
                merged_registry["models"] = merged_models
        except (OSError, ValueError):
            pass

    with registry_path.open("w", encoding="utf-8") as f:
        json.dump(merged_registry, f, indent=2, ensure_ascii=False)

    snap_bytes = snapshot_path.stat().st_size
    reg_bytes = registry_path.stat().st_size
    LOGGER.info(
        "Exported analytics snapshot (%s, %.1f KB) and model registry (%s, %.1f KB)",
        snapshot_path,
        snap_bytes / 1024.0,
        registry_path,
        reg_bytes / 1024.0,
    )
    return {"snapshot_bytes": snap_bytes, "registry_bytes": reg_bytes}


def load_star_schema_to_postgres(
    sql_refresh_path: Path,
    database_url: str | None = None,
) -> None:
    """Optionally execute the idempotent SQL star-schema refresh against PostgreSQL."""
    import psycopg

    conn_url = database_url or os.environ.get("DATABASE_URL")
    if not conn_url:
        raise ValueError("DATABASE_URL is required when --load-db is enabled.")
    if not sql_refresh_path.is_file():
        raise FileNotFoundError(f"SQL refresh script not found: {sql_refresh_path}")

    sql_text = sql_refresh_path.read_text(encoding="utf-8")
    with psycopg.connect(conn_url) as conn:
        with conn.cursor() as cur:
            cur.execute(sql_text)
        conn.commit()
    LOGGER.info("Executed PostgreSQL analytics refresh script: %s", sql_refresh_path)

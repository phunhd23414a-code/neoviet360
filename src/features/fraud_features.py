"""Strictly past-only (causal) feature engineering for Sparkov card-fraud modeling.

Guarantees zero look-ahead leakage:
  - Every per-account historical statistic and rolling-window velocity feature at
    transaction time `t` is computed strictly from earlier timestamps (`t' < t`
    for the same account), so same-second transactions never see each other and
    features are invariant to input row order regardless of `txn_id`.
  - Appending any rows with timestamps `>= t` leaves every feature for rows at
    time `<= t` bit-for-bit identical.
  - Category and channel encodings (`SparkovCategoryChannelEncoder`) are fitted
    strictly on the training split and applied as pure row-wise lookups to
    validation and test splits.
"""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import pandas as pd

MAX_GAP_SECONDS = 30.0 * 86_400.0  # 30-day cap & first-transaction sentinel (fixed constant, no leakage)
WINDOW_1H_SECONDS = 3_600
WINDOW_24H_SECONDS = 86_400
WINDOW_7D_SECONDS = 7 * 86_400

CAUSAL_BASE_FEATURE_COLS: list[str] = [
    "amount",
    "log_amount",
    "tx_hour",
    "hour_sin",
    "hour_cos",
    "tx_dayofweek",
    "is_weekend",
    "is_late_night",
    "acct_tx_count_prev",
    "acct_amt_mean_prev",
    "acct_amt_std_prev",
    "acct_amt_zscore_prev",
    "acct_amt_ratio_prev",
    "acct_amt_max_prev",
    "acct_amt_over_max_prev",
    "acct_cat_count_prev",
    "acct_cat_amt_ratio_prev",
    "secs_since_prev_tx",
    "log_secs_since_prev_tx",
    "tx_count_1h",
    "tx_count_24h",
    "tx_count_7d",
    "amt_sum_24h",
    "amt_sum_7d",
]

ENCODED_FEATURE_COLS: list[str] = [
    "cat_fraud_rate_te",
    "cat_freq_train",
    "cat_amt_mean_train",
    "cat_amt_zscore_train",
    "channel_fraud_rate_te",
    "channel_freq_train",
]

SPARKOV_FEATURE_COLS: list[str] = CAUSAL_BASE_FEATURE_COLS + ENCODED_FEATURE_COLS


def derive_channel_series(df: pd.DataFrame) -> pd.Series:
    """Derive payment channel ('online', 'pos', 'other') cleanly.

    Uses explicit non-null values from `channel` when populated; otherwise derives
    from Sparkov's `category` suffix (`_net` -> online, `_pos` -> pos, else other).
    """
    cats = df["category"].fillna("unknown").astype(str).str.strip().str.lower()
    inferred = np.where(
        cats.str.endswith("_net"),
        "online",
        np.where(cats.str.endswith("_pos"), "pos", "other"),
    )
    inferred_s = pd.Series(inferred, index=df.index, dtype="object")

    if "channel" in df.columns:
        raw_ch = df["channel"]
        valid = raw_ch.notna() & (raw_ch.astype(str).str.strip() != "") & (raw_ch.astype(str).str.lower() != "none")
        if valid.any():
            cleaned = raw_ch.astype(str).str.strip().str.lower()
            return inferred_s.where(~valid, cleaned)
    return inferred_s


def build_sparkov_causal_features(df: pd.DataFrame) -> pd.DataFrame:
    """Compute strictly past-only per-account and calendar features.

    Returns a new DataFrame aligned to the input's index containing all original
    columns plus `derived_channel` and `CAUSAL_BASE_FEATURE_COLS`.
    """
    if df.empty:
        out = df.copy()
        out["derived_channel"] = pd.Series(dtype="object")
        for col in CAUSAL_BASE_FEATURE_COLS:
            out[col] = pd.Series(dtype="float64")
        return out

    work = df.copy()
    work["_orig_pos"] = np.arange(len(work), dtype=np.int64)
    ts_utc = pd.to_datetime(work["ts"], utc=True)
    # Unit-agnostic conversion to integer epoch seconds (supports s, ms, us, ns)
    ts_sec = ts_utc.dt.as_unit("s").astype("int64").to_numpy(dtype=np.int64)
    amt_clean = pd.to_numeric(work["amount"], errors="coerce").fillna(0.0).clip(lower=0.0).to_numpy(dtype=np.float64)
    work["_ts_utc"] = ts_utc
    work["_ts_sec"] = ts_sec
    work["_acct_str"] = work["account"].astype(str)
    work["_cat_str"] = work["category"].fillna("unknown").astype(str)
    work["_amt_clean"] = amt_clean
    work["derived_channel"] = derive_channel_series(work)

    # Deterministic causal sort per account (independent of input order and txn_id;
    # grouping same-(account, ts, category) rows contiguously and ordering by amount)
    work = work.sort_values(["_acct_str", "_ts_sec", "_cat_str", "_amt_clean"], kind="mergesort").reset_index(drop=True)

    n = len(work)
    t_all = work["_ts_sec"].to_numpy(dtype=np.int64)
    a_all = work["_amt_clean"].to_numpy(dtype=np.float64)

    # Locate contiguous account boundaries in O(N)
    acct_codes = pd.Categorical(work["_acct_str"]).codes
    cat_codes = pd.Categorical(work["_cat_str"]).codes
    boundaries = np.concatenate(([0], np.flatnonzero(acct_codes[1:] != acct_codes[:-1]) + 1, [n]))

    acct_tx_count_prev = np.zeros(n, dtype=np.float64)
    acct_amt_mean_prev = np.zeros(n, dtype=np.float64)
    acct_amt_std_prev = np.zeros(n, dtype=np.float64)
    acct_amt_zscore_prev = np.zeros(n, dtype=np.float64)
    acct_amt_ratio_prev = np.ones(n, dtype=np.float64)
    acct_amt_max_prev = np.zeros(n, dtype=np.float64)
    acct_amt_over_max_prev = np.ones(n, dtype=np.float64)
    secs_since_prev_tx = np.full(n, MAX_GAP_SECONDS, dtype=np.float64)
    tx_count_1h = np.zeros(n, dtype=np.float64)
    tx_count_24h = np.zeros(n, dtype=np.float64)
    tx_count_7d = np.zeros(n, dtype=np.float64)
    amt_sum_24h = np.zeros(n, dtype=np.float64)
    amt_sum_7d = np.zeros(n, dtype=np.float64)

    for b_idx in range(len(boundaries) - 1):
        s = int(boundaries[b_idx])
        e = int(boundaries[b_idx + 1])
        m = e - s
        if m <= 0:
            continue

        t = t_all[s:e]
        a = a_all[s:e]
        # Strict t' < t boundary: rows sharing the same timestamp never see each other
        prev_end = np.searchsorted(t, t, side="left")
        cnt = prev_end.astype(np.float64)
        acct_tx_count_prev[s:e] = cnt

        # Prefix sums of amount and amount^2 (strictly prior: p[k] sums a[0..k-1])
        p1 = np.empty(m + 1, dtype=np.float64)
        p1[0] = 0.0
        np.cumsum(a, out=p1[1:])

        p2 = np.empty(m + 1, dtype=np.float64)
        p2[0] = 0.0
        np.cumsum(a * a, out=p2[1:])

        sum_prev = p1[prev_end]
        sq_prev = p2[prev_end]

        has_prev = prev_end > 0
        if np.any(has_prev):
            mean_p = np.zeros(m, dtype=np.float64)
            mean_p[has_prev] = sum_prev[has_prev] / cnt[has_prev]
            acct_amt_mean_prev[s:e] = mean_p

            ratio_p = np.ones(m, dtype=np.float64)
            ratio_p[has_prev] = np.clip(a[has_prev] / np.maximum(mean_p[has_prev], 1.0), 0.0, 100.0)
            acct_amt_ratio_prev[s:e] = ratio_p

            cmax = np.maximum.accumulate(a)
            max_p = np.zeros(m, dtype=np.float64)
            max_p[has_prev] = cmax[prev_end[has_prev] - 1]
            acct_amt_max_prev[s:e] = max_p

            over_max = np.ones(m, dtype=np.float64)
            over_max[has_prev] = np.clip(a[has_prev] / np.maximum(max_p[has_prev], 1.0), 0.0, 100.0)
            acct_amt_over_max_prev[s:e] = over_max

            secs_p = np.full(m, MAX_GAP_SECONDS, dtype=np.float64)
            secs_p[has_prev] = np.clip(t[has_prev] - t[prev_end[has_prev] - 1], 0.0, MAX_GAP_SECONDS)
            secs_since_prev_tx[s:e] = secs_p

            has_2plus = prev_end >= 2
            if np.any(has_2plus):
                c2 = cnt[has_2plus]
                var_p = np.maximum(0.0, (sq_prev[has_2plus] - (sum_prev[has_2plus] ** 2) / c2) / (c2 - 1.0))
                std_p = np.sqrt(var_p)
                std_arr = np.zeros(m, dtype=np.float64)
                std_arr[has_2plus] = std_p
                acct_amt_std_prev[s:e] = std_arr

                zscore_arr = np.zeros(m, dtype=np.float64)
                zscore_arr[has_2plus] = np.clip(
                    (a[has_2plus] - mean_p[has_2plus]) / np.maximum(std_p, 1.0),
                    -10.0,
                    50.0,
                )
                acct_amt_zscore_prev[s:e] = zscore_arr

        # Rolling window counts and spend strictly over earlier timestamps t' < t
        l1h = np.minimum(np.searchsorted(t, t - WINDOW_1H_SECONDS, side="left"), prev_end)
        l24h = np.minimum(np.searchsorted(t, t - WINDOW_24H_SECONDS, side="left"), prev_end)
        l7d = np.minimum(np.searchsorted(t, t - WINDOW_7D_SECONDS, side="left"), prev_end)

        tx_count_1h[s:e] = (prev_end - l1h).astype(np.float64)
        tx_count_24h[s:e] = (prev_end - l24h).astype(np.float64)
        tx_count_7d[s:e] = (prev_end - l7d).astype(np.float64)
        amt_sum_24h[s:e] = p1[prev_end] - p1[l24h]
        amt_sum_7d[s:e] = p1[prev_end] - p1[l7d]

    # Account-category strictly past (t' < t) count and spend ratio.
    # Because `work` is sorted by (_acct_str, _ts_sec, _cat_str, _amt_clean), rows with identical
    # (account, ts, category) are contiguous; snapping to each block's first index excludes t' == t.
    grp_ac = work.groupby(["_acct_str", "_cat_str"], sort=False)
    raw_cat_count_prev = grp_ac.cumcount().to_numpy(dtype=np.float64)
    raw_cat_sum_prev = grp_ac["_amt_clean"].cumsum().to_numpy(dtype=np.float64) - a_all
    is_new_ac_ts = np.ones(n, dtype=bool)
    if n > 1:
        is_new_ac_ts[1:] = (
            (acct_codes[1:] != acct_codes[:-1])
            | (t_all[1:] != t_all[:-1])
            | (cat_codes[1:] != cat_codes[:-1])
        )
    first_ac_ts_idx = np.maximum.accumulate(np.where(is_new_ac_ts, np.arange(n, dtype=np.int64), 0))
    acct_cat_count_prev = raw_cat_count_prev[first_ac_ts_idx]
    acct_cat_sum_prev = raw_cat_sum_prev[first_ac_ts_idx]
    acct_cat_mean_prev = np.where(
        acct_cat_count_prev > 0.0,
        acct_cat_sum_prev / np.maximum(acct_cat_count_prev, 1.0),
        0.0,
    )
    acct_cat_amt_ratio_prev = np.where(
        acct_cat_count_prev > 0.0,
        np.clip(a_all / np.maximum(acct_cat_mean_prev, 1.0), 0.0, 100.0),
        acct_amt_ratio_prev,
    )

    # Calendar & amount features (depend only on current row)
    tx_hour = work["_ts_utc"].dt.hour.to_numpy(dtype=np.float64)
    tx_dayofweek = work["_ts_utc"].dt.dayofweek.to_numpy(dtype=np.float64)

    work["amount"] = a_all
    work["log_amount"] = np.log1p(a_all)
    work["tx_hour"] = tx_hour
    work["hour_sin"] = np.sin(2.0 * math.pi * tx_hour / 24.0)
    work["hour_cos"] = np.cos(2.0 * math.pi * tx_hour / 24.0)
    work["tx_dayofweek"] = tx_dayofweek
    work["is_weekend"] = (tx_dayofweek >= 5.0).astype(np.float64)
    work["is_late_night"] = ((tx_hour >= 22.0) | (tx_hour <= 3.0)).astype(np.float64)

    work["acct_tx_count_prev"] = acct_tx_count_prev
    work["acct_amt_mean_prev"] = acct_amt_mean_prev
    work["acct_amt_std_prev"] = acct_amt_std_prev
    work["acct_amt_zscore_prev"] = acct_amt_zscore_prev
    work["acct_amt_ratio_prev"] = acct_amt_ratio_prev
    work["acct_amt_max_prev"] = acct_amt_max_prev
    work["acct_amt_over_max_prev"] = acct_amt_over_max_prev
    work["acct_cat_count_prev"] = acct_cat_count_prev
    work["acct_cat_amt_ratio_prev"] = acct_cat_amt_ratio_prev
    work["secs_since_prev_tx"] = secs_since_prev_tx
    work["log_secs_since_prev_tx"] = np.log1p(secs_since_prev_tx)
    work["tx_count_1h"] = tx_count_1h
    work["tx_count_24h"] = tx_count_24h
    work["tx_count_7d"] = tx_count_7d
    work["amt_sum_24h"] = amt_sum_24h
    work["amt_sum_7d"] = amt_sum_7d

    # Restore original row order & index
    work = work.sort_values("_orig_pos", kind="mergesort").reset_index(drop=True)
    work = work.drop(columns=["_orig_pos", "_ts_utc", "_ts_sec", "_acct_str", "_cat_str", "_amt_clean"])
    work.index = df.index
    return work


class SparkovCategoryChannelEncoder:
    """Train-only smoothed target, frequency, and amount encodings for category & channel."""

    def __init__(self, smoothing_m: float = 100.0) -> None:
        self.smoothing_m = float(smoothing_m)
        self.global_fraud_rate_: float = 0.0
        self.global_amt_mean_: float = 0.0
        self.global_amt_std_: float = 1.0
        self.cat_te_: dict[str, float] = {}
        self.cat_freq_: dict[str, float] = {}
        self.cat_amt_mean_: dict[str, float] = {}
        self.cat_amt_std_: dict[str, float] = {}
        self.channel_te_: dict[str, float] = {}
        self.channel_freq_: dict[str, float] = {}
        self._fitted: bool = False

    def fit(self, train_df: pd.DataFrame, label_col: str = "label") -> "SparkovCategoryChannelEncoder":
        if train_df.empty:
            raise ValueError("Cannot fit SparkovCategoryChannelEncoder on empty DataFrame.")

        y = pd.to_numeric(train_df[label_col], errors="coerce").fillna(0.0).to_numpy(dtype=np.float64)
        amt = pd.to_numeric(train_df["amount"], errors="coerce").fillna(0.0).clip(lower=0.0).to_numpy(dtype=np.float64)
        cats = train_df["category"].fillna("unknown").astype(str)
        channels = (
            train_df["derived_channel"].astype(str)
            if "derived_channel" in train_df.columns
            else derive_channel_series(train_df).astype(str)
        )

        n = float(len(train_df))
        self.global_fraud_rate_ = float(np.mean(y))
        self.global_amt_mean_ = float(np.mean(amt))
        self.global_amt_std_ = float(max(np.std(amt, ddof=0), 1.0))

        tmp = pd.DataFrame({"cat": cats, "ch": channels, "y": y, "amt": amt})

        m = self.smoothing_m
        cat_agg = tmp.groupby("cat", sort=True).agg(
            cnt=("y", "count"),
            pos=("y", "sum"),
            amt_mean=("amt", "mean"),
            amt_std=("amt", "std"),
        )
        self.cat_te_ = {
            str(k): float((row["pos"] + m * self.global_fraud_rate_) / (row["cnt"] + m))
            for k, row in cat_agg.iterrows()
        }
        self.cat_freq_ = {str(k): float(row["cnt"] / n) for k, row in cat_agg.iterrows()}
        self.cat_amt_mean_ = {str(k): float(row["amt_mean"]) for k, row in cat_agg.iterrows()}
        self.cat_amt_std_ = {
            str(k): float(row["amt_std"]) if pd.notna(row["amt_std"]) and float(row["amt_std"]) >= 1.0 else self.global_amt_std_
            for k, row in cat_agg.iterrows()
        }

        ch_agg = tmp.groupby("ch", sort=True).agg(cnt=("y", "count"), pos=("y", "sum"))
        self.channel_te_ = {
            str(k): float((row["pos"] + m * self.global_fraud_rate_) / (row["cnt"] + m))
            for k, row in ch_agg.iterrows()
        }
        self.channel_freq_ = {str(k): float(row["cnt"] / n) for k, row in ch_agg.iterrows()}

        self._fitted = True
        return self

    def transform(self, df: pd.DataFrame) -> pd.DataFrame:
        if not self._fitted:
            raise RuntimeError("SparkovCategoryChannelEncoder must be fitted before transform().")

        out = df.copy()
        cats = out["category"].fillna("unknown").astype(str)
        channels = (
            out["derived_channel"].astype(str)
            if "derived_channel" in out.columns
            else derive_channel_series(out).astype(str)
        )
        amt = pd.to_numeric(out["amount"], errors="coerce").fillna(0.0).clip(lower=0.0).to_numpy(dtype=np.float64)

        out["cat_fraud_rate_te"] = cats.map(self.cat_te_).fillna(self.global_fraud_rate_).astype(np.float64)
        out["cat_freq_train"] = cats.map(self.cat_freq_).fillna(0.0).astype(np.float64)
        cat_mean = cats.map(self.cat_amt_mean_).fillna(self.global_amt_mean_).to_numpy(dtype=np.float64)
        cat_std = cats.map(self.cat_amt_std_).fillna(self.global_amt_std_).to_numpy(dtype=np.float64)
        out["cat_amt_mean_train"] = cat_mean
        out["cat_amt_zscore_train"] = np.clip((amt - cat_mean) / np.maximum(cat_std, 1.0), -10.0, 50.0)

        out["channel_fraud_rate_te"] = channels.map(self.channel_te_).fillna(self.global_fraud_rate_).astype(np.float64)
        out["channel_freq_train"] = channels.map(self.channel_freq_).fillna(0.0).astype(np.float64)

        for col in SPARKOV_FEATURE_COLS:
            if col in out.columns:
                out[col] = pd.to_numeric(out[col], errors="coerce").replace([np.inf, -np.inf], np.nan).fillna(0.0).astype(np.float64)
        return out

    def to_dict(self) -> dict[str, Any]:
        return {
            "smoothing_m": self.smoothing_m,
            "global_fraud_rate": round(self.global_fraud_rate_, 6),
            "global_amt_mean": round(self.global_amt_mean_, 4),
            "global_amt_std": round(self.global_amt_std_, 4),
            "categories_seen": len(self.cat_te_),
            "channels_seen": len(self.channel_te_),
        }

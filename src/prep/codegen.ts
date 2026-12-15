import type { PrepRunResult } from './types';

function pyRepr(val: unknown): string {
  return JSON.stringify(val)
    .replace(/\btrue\b/g, 'True')
    .replace(/\bfalse\b/g, 'False')
    .replace(/\bnull\b/g, 'None');
}

export function generateStandalonePythonScript(res: PrepRunResult): string {
  const t1 = res.tier1;
  const dropCols = res.fittedModel?.dropCols ?? res.droppedColumns.map((d) => d.column);
  const extraNulls = t1?.extraNullTokens ?? [];
  const decCommaCols = t1?.decimalCommaCols ?? [];
  const numCols = t1?.numericCols ?? [];
  const dtCols = t1?.datetimeCols ?? [];
  const catCols = t1?.categoricalCols ?? [];

  return `"""Standalone leakage-free preprocessing script exported by CleanPilot PrepAgent.

Strictly follows fit(X_train) -> transform(X_test) separation.
Dependencies: python >= 3.10, numpy, pandas, scikit-learn (zero agent package dependency).
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, PowerTransformer, RobustScaler, StandardScaler

DATASET_NAME = ${pyRepr(res.datasetName)}
TARGET_COL = ${pyRepr(res.targetCol)}
TASK_TYPE = ${pyRepr(res.taskType)}
STRATEGY = ${pyRepr(res.strategy)}

INGESTION_CFG = {
    "encoding": ${pyRepr(t1?.encoding ?? 'utf-8')},
    "delimiter": ${pyRepr(t1?.delimiter ?? ',')},
    "header_row": ${t1?.headerRow ?? 0},
}
EXTRA_NULL_TOKENS = ${pyRepr(extraNulls)}
DECIMAL_COMMA_COLS = set(${pyRepr(decCommaCols)})
NUMERIC_COLS = set(${pyRepr(numCols)})
DATETIME_COLS = set(${pyRepr(dtCols)})
CATEGORICAL_COLS = set(${pyRepr(catCols)})
EXTRACT_SCI_UNITS = ${t1?.extractScientificAndPrefixUnits ? 'True' : 'False'}
FLEXIBLE_DATES = ${t1?.flexibleDatetimeParse ? 'True' : 'False'}
DROP_COLS = ${pyRepr(dropCols)}

COMMON_NULLS = {"", "na", "n/a", "nan", "null", "none", "-", "--", "nil"}
CN_DATE_RE = re.compile(r"(\\d{4})\\s*年\\s*(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?")
SCI_NUM_RE = re.compile(r"([+-]?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)")
THOUSAND_COMMA_RE = re.compile(r"(?<=\\d),(?=\\d{3}(?:\\D|$))")
UNIX_EPOCH_RE = re.compile(r"^(1[4-9]\\d{8}|20\\d{8})(\\.\\d+)?$")


def normalize_column_names(columns):
    mapping, used = {}, set()
    for raw in columns:
        cleaned = re.sub(r"\\([^)]*\\)|\\[[^\\]]*\\]", " ", str(raw))
        cleaned = re.sub(r"[^0-9a-zA-Z\\u4e00-\\u9fff]+", "_", cleaned.strip().lower()).strip("_") or "col"
        cand, idx = cleaned, 2
        while cand in used:
            cand, idx = f"{cleaned}_{idx}", idx + 1
        used.add(cand)
        mapping[str(raw)] = cand
    return mapping


def apply_tier1(df_in: pd.DataFrame) -> pd.DataFrame:
    df = df_in.rename(columns=normalize_column_names(df_in.columns)).copy()
    null_set = COMMON_NULLS | {str(t).strip().lower() for t in EXTRA_NULL_TOKENS}
    for col in list(df.columns):
        if col in NUMERIC_COLS:
            if pd.api.types.is_numeric_dtype(df[col]):
                df[col] = pd.to_numeric(df[col], errors="coerce").astype(float)
                continue
            s = df[col].astype(str).str.strip()
            mask = df[col].notna() & (~s.str.lower().isin(null_set))
            out = pd.Series(np.nan, index=df.index, dtype=float)
            if mask.any():
                vals = s.loc[mask]
                if col in DECIMAL_COMMA_COLS:
                    vals = vals.str.replace(r"(?i)(eur|€|%|usd|\\$)", "", regex=True).str.strip().str.replace(",", ".", regex=False)
                else:
                    vals = vals.str.replace(THOUSAND_COMMA_RE, "", regex=True)
                if EXTRACT_SCI_UNITS:
                    parsed = pd.to_numeric(vals.str.extract(SCI_NUM_RE, expand=False), errors="coerce")
                else:
                    parsed = pd.to_numeric(vals.str.replace(r"(?i)(mg/dl|sqm|usd|\\$|%)", "", regex=True).str.strip(), errors="coerce")
                out.loc[parsed.index] = parsed.astype(float)
            df[col] = out
        elif col in DATETIME_COLS:
            s = df[col].astype(str).str.strip()
            txt = s.where(df[col].notna() & (~s.str.lower().isin(null_set))).dropna()
            if FLEXIBLE_DATES:
                txt = txt.str.replace(CN_DATE_RE, r"\\1-\\2-\\3", regex=True)
                ep = txt.str.match(UNIX_EPOCH_RE)
                dt = pd.Series(pd.NaT, index=df.index, dtype="datetime64[ns]")
                if ep.any():
                    dt.loc[ep[ep].index] = pd.to_datetime(pd.to_numeric(txt.loc[ep], errors="coerce"), unit="s", errors="coerce")
                if (~ep).any():
                    dt.loc[txt.loc[~ep].index] = pd.to_datetime(txt.loc[~ep], errors="coerce", format="mixed")
            else:
                dt = pd.to_datetime(txt, errors="coerce", format="mixed").reindex(df.index)
            df[f"{col}__year"] = dt.dt.year.astype(float)
            df[f"{col}__month"] = dt.dt.month.astype(float)
            df[f"{col}__day_of_week"] = dt.dt.day_of_week.astype(float)
            df = df.drop(columns=[col])
        elif col in CATEGORICAL_COLS:
            s = df[col].astype(str).str.strip()
            df[col] = s.where(df[col].notna() & (~s.str.lower().isin(null_set)), np.nan)
    return df


class TrainFittedIQRClipper(BaseEstimator, TransformerMixin):
    def fit(self, X, y=None):
        arr = np.asarray(X, dtype=float)
        q1, q3 = np.nanpercentile(arr, 25, axis=0), np.nanpercentile(arr, 75, axis=0)
        iqr = np.where((q3 - q1) > 0, q3 - q1, 1.0)
        self.lower_, self.upper_ = q1 - 1.5 * iqr, q3 + 1.5 * iqr
        return self

    def transform(self, X):
        return np.clip(np.asarray(X, dtype=float), self.lower_, self.upper_)

    def get_feature_names_out(self, input_features=None):
        return np.asarray(input_features, dtype=object)


class IndicativeMedianImputer(BaseEstimator, TransformerMixin):
    def fit(self, X, y=None):
        df = pd.DataFrame(X)
        self.cols_ = list(df.columns)
        self.medians_ = np.array([float(df[c].median()) if df[c].notna().any() else 0.0 for c in self.cols_])
        self.ind_cols_ = [c for c in self.cols_ if df[c].isna().any()]
        return self

    def transform(self, X):
        df = pd.DataFrame(X)[self.cols_]
        arr = df.to_numpy(dtype=float, copy=True)
        inds = [np.column_stack([df[c].isna().to_numpy(dtype=float) for c in self.ind_cols_])] if self.ind_cols_ else []
        for j in range(arr.shape[1]):
            arr[~np.isfinite(arr[:, j]), j] = self.medians_[j]
        return np.hstack([arr] + inds) if inds else arr

    def get_feature_names_out(self, input_features=None):
        return np.array([str(c) for c in self.cols_] + [f"{c}__is_missing" for c in self.ind_cols_], dtype=object)


class SkewAwarePowerRobustTransformer(BaseEstimator, TransformerMixin):
    def __init__(self, n_orig=0):
        self.n_orig = n_orig

    def fit(self, X, y=None):
        arr = np.asarray(X, dtype=float)
        self.pts_ = {}
        for j in range(min(self.n_orig or arr.shape[1], arr.shape[1])):
            if len(np.unique(arr[:, j])) > 3 and abs(pd.Series(arr[:, j]).skew()) >= 1.0:
                pt = PowerTransformer(method="yeo-johnson", standardize=False)
                self.pts_[j] = pt.fit(arr[:, [j]])
        self.scaler_ = RobustScaler().fit(self._pw(arr))
        return self

    def _pw(self, arr):
        out = arr.copy()
        for j, pt in self.pts_.items():
            out[:, j] = pt.transform(out[:, [j]])[:, 0]
        return out

    def transform(self, X):
        arr = np.asarray(X, dtype=float)
        scaled = self.scaler_.transform(self._pw(arr))
        if arr.shape[1] > (self.n_orig or arr.shape[1]):
            scaled[:, self.n_orig:] = arr[:, self.n_orig:]
        return np.nan_to_num(scaled, nan=0.0, posinf=1e6, neginf=-1e6)

    def get_feature_names_out(self, input_features=None):
        return np.asarray(input_features, dtype=object)


def run(input_path: Path, out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    df = pd.read_excel(input_path, header=INGESTION_CFG["header_row"]) if input_path.suffix.lower() in {".xlsx", ".xls"} else pd.read_csv(input_path, encoding=INGESTION_CFG["encoding"], sep=INGESTION_CFG["delimiter"], header=INGESTION_CFG["header_row"])
    X, y = df.drop(columns=[TARGET_COL]), df[TARGET_COL]
    strat = y if TASK_TYPE == "classification" else None
    X_tr, X_te, y_tr, y_te = train_test_split(X, y, test_size=0.25, random_state=42, stratify=strat)

    X_tr_t1, X_te_t1 = apply_tier1(X_tr), apply_tier1(X_te)
    keep_mask = y_tr.notna() & (~X_tr_t1.duplicated(keep="first"))
    X_tr_t1, y_tr = X_tr_t1.loc[keep_mask], y_tr.loc[keep_mask]

    drops = [c for c in DROP_COLS if c in X_tr_t1.columns]
    X_tr_sel, X_te_sel = X_tr_t1.drop(columns=drops), X_te_t1.drop(columns=drops)
    num_cols = [c for c in X_tr_sel.columns if pd.api.types.is_numeric_dtype(X_tr_sel[c])]
    cat_cols = [c for c in X_tr_sel.columns if c not in num_cols]

    if STRATEGY == "naive":
        num_p = Pipeline([("imp", SimpleImputer(strategy="median"))])
        cat_p = Pipeline([("imp", SimpleImputer(strategy="most_frequent")), ("ohe", OneHotEncoder(handle_unknown="ignore", sparse_output=False))])
    elif STRATEGY == "traditional":
        num_p = Pipeline([("imp", SimpleImputer(strategy="median")), ("clip", TrainFittedIQRClipper()), ("sc", StandardScaler())])
        cat_p = Pipeline([("imp", SimpleImputer(strategy="most_frequent")), ("ohe", OneHotEncoder(handle_unknown="ignore", sparse_output=False))])
    else:
        num_p = Pipeline([("imp", IndicativeMedianImputer()), ("rob", SkewAwarePowerRobustTransformer(n_orig=len(num_cols)))])
        cat_p = Pipeline([("imp", SimpleImputer(strategy="constant", fill_value="__missing__")), ("ohe", OneHotEncoder(handle_unknown="ignore", min_frequency=0.01, sparse_output=False))])

    pipe = ColumnTransformer(([("num", num_p, num_cols)] if num_cols else []) + ([("cat", cat_p, cat_cols)] if cat_cols else []), verbose_feature_names_out=False)
    X_tr_arr = pipe.fit_transform(X_tr_sel, y_tr)
    X_te_arr = pipe.transform(X_te_sel)
    names = list(pipe.get_feature_names_out())
    pd.DataFrame(X_tr_arr, columns=names).to_csv(out_dir / "X_train_clean.csv", index=False)
    pd.DataFrame(X_te_arr, columns=names).to_csv(out_dir / "X_test_clean.csv", index=False)
    print(f"Done: train={X_tr_arr.shape}, test={X_te_arr.shape}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--input", type=Path, required=True)
    p.add_argument("--out-dir", type=Path, default=Path("out"))
    a = p.parse_args()
    run(a.input, a.out_dir)
`;
}

export function buildAuditReportJson(res: PrepRunResult): string {
  const payload = {
    datasetName: res.datasetName,
    architecture: res.architecture,
    strategy: res.strategy,
    targetCol: res.targetCol,
    taskType: res.taskType,
    success: res.success,
    durationMs: res.durationMs,
    repairCount: res.repairCount,
    splitIntegrity: {
      rawTrainRows: res.rawTrainRowsCount,
      cleanTrainRows: res.cleanTrainRowsCount,
      rawTestRows: res.rawTestRowsCount,
      cleanTestRows: res.cleanTestRowsCount,
      trainDuplicatesRemoved: res.trainDuplicatesRemoved,
      trainTargetMissingRemoved: res.trainTargetMissingRemoved,
      targetRateBefore: res.targetRateBefore,
      targetRateAfter: res.targetRateAfter,
      targetDriftAbs: res.targetDriftAbs,
    },
    droppedColumns: res.droppedColumns,
    driftSummary: {
      meanPsi: res.meanPsi,
      maxPsi: res.maxPsi,
      topFeatures: res.driftMetrics.slice(0, 12),
    },
    tier1Config: res.tier1,
    contractReports: res.contractReports,
    repairTrace: res.trace,
    outputFeatureNames: res.featureNamesOut,
  };
  return JSON.stringify(payload, null, 2);
}

export function matrixToCsv(columns: string[], matrix: number[][], yColName: string, yVals: number[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [...columns, yColName].map(esc).join(',');
  const lines = [header];
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i].map((v) => (Number.isInteger(v) ? String(v) : Number(v).toFixed(6)));
    row.push(Number.isFinite(yVals[i]) ? String(yVals[i]) : '');
    lines.push(row.join(','));
  }
  return lines.join('\n');
}

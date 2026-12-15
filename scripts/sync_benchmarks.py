"""Sync verified Python PrepAgent benchmarks & eval results into frontend src/data."""

from __future__ import annotations

import json
import shutil
from pathlib import Path

import pandas as pd

FE_ROOT = Path(__file__).resolve().parent.parent
PY_ROOT = Path(r"D:\develop\data-science\数据预处理智能体")
SRC_DATA = FE_ROOT / "src" / "data"


def _sample_df(df: pd.DataFrame, max_rows: int, seed: int = 42) -> pd.DataFrame:
    if len(df) <= max_rows:
        return df.reset_index(drop=True)
    return df.sample(n=max_rows, random_state=seed).reset_index(drop=True)


def main() -> None:
    SRC_DATA.mkdir(parents=True, exist_ok=True)

    # 1. Copy verified Python A/B results.json
    eval_src = PY_ROOT / "eval" / "results.json"
    eval_dst = SRC_DATA / "python_eval_results.json"
    shutil.copyfile(eval_src, eval_dst)

    # 2. Build 5 compact raw benchmark payloads preserving authentic raw dirty formats
    datasets = []

    # D1: clinical_aki_dirty (271x51 -> full rows, compact CSV)
    aki_df = pd.read_excel(PY_ROOT / "benchmarks" / "dev" / "clinical_aki_dirty.xlsx")
    datasets.append({
        "id": "clinical_aki_dirty",
        "name": "临床 AKI 检验脏数据 (Dev · 271×51)",
        "group": "dev",
        "taskType": "classification",
        "targetCol": "y",
        "defaultDelimiter": ",",
        "defaultHeaderRow": 0,
        "summary": "真实 aki.xlsx 衍生：含坏表头、mg/dL 单位、MNAR 信息性缺失、极端偏态、15 条重复行、ID/常量及事后泄露列 post_aki_dialysis_flag。",
        "rawCsv": aki_df.to_csv(index=False),
    })

    # D2: house_price_dirty (sample 320 rows, preserve duplicates + closing_tax_10pct)
    house_df = pd.read_csv(PY_ROOT / "benchmarks" / "dev" / "house_price_dirty.csv")
    house_sub = pd.concat([house_df.iloc[:300], house_df.tail(25)], ignore_index=True)
    datasets.append({
        "id": "house_price_dirty",
        "name": "房屋价格回归脏数据 (Dev · 325×16)",
        "group": "dev",
        "taskType": "regression",
        "targetCol": "price",
        "defaultDelimiter": ",",
        "defaultHeaderRow": 0,
        "summary": "真实 house_train.csv 衍生：保留 distirct 拼写、sqm/% 单位、floor 空格大小写漂移、重尾豪宅极值与事后泄露列 closing_tax_10pct。",
        "rawCsv": house_sub.to_csv(index=False),
    })

    # H1: holdout_01_gbk_semicolon_er (preserve 2 preamble lines + semicolon + Chinese nulls + units + Chinese dates)
    h1_lines = (PY_ROOT / "benchmarks" / "holdout" / "holdout_01_gbk_semicolon_er.csv").read_text(encoding="gbk").splitlines()
    h1_sub_lines = h1_lines[:3] + h1_lines[3:283] + h1_lines[-15:]
    datasets.append({
        "id": "holdout_01_er_semicolon",
        "name": "急诊科分号前置注释表 (Holdout · 295×11)",
        "group": "holdout",
        "taskType": "classification",
        "targetCol": "critical_outcome",
        "defaultDelimiter": ",",
        "defaultHeaderRow": 0,
        "summary": "未见格式测试：2 行 # 前置说明 + 分号分隔 + 未见中文伪空值(未测/不详/缺省) + ℃/bpm/mmol/L 单位 + 中文/英文月份混排日期。",
        "rawCsv": "\n".join(h1_sub_lines) + "\n",
    })

    # H2: holdout_02_ecommerce_churn (preserve European comma decimals & Euro + v.i.p + refund leakage)
    h2_df = _sample_df(pd.read_csv(PY_ROOT / "benchmarks" / "holdout" / "holdout_02_ecommerce_churn.csv", encoding="utf-8-sig"), 300)
    datasets.append({
        "id": "holdout_02_euro_churn",
        "name": "欧洲电商客户流失表 (Holdout · 300×10)",
        "group": "holdout",
        "taskType": "classification",
        "targetCol": "churned",
        "defaultDelimiter": ",",
        "defaultHeaderRow": 0,
        "summary": "未见格式测试：欧式逗号小数+欧元 (€125,40 / 82,5%) + 类别标点漂移 (VIP/v.i.p/Vip) + MNAR 满意度 + 事后泄露列 refund_reason_after_churn。",
        "rawCsv": h2_df.to_csv(index=False),
    })

    # H3: holdout_03_sensor_predictive (preserve scientific notation + N/A (sensor off) + OFFLINE + Unix epoch)
    h3_df = pd.read_csv(PY_ROOT / "benchmarks" / "holdout" / "holdout_03_sensor_predictive.csv")
    h3_sub = pd.concat([h3_df.iloc[:285], h3_df.tail(15)], ignore_index=True)
    datasets.append({
        "id": "holdout_03_sensor_sci",
        "name": "设备传感器预警流 (Holdout · 300×8)",
        "group": "holdout",
        "taskType": "classification",
        "targetCol": "equipment_fail",
        "defaultDelimiter": ",",
        "defaultHeaderRow": 0,
        "summary": "未见格式测试：科学计数法+单位 (3.2e2 kPa / 4.5e-1 mm/s) + 长描伪空值 (N/A (sensor off)/OFFLINE/?) + Unix 时间戳 + 故障极值正信号。",
        "rawCsv": h3_sub.to_csv(index=False),
    })

    out_path = SRC_DATA / "workbench_datasets.json"
    out_path.write_text(json.dumps(datasets, ensure_ascii=False), encoding="utf-8")
    print(
        f"Synced python_eval_results.json ({eval_dst.stat().st_size} bytes) and "
        f"workbench_datasets.json ({out_path.stat().st_size} bytes, {len(datasets)} datasets)."
    )


if __name__ == "__main__":
    main()

import json
import random
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
AKI_PATH = Path(r"D:\develop\data-science\可解释的急性肾损伤预测模型\aki.xlsx")
HOUSE_PATH = Path(r"D:\develop\data-science\房屋价格\house_train.csv")
OUT_DIR = ROOT / "src" / "data"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def clean_records(df: pd.DataFrame) -> list[dict]:
    records = []
    for _, row in df.iterrows():
        item = {}
        for col in df.columns:
            val = row[col]
            if pd.isna(val):
                item[str(col)] = None
            elif isinstance(val, (np.integer, int)):
                item[str(col)] = int(val)
            elif isinstance(val, (np.floating, float)):
                item[str(col)] = round(float(val), 6)
            else:
                item[str(col)] = str(val)
        records.append(item)
    return records


def build_dirty_clinical_ops(seed: int = 42) -> dict:
    rng = random.Random(seed)
    columns = [
        " patient_id ",
        "Gender ",
        "Age (yrs)",
        "Distirct",
        "admission_date",
        "Creatinine",
        "temp_c",
        "spo2_pct",
        "systolic_bp",
        "hospital_code",
        "aki_flag",
    ]
    genders_dirty = ["Male", " male ", "MALE", "Female", "female ", " FEMALE"]
    depts = ["PICU", "NICU", "Cardiology", "Nephrology"]
    rows: list[dict] = []

    for i in range(1, 115):
        pid = f"P{1000 + i}"
        g = rng.choice(genders_dirty)
        age = round(rng.uniform(0.5, 16.5), 1)
        dept = rng.choice(depts)
        y = rng.choice([2023, 2024])
        m = rng.randint(1, 12)
        d = rng.randint(1, 28)
        fmt = rng.choice(["dash", "slash", "dot"])
        if fmt == "dash":
            dt = f"{y}-{m:02d}-{d:02d}"
        elif fmt == "slash":
            dt = f"{y}/{m}/{d}"
        else:
            dt = f"{y}.{m:02d}.{d:02d}"

        cr = round(rng.uniform(28.0, 145.0), 1)
        temp = round(rng.uniform(36.2, 39.4), 1)
        spo2 = rng.randint(88, 100)
        sbp = rng.randint(82, 138)
        aki = 1 if (cr > 105 or spo2 < 92) and rng.random() < 0.72 else 0

        # Inject realistic dirty patterns
        cr_val: object = f"{cr} mg/dL" if i % 6 == 0 else (f"{cr:,}" if cr >= 1000 else cr)
        temp_val: object = f"{temp}℃" if i % 7 == 0 else temp
        spo2_val: object = f"{spo2}%" if i % 5 == 0 else spo2
        sbp_val: object = f"{sbp:,}" if i % 15 == 0 else sbp
        age_val: object = age

        if i in (8, 29, 64, 93):
            cr_val = rng.choice(["NA", "N/A", "-", "?"])
        if i in (14, 41, 77):
            age_val = rng.choice(["", "null", None])
        if i in (19, 53, 88):
            temp_val = rng.choice(["N/A", "-"])
        if i == 22:
            age_val = 195.0
        if i == 47:
            cr_val = -4.2
        if i == 71:
            sbp_val = 420

        rows.append(
            {
                " patient_id ": pid,
                "Gender ": g,
                "Age (yrs)": age_val,
                "Distirct": f" {dept} " if i % 4 == 0 else dept,
                "admission_date": dt,
                "Creatinine": cr_val,
                "temp_c": temp_val,
                "spo2_pct": spo2_val,
                "systolic_bp": sbp_val,
                "hospital_code": "H01",
                "aki_flag": aki,
            }
        )

    # Inject 6 exact duplicate rows
    for dup_idx in [3, 12, 25, 38, 51, 67]:
        rows.append(dict(rows[dup_idx]))

    return {
        "id": "dirty_ops",
        "name": "多缺陷临床检验脏数据 (Dirty Clinical, 120×11)",
        "domain": "综合清洗实战 · 8类真实缺陷",
        "description": "模拟杂乱表头、首尾空格、大小写混杂、伪缺失占位(NA/-/?)、带单位数值(mg/dL/℃/%)、混合日期、重复行、常数列与极端离群值。",
        "columns": columns,
        "rows": rows,
    }


def main() -> None:
    dirty_payload = build_dirty_clinical_ops()
    (OUT_DIR / "dirty_clinical_ops.json").write_text(
        json.dumps(dirty_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    house_full = pd.read_csv(HOUSE_PATH)
    # Include all rows with missing values + first 480 rows so real missing cells are guaranteed present
    missing_mask = house_full.isna().any(axis=1)
    house_subset = pd.concat(
        [house_full[missing_mask], house_full[~missing_mask].head(493)],
        ignore_index=True,
    ).sort_values("id").reset_index(drop=True)
    house_payload = {
        "id": "house",
        "name": "城市房屋价格数据集 (House Price, 500×13)",
        "domain": "商业表格 · 真实缺失/错拼表头/日期",
        "description": "保留真实缺失单元格（green_rate/crime_rate）、错拼列名 distirct、非标准日期 built_date、主键 id 与房价离群值。",
        "columns": [str(c) for c in house_subset.columns],
        "rows": clean_records(house_subset),
    }
    (OUT_DIR / "house_dataset.json").write_text(
        json.dumps(house_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    aki_df = pd.read_excel(AKI_PATH)
    aki_payload = {
        "id": "aki",
        "name": "儿童 AKI 临床队列 (Task 1 Cohort, 256×47)",
        "domain": "任务一联动 · 队列审计与连续指标截尾",
        "description": "任务一使用的脱敏儿童急性肾损伤队列（256例×47列），适合展示高完整度队列的质量认证与连续指标 IQR 异常诊断。",
        "columns": [str(c) for c in aki_df.columns],
        "rows": clean_records(aki_df),
    }
    (OUT_DIR / "aki_dataset.json").write_text(
        json.dumps(aki_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(
        f"Exported dirty_ops={len(dirty_payload['rows'])}x{len(dirty_payload['columns'])}, "
        f"house={house_subset.shape}, aki={aki_df.shape}"
    )


if __name__ == "__main__":
    main()

import json
from pathlib import Path
import pandas as pd
import numpy as np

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


def main() -> None:
    aki_df = pd.read_excel(AKI_PATH)
    aki_payload = {
        "id": "aki",
        "name": "儿童急性肾损伤队列 (AKI Clinical)",
        "domain": "临床医学 · 二分类预测",
        "description": "脱敏后重症患儿急性肾损伤队列（256例 × 47列，含26个二值临床特征、20个连续生理指标与二分类结局 y）。",
        "defaultTarget": "y",
        "taskType": "classification",
        "columns": [str(c) for c in aki_df.columns],
        "rows": clean_records(aki_df),
    }
    (OUT_DIR / "aki_dataset.json").write_text(
        json.dumps(aki_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    house_df = pd.read_csv(HOUSE_PATH).head(400)
    house_payload = {
        "id": "house",
        "name": "城市房屋价格数据集 (House Price)",
        "domain": "商业分析 · 回归建模",
        "description": "包含真实缺失值、日期字段、错拼列名与极端值的房屋交易样本子集（400行 × 13列），适合展示数据清洗、EDA与房价回归建模。",
        "defaultTarget": "price",
        "taskType": "regression",
        "columns": [str(c) for c in house_df.columns],
        "rows": clean_records(house_df),
    }
    (OUT_DIR / "house_dataset.json").write_text(
        json.dumps(house_payload, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )

    print(f"Exported AKI: {aki_df.shape}, House: {house_df.shape}")


if __name__ == "__main__":
    main()

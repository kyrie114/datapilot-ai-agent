# ================================================================
# CleanPilot AI 自动生成的数据清洗 Python 脚本
# 数据集：多缺陷临床检验脏数据 (Dirty Clinical, 120×11)
# 清洗步骤数：8
# ================================================================
import numpy as np
import pandas as pd

# 请将 input_data.csv 替换为您的本地数据路径
df = pd.read_csv("input_data.csv")

# 1. 规范化字段表头与常见拼写修正
rename_map = {" patient_id ": "patient_id", "Gender ": "gender", "Age (yrs)": "age_yrs", "Distirct": "district", "Creatinine": "creatinine"}
df = df.rename(columns=rename_map)

# 2. 清理文本空格、统一类别大小写并转换伪缺失占位符为 NaN
pseudo_nulls = ["", "NA", "N/A", "na", "null", "NULL", "-", "--", "?"]
for col in df.select_dtypes(include="object").columns:
    df[col] = df[col].astype(str).str.strip().replace(pseudo_nulls, np.nan)

# 3. 剥离单位后缀与千分位逗号并转为浮点型
for col in ["spo2_pct","creatinine","temp_c"]:
    df[col] = pd.to_numeric(df[col].astype(str).str.replace(",", "", regex=False).str.extract(r"([+-]?\d+\.?\d*)")[0], errors="coerce")

# 4. 统一混合日期格式为标准 YYYY-MM-DD
for col in ["admission_date"]:
    df[col] = pd.to_datetime(df[col].astype(str).str.replace(r"[/.]", "-", regex=True), errors="coerce").dt.strftime("%Y-%m-%d")

# 5. 剔除整行完全重复的记录
df = df.drop_duplicates().reset_index(drop=True)

# 6. 删除零方差常数列/指定标识列
df = df.drop(columns=["hospital_code"])

# 7. 按列类型自动填补缺失值（连续列=median，类别列=mode）
for col in ["age_yrs","creatinine","temp_c"]:
    if pd.api.types.is_numeric_dtype(df[col]):
        df[col] = df[col].fillna(df[col].median())
    else:
        df[col] = df[col].fillna(df[col].mode().iloc[0])

# 8. 连续特征 1.5×IQR 截尾与非法负值修正
for col in ["age_yrs","creatinine","systolic_bp"]:
    q1, q3 = df[col].quantile([0.25, 0.75])
    iqr = q3 - q1
    lo, hi = max(0.0, q1 - 1.5 * iqr), q3 + 1.5 * iqr
    df.loc[df[col] < 0, col] = df[col].median()
    df[col] = df[col].clip(lower=lo, upper=hi)

# 导出清洗完成后的规范数据表
df.to_csv("cleaned_output.csv", index=False, encoding="utf-8-sig")
print("清洗完成，最终规模:", df.shape)
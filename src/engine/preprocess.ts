import { mean, median, quantile, std, toNumeric } from './math';
import type {
  AuditReport,
  CellValue,
  ColumnProfile,
  DataRow,
  InferredColumnType,
  PreprocessConfig,
  PreprocessResult,
} from './types';

function isMissingCell(val: CellValue): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'number') return !Number.isFinite(val);
  const s = String(val).trim();
  return s === '' || s.toLowerCase() === 'na' || s.toLowerCase() === 'nan' || s.toLowerCase() === 'null';
}

function isDateLikeString(s: string): boolean {
  return /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s.trim());
}

export function auditDataset(rows: DataRow[], columns: string[]): AuditReport {
  const rowCount = rows.length;
  const columnCount = columns.length;

  const rowSigSet = new Set<string>();
  let duplicateRowCount = 0;
  for (const r of rows) {
    const sig = columns.map((c) => String(r[c] ?? '')).join('\u0001');
    if (rowSigSet.has(sig)) duplicateRowCount++;
    else rowSigSet.add(sig);
  }

  let totalMissingCells = 0;
  const profiles: ColumnProfile[] = [];
  const constantColumns: string[] = [];
  const idLikeColumns: string[] = [];
  const numericColumns: string[] = [];
  const binaryColumns: string[] = [];
  const categoricalColumns: string[] = [];

  for (const col of columns) {
    let missingCount = 0;
    const rawNonMissing: string[] = [];
    const numValues: number[] = [];
    const freqMap = new Map<string, number>();

    for (const r of rows) {
      const val = r[col];
      if (isMissingCell(val)) {
        missingCount++;
        continue;
      }
      const str = String(val).trim();
      rawNonMissing.push(str);
      freqMap.set(str, (freqMap.get(str) ?? 0) + 1);
      const n = toNumeric(val);
      if (n !== null) numValues.push(n);
    }

    totalMissingCells += missingCount;
    const uniqueCount = freqMap.size;
    const missingRate = rowCount > 0 ? missingCount / rowCount : 0;

    let inferredType: InferredColumnType = 'categorical';
    const numericRatio = rawNonMissing.length > 0 ? numValues.length / rawNonMissing.length : 0;
    const lowerName = col.toLowerCase();
    const isNamedId = lowerName === 'id' || lowerName.endsWith('_id') || lowerName === 'patient_id';

    if (uniqueCount <= 1) {
      inferredType = 'constant';
      constantColumns.push(col);
    } else if (
      rawNonMissing.length > 0 &&
      rawNonMissing.slice(0, 20).filter(isDateLikeString).length >= Math.min(5, rawNonMissing.length * 0.7)
    ) {
      inferredType = 'date';
      categoricalColumns.push(col);
    } else if (isNamedId && uniqueCount >= Math.max(10, Math.floor(rawNonMissing.length * 0.85))) {
      inferredType = 'id';
      idLikeColumns.push(col);
    } else if (numericRatio >= 0.92 && numValues.length > 0) {
      const uniqNums = new Set(numValues);
      if (uniqNums.size === 2) {
        inferredType = 'binary';
        binaryColumns.push(col);
      } else if (
        uniqNums.size === rawNonMissing.length &&
        rawNonMissing.length >= 25 &&
        numValues.every((v) => Number.isInteger(v)) &&
        isNamedId
      ) {
        inferredType = 'id';
        idLikeColumns.push(col);
      } else {
        inferredType = 'continuous';
        numericColumns.push(col);
      }
    } else {
      if (uniqueCount === 2) {
        inferredType = 'binary';
        binaryColumns.push(col);
      } else {
        inferredType = 'categorical';
        categoricalColumns.push(col);
      }
    }

    let outlierCount = 0;
    let m: number | undefined;
    let s: number | undefined;
    let med: number | undefined;
    let q25: number | undefined;
    let q75: number | undefined;
    let minVal: number | undefined;
    let maxVal: number | undefined;

    if ((inferredType === 'continuous' || inferredType === 'binary') && numValues.length > 0) {
      const sorted = numValues.slice().sort((a, b) => a - b);
      m = mean(numValues);
      s = std(numValues);
      med = median(numValues);
      q25 = quantile(sorted, 0.25);
      q75 = quantile(sorted, 0.75);
      minVal = sorted[0];
      maxVal = sorted[sorted.length - 1];
      if (inferredType === 'continuous') {
        const iqr = q75 - q25;
        if (iqr > 1e-12) {
          const lo = q25 - 1.5 * iqr;
          const hi = q75 + 1.5 * iqr;
          for (const v of numValues) {
            if (v < lo || v > hi) outlierCount++;
          }
        }
      }
    }

    const topCategories = Array.from(freqMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([value, count]) => ({ value, count }));

    profiles.push({
      name: col,
      inferredType,
      missingCount,
      missingRate,
      uniqueCount,
      outlierCount,
      mean: m,
      std: s,
      median: med,
      q25,
      q75,
      min: minVal,
      max: maxVal,
      topCategories,
      sampleValues: rawNonMissing.slice(0, 3),
    });
  }

  const totalCells = Math.max(1, rowCount * columnCount);
  return {
    rowCount,
    columnCount,
    duplicateRowCount,
    totalMissingCells,
    missingRatePct: (totalMissingCells / totalCells) * 100,
    constantColumns,
    idLikeColumns,
    numericColumns,
    binaryColumns,
    categoricalColumns,
    profiles,
  };
}

export function runPreprocessing(
  rows: DataRow[],
  columns: string[],
  config: PreprocessConfig
): PreprocessResult {
  const beforeAudit = auditDataset(rows, columns);
  const actionsLog: string[] = [];
  let workingRows: DataRow[] = rows.map((r) => ({ ...r }));
  let workingCols = columns.slice();

  // 1. Drop duplicates
  if (config.dropDuplicates && beforeAudit.duplicateRowCount > 0) {
    const seen = new Set<string>();
    const deduped: DataRow[] = [];
    for (const r of workingRows) {
      const sig = workingCols.map((c) => String(r[c] ?? '')).join('\u0001');
      if (!seen.has(sig)) {
        seen.add(sig);
        deduped.push(r);
      }
    }
    const removed = workingRows.length - deduped.length;
    workingRows = deduped;
    actionsLog.push(`去重处理：剔除 ${removed} 条完全重复记录，剩余 ${workingRows.length} 行。`);
  } else {
    actionsLog.push(`重复行审计：共 ${beforeAudit.duplicateRowCount} 条重复行${config.dropDuplicates ? '（无需剔除）' : '（已保留）'}。`);
  }

  // 2. Drop ID and constant columns (never drop targetCol)
  if (config.dropIdAndConstant) {
    const toDrop = new Set<string>([
      ...beforeAudit.constantColumns,
      ...beforeAudit.idLikeColumns,
    ]);
    toDrop.delete(config.targetCol);
    if (toDrop.size > 0) {
      workingCols = workingCols.filter((c) => !toDrop.has(c));
      workingRows = workingRows.map((r) => {
        const nr: DataRow = {};
        for (const c of workingCols) nr[c] = r[c];
        return nr;
      });
      actionsLog.push(`冗余字段清理：移除标识/常数列 [${Array.from(toDrop).join(', ')}]。`);
    } else {
      actionsLog.push(`冗余字段审计：未发现需剔除的常数列或主键 ID 列。`);
    }
  }

  // 3. Date columns -> extract numeric year if date-like
  const midAudit = auditDataset(workingRows, workingCols);
  for (const prof of midAudit.profiles) {
    if (prof.name !== config.targetCol && prof.inferredType === 'date') {
      const yearCol = `${prof.name}_year`;
      if (!workingCols.includes(yearCol)) {
        workingCols = workingCols.map((c) => (c === prof.name ? yearCol : c));
        workingRows = workingRows.map((r) => {
          const raw = r[prof.name];
          let yr: number | null = null;
          if (!isMissingCell(raw)) {
            const m = String(raw).trim().match(/^(\d{4})/);
            if (m) yr = Number(m[1]);
          }
          const nr: DataRow = {};
          for (const c of workingCols) {
            nr[c] = c === yearCol ? yr : r[c];
          }
          return nr;
        });
        actionsLog.push(`日期特征提取：将日期字段「${prof.name}」规范化解析为数值年份「${yearCol}」。`);
      }
    }
  }

  // 4. Handle missing values
  if (config.imputeMethod === 'drop_rows') {
    const beforeN = workingRows.length;
    workingRows = workingRows.filter((r) => workingCols.every((c) => !isMissingCell(r[c])));
    actionsLog.push(`缺失值删除：移除含缺失单元格的 ${beforeN - workingRows.length} 行，保留 ${workingRows.length} 行完整样本。`);
  } else {
    let imputedTotal = 0;
    const postDateAudit = auditDataset(workingRows, workingCols);
    for (const prof of postDateAudit.profiles) {
      if (prof.missingCount === 0) continue;
      if (prof.inferredType === 'continuous' || prof.inferredType === 'binary') {
        const nums = workingRows
          .map((r) => toNumeric(r[prof.name]))
          .filter((v): v is number => v !== null);
        if (nums.length === 0) continue;
        const fillVal =
          config.imputeMethod === 'mean'
            ? Number(mean(nums).toFixed(4))
            : Number(median(nums).toFixed(4));
        for (const r of workingRows) {
          if (isMissingCell(r[prof.name])) {
            r[prof.name] = fillVal;
            imputedTotal++;
          }
        }
        actionsLog.push(
          `数值填补 [${prof.name}]：以${config.imputeMethod === 'mean' ? '均值' : '中位数'} ${fillVal} 填补 ${prof.missingCount} 处缺失。`
        );
      } else {
        const modeVal = prof.topCategories?.[0]?.value ?? 'UNKNOWN';
        for (const r of workingRows) {
          if (isMissingCell(r[prof.name])) {
            r[prof.name] = modeVal;
            imputedTotal++;
          }
        }
        actionsLog.push(`类别填补 [${prof.name}]：以众数 "${modeVal}" 填补 ${prof.missingCount} 处缺失。`);
      }
    }
    if (imputedTotal === 0) {
      actionsLog.push('缺失值审计：全表缺失单元格为 0，无需额外填补。');
    }
  }

  // 5. Encode categorical features to numeric codes (except target if string)
  if (config.encodeCategoricals) {
    const curAudit = auditDataset(workingRows, workingCols);
    let encodedCount = 0;
    for (const prof of curAudit.profiles) {
      if (prof.name === config.targetCol) continue;
      const nonNull = workingRows.map((r) => r[prof.name]).filter((v) => !isMissingCell(v));
      const numericOk = nonNull.every((v) => toNumeric(v) !== null);
      if (!numericOk) {
        const levels = Array.from(new Set(nonNull.map((v) => String(v).trim()))).sort();
        const map = new Map<string, number>();
        levels.forEach((lv, idx) => map.set(lv, idx));
        for (const r of workingRows) {
          const s = String(r[prof.name] ?? '').trim();
          r[prof.name] = map.get(s) ?? 0;
        }
        encodedCount++;
        actionsLog.push(`类别编码 [${prof.name}]：映射 ${levels.length} 个离散类别为有序整数编码。`);
      }
    }
    if (encodedCount === 0) {
      actionsLog.push('类别编码检查：所有特征列均为规范数值或二值编码。');
    }
  }

  // 6. IQR Winsorize clipping for continuous columns (excluding target & binary)
  if (config.winsorizeIqr) {
    const curAudit = auditDataset(workingRows, workingCols);
    let clippedCols = 0;
    for (const prof of curAudit.profiles) {
      if (prof.name === config.targetCol || prof.inferredType !== 'continuous') continue;
      if (prof.q25 === undefined || prof.q75 === undefined) continue;
      const iqr = prof.q75 - prof.q25;
      if (iqr <= 1e-12) continue;
      const lo = prof.q25 - 1.5 * iqr;
      const hi = prof.q75 + 1.5 * iqr;
      let hit = 0;
      for (const r of workingRows) {
        const v = toNumeric(r[prof.name]);
        if (v !== null) {
          if (v < lo) {
            r[prof.name] = Number(lo.toFixed(4));
            hit++;
          } else if (v > hi) {
            r[prof.name] = Number(hi.toFixed(4));
            hit++;
          }
        }
      }
      if (hit > 0) {
        clippedCols++;
        actionsLog.push(`IQR 截尾 [${prof.name}]：将 ${hit} 个越界极端值温和收拢至 [${lo.toFixed(2)}, ${hi.toFixed(2)}]。`);
      }
    }
    if (clippedCols === 0) {
      actionsLog.push('异常值截尾：未发现超出 1.5×IQR 边界的极端离群值。');
    }
  }

  // 7. Optional Z-score preview note (actual modeling scales strictly inside train folds to prevent leakage)
  if (config.scalePreview) {
    actionsLog.push('防泄漏规范提示：为杜绝数据泄漏，Z-score 标准化将在 7:3 分层划分及交叉验证折内独立拟合。');
  }

  const afterAudit = auditDataset(workingRows, workingCols);
  const csvLines = [
    workingCols.join(','),
    ...workingRows.map((r) =>
      workingCols
        .map((c) => {
          const val = r[c];
          if (val === null || val === undefined) return '';
          const s = String(val);
          return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(',')
    ),
  ];

  return {
    config,
    beforeAudit,
    afterAudit,
    cleanedColumns: workingCols,
    cleanedRows: workingRows,
    actionsLog,
    csvExport: csvLines.join('\n'),
  };
}

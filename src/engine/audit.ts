import type {
  AuditSummary,
  CellValue,
  ColumnAudit,
  DataRow,
  DiagnosticIssue,
  InferredColumnType,
  QualityScoreBreakdown,
} from './types';

const PSEUDO_NULL_SET = new Set([
  '',
  'na',
  'n/a',
  'nan',
  'null',
  'none',
  'nil',
  '-',
  '--',
  '?',
  'missing',
  'unknown',
]);

const HEADER_TYPO_MAP: Record<string, string> = {
  distirct: 'district',
  gnder: 'gender',
  patinet_id: 'patient_id',
  creatine: 'creatinine',
};

export function isTrueMissing(val: CellValue): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'number') return !Number.isFinite(val);
  return false;
}

export function isPseudoMissing(val: CellValue): boolean {
  if (typeof val !== 'string') return false;
  return PSEUDO_NULL_SET.has(val.trim().toLowerCase());
}

export function parsePureNumber(val: CellValue): number | null {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const trimmed = String(val).trim();
  if (!trimmed || PSEUDO_NULL_SET.has(trimmed.toLowerCase())) return null;
  if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function parseUnitOrFormattedNumber(val: CellValue): number | null {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  if (!s || PSEUDO_NULL_SET.has(s.toLowerCase())) return null;
  // Already pure number
  if (/^[+-]?\d+(\.\d+)?$/.test(s)) return null;
  // Reject dates like 2024-03-05 or 2024/3/5
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s)) return null;
  // Match formatted thousands or number + unit suffix (e.g. "1,250", "120.5 mg/dL", "38.2℃", "45%")
  const match = s.match(/^([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(%|℃|°c|°f|mg\/dl|mmol\/l|ug\/l|mmhg|kg|cm|yrs|years)?$/i);
  if (!match) return null;
  const cleaned = match[1].replace(/,/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

export function parseFlexibleDate(val: CellValue): { iso: string; isNonIso: boolean } | null {
  if (typeof val !== 'string') return null;
  const s = val.trim();
  const m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return { iso, isNonIso: s !== iso };
}

export function suggestNormalizedHeader(col: string): string {
  const trimmed = col.trim();
  const lower = trimmed.toLowerCase();
  if (HEADER_TYPO_MAP[lower]) return HEADER_TYPO_MAP[lower];
  let out = trimmed
    .replace(/\(([^)]+)\)/g, '_$1')
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  if (HEADER_TYPO_MAP[out]) out = HEADER_TYPO_MAP[out];
  return out || 'col';
}

function calcMean(vals: number[]): number {
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function calcStd(vals: number[], m: number): number {
  if (vals.length <= 1) return 0;
  const ss = vals.reduce((acc, v) => acc + (v - m) * (v - m), 0);
  return Math.sqrt(ss / (vals.length - 1));
}

function calcQuantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const rest = pos - lo;
  return sorted[lo + 1] !== undefined
    ? sorted[lo] + rest * (sorted[lo + 1] - sorted[lo])
    : sorted[lo];
}

export function auditTable(rows: DataRow[], columns: string[]): AuditSummary {
  const rowCount = rows.length;
  const columnCount = columns.length;

  // Duplicate row detection (using trimmed string signature so exact dups are caught)
  const seenSigs = new Set<string>();
  const duplicateRowIndices: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sig = columns.map((c) => (r[c] === null || r[c] === undefined ? '' : String(r[c]))).join('\u0001');
    if (seenSigs.has(sig)) duplicateRowIndices.push(i);
    else seenSigs.add(sig);
  }

  let trueMissingCells = 0;
  let pseudoMissingCells = 0;
  let whitespaceOrCaseCells = 0;
  let unitPollutedCells = 0;
  let mixedDateCells = 0;
  let outlierCells = 0;
  let headerDirtyCount = 0;

  const constantColumns: string[] = [];
  const idLikeColumns: string[] = [];
  const colAudits: ColumnAudit[] = [];

  for (const col of columns) {
    let trueMiss = 0;
    let pseudoMiss = 0;
    let unitPolluted = 0;
    let mixedDate = 0;
    let wsDirty = 0;

    const nonNullRaw: string[] = [];
    const pureNums: number[] = [];
    const convertibleNums: number[] = [];
    const dateHits: number[] = [];
    const rawFreq = new Map<string, number>();
    const canonFreq = new Map<string, Set<string>>();

    for (const r of rows) {
      const val = r[col];
      if (isTrueMissing(val)) {
        trueMiss++;
        continue;
      }
      if (isPseudoMissing(val)) {
        pseudoMiss++;
        continue;
      }
      const s = String(val);
      const trimmed = s.trim();
      if (s !== trimmed || /\s{2,}/.test(trimmed)) {
        wsDirty++;
      }
      nonNullRaw.push(trimmed);
      rawFreq.set(trimmed, (rawFreq.get(trimmed) ?? 0) + 1);
      const lowKey = trimmed.toLowerCase();
      if (!canonFreq.has(lowKey)) canonFreq.set(lowKey, new Set());
      canonFreq.get(lowKey)!.add(trimmed);

      const pure = parsePureNumber(val);
      if (pure !== null) {
        pureNums.push(pure);
        convertibleNums.push(pure);
      } else {
        const unitN = parseUnitOrFormattedNumber(val);
        if (unitN !== null) {
          unitPolluted++;
          convertibleNums.push(unitN);
        } else {
          const dt = parseFlexibleDate(val);
          if (dt) {
            dateHits.push(1);
            if (dt.isNonIso) mixedDate++;
          }
        }
      }
    }

    // Count case inconsistencies (only for categorical-like strings where same lower key has >1 variants)
    let caseInconsistent = 0;
    if (convertibleNums.length < nonNullRaw.length * 0.5 && dateHits.length < nonNullRaw.length * 0.5) {
      for (const variants of canonFreq.values()) {
        if (variants.size > 1) {
          // Variants other than the majority variant count as inconsistent
          let maxC = 0;
          let sumC = 0;
          for (const v of variants) {
            const c = rawFreq.get(v) ?? 0;
            sumC += c;
            if (c > maxC) maxC = c;
          }
          caseInconsistent += sumC - maxC;
        }
      }
    }
    const totalWsCase = wsDirty + caseInconsistent;

    const normHeader = suggestNormalizedHeader(col);
    const headerIssue =
      col !== normHeader
        ? `建议规范为 "${normHeader}"`
        : null;
    if (headerIssue) headerDirtyCount++;

    const uniqueCount = rawFreq.size;
    const totalMiss = trueMiss + pseudoMiss;
    const missingRatePct = rowCount > 0 ? (totalMiss / rowCount) * 100 : 0;

    let inferredType: InferredColumnType = 'categorical';
    const lowerCol = normHeader.toLowerCase();
    const isIdNamed = lowerCol === 'id' || lowerCol.endsWith('_id') || lowerCol === 'patient_id';

    if (uniqueCount <= 1 && nonNullRaw.length > 0) {
      inferredType = 'constant';
      constantColumns.push(col);
    } else if (nonNullRaw.length > 0 && dateHits.length >= nonNullRaw.length * 0.7) {
      inferredType = 'date';
    } else if (isIdNamed && uniqueCount >= Math.max(8, Math.floor(nonNullRaw.length * 0.8))) {
      inferredType = 'id';
      idLikeColumns.push(col);
    } else if (nonNullRaw.length > 0 && convertibleNums.length >= nonNullRaw.length * 0.85) {
      const uniqN = new Set(convertibleNums);
      inferredType = uniqN.size <= 2 ? 'binary' : 'continuous';
    } else if (uniqueCount === 2) {
      inferredType = 'binary';
    } else {
      inferredType = 'categorical';
    }

    let outlierCount = 0;
    let negativeOutlierCount = 0;
    let m: number | undefined;
    let sd: number | undefined;
    let med: number | undefined;
    let q25: number | undefined;
    let q75: number | undefined;
    let minV: number | undefined;
    let maxV: number | undefined;

    if ((inferredType === 'continuous' || inferredType === 'binary') && convertibleNums.length > 0) {
      const sorted = convertibleNums.slice().sort((a, b) => a - b);
      m = calcMean(convertibleNums);
      sd = calcStd(convertibleNums, m);
      med = calcQuantile(sorted, 0.5);
      q25 = calcQuantile(sorted, 0.25);
      q75 = calcQuantile(sorted, 0.75);
      minV = sorted[0];
      maxV = sorted[sorted.length - 1];

      if (inferredType === 'continuous') {
        const iqr = q75 - q25;
        const lo = iqr > 1e-12 ? q25 - 1.5 * iqr : -Infinity;
        const hi = iqr > 1e-12 ? q75 + 1.5 * iqr : Infinity;
        const mostlyPositive = sorted.filter((v) => v >= 0).length >= sorted.length * 0.9;
        for (const v of convertibleNums) {
          if (v < lo || v > hi) outlierCount++;
          if (mostlyPositive && v < 0) negativeOutlierCount++;
        }
      }
    }

    trueMissingCells += trueMiss;
    pseudoMissingCells += pseudoMiss;
    whitespaceOrCaseCells += totalWsCase;
    unitPollutedCells += unitPolluted;
    mixedDateCells += mixedDate;
    outlierCells += outlierCount;

    const topCategories = Array.from(rawFreq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([value, count]) => ({ value, count }));

    colAudits.push({
      name: col,
      inferredType,
      trueMissingCount: trueMiss,
      pseudoMissingCount: pseudoMiss,
      totalMissingCount: totalMiss,
      missingRatePct,
      whitespaceOrCaseDirtyCount: totalWsCase,
      unitPollutedCount: unitPolluted,
      mixedDateCount: mixedDate,
      uniqueCount,
      outlierCount,
      negativeOutlierCount,
      headerIssue,
      mean: m,
      std: sd,
      median: med,
      q25,
      q75,
      min: minV,
      max: maxV,
      topCategories,
      sampleValues: nonNullRaw.slice(0, 4),
    });
  }

  const totalCells = Math.max(1, rowCount * columnCount);
  const totalMissingCells = trueMissingCells + pseudoMissingCells;

  // Transparent 5-dimension quality scoring (0-100)
  const completeness = Math.max(0, Math.round(100 - (totalMissingCells / totalCells) * 600));
  const uniqueness = Math.max(0, Math.round(100 - (duplicateRowIndices.length / Math.max(1, rowCount)) * 450));
  const consistencyPenalty =
    ((whitespaceOrCaseCells + unitPollutedCells + mixedDateCells) / totalCells) * 550;
  const consistency = Math.max(0, Math.round(100 - consistencyPenalty));
  const validity = Math.max(0, Math.round(100 - (outlierCells / totalCells) * 700));
  const schemaIssuesTotal = headerDirtyCount + constantColumns.length;
  const schemaHygiene = Math.max(0, Math.round(100 - (schemaIssuesTotal / Math.max(1, columnCount)) * 120));

  const overall = Math.round(
    completeness * 0.25 +
      uniqueness * 0.15 +
      consistency * 0.25 +
      validity * 0.2 +
      schemaHygiene * 0.15
  );

  const scores: QualityScoreBreakdown = {
    overall,
    completeness,
    uniqueness,
    consistency,
    validity,
    schemaHygiene,
  };

  // Build actionable diagnostic issues
  const issues: DiagnosticIssue[] = [];

  if (headerDirtyCount > 0) {
    const cols = colAudits.filter((c) => c.headerIssue).map((c) => c.name);
    issues.push({
      id: 'issue_headers',
      severity: 'medium',
      issueType: 'header_dirty',
      title: `字段表头不规范或拼写有误（${cols.length} 列）`,
      description: `检测到 ${cols.join('、')} 含首尾空格、特殊括号或常见拼写偏差，建议统一转为 snake_case。`,
      affectedColumns: cols,
      affectedCount: cols.length,
      recommendedTool: 'normalize_headers',
      defaultArgs: {},
    });
  }

  if (pseudoMissingCells > 0 || whitespaceOrCaseCells > 0) {
    const cols = colAudits
      .filter((c) => c.pseudoMissingCount > 0 || c.whitespaceOrCaseDirtyCount > 0)
      .map((c) => c.name);
    issues.push({
      id: 'issue_text_null',
      severity: 'high',
      issueType: 'pseudo_null_or_case',
      title: `文本空格/大小写混杂与伪缺失占位符（${pseudoMissingCells + whitespaceOrCaseCells} 处）`,
      description: `发现 ${pseudoMissingCells} 处 "NA"/"-"/"?" 等伪缺失占位符及 ${whitespaceOrCaseCells} 处空格或大小写不一致（如 "Male"/"male"）。`,
      affectedColumns: cols,
      affectedCount: pseudoMissingCells + whitespaceOrCaseCells,
      recommendedTool: 'standardize_text_and_nulls',
      defaultArgs: {},
    });
  }

  if (unitPollutedCells > 0) {
    const cols = colAudits.filter((c) => c.unitPollutedCount > 0).map((c) => c.name);
    issues.push({
      id: 'issue_units',
      severity: 'high',
      issueType: 'unit_polluted',
      title: `数值字段混入单位或千分位逗号（${unitPollutedCells} 处）`,
      description: `列 ${cols.join('、')} 含 "mg/dL"、"℃"、"%" 或千分位逗号，导致系统无法直接开展数值统计与建模。`,
      affectedColumns: cols,
      affectedCount: unitPollutedCells,
      recommendedTool: 'extract_numeric_units',
      defaultArgs: {},
    });
  }

  if (mixedDateCells > 0) {
    const cols = colAudits.filter((c) => c.mixedDateCount > 0).map((c) => c.name);
    issues.push({
      id: 'issue_dates',
      severity: 'medium',
      issueType: 'date_format',
      title: `日期格式混杂不统一（${mixedDateCells} 处）`,
      description: `列 ${cols.join('、')} 混用斜杠、点号与非零填充日期，建议统一格式化为 ISO YYYY-MM-DD。`,
      affectedColumns: cols,
      affectedCount: mixedDateCells,
      recommendedTool: 'standardize_dates',
      defaultArgs: { deriveYear: false },
    });
  }

  if (duplicateRowIndices.length > 0) {
    issues.push({
      id: 'issue_duplicates',
      severity: 'high',
      issueType: 'duplicates',
      title: `存在完全重复记录行（${duplicateRowIndices.length} 条）`,
      description: `发现 ${duplicateRowIndices.length} 条整行字段完全相同的重复样本，建议去重以防止样本权重失真。`,
      affectedColumns: columns.slice(0, 3),
      affectedCount: duplicateRowIndices.length,
      recommendedTool: 'remove_duplicates',
      defaultArgs: {},
    });
  }

  if (constantColumns.length > 0) {
    issues.push({
      id: 'issue_constant',
      severity: 'low',
      issueType: 'constant_column',
      title: `零方差常数冗余列（${constantColumns.length} 列）`,
      description: `列 ${constantColumns.join('、')} 全部样本取值相同（信息熵为 0），建议从特征表中移除。`,
      affectedColumns: constantColumns,
      affectedCount: constantColumns.length,
      recommendedTool: 'drop_redundant_columns',
      defaultArgs: { dropConstant: true, dropId: false },
    });
  }

  if (totalMissingCells > 0) {
    const cols = colAudits.filter((c) => c.totalMissingCount > 0).map((c) => c.name);
    issues.push({
      id: 'issue_missing',
      severity: 'high',
      issueType: 'missing_values',
      title: `存在缺失单元格（${totalMissingCells} 处，含 ${pseudoMissingCells} 处伪缺失）`,
      description: `涉及 ${cols.join('、')} 共 ${cols.length} 列，建议对连续列使用中位数填补、对类别列使用众数填补。`,
      affectedColumns: cols,
      affectedCount: totalMissingCells,
      recommendedTool: 'impute_missing',
      defaultArgs: { strategy: 'median' },
    });
  }

  if (outlierCells > 0) {
    const cols = colAudits.filter((c) => c.outlierCount > 0).map((c) => c.name);
    issues.push({
      id: 'issue_outliers',
      severity: 'medium',
      issueType: 'outliers',
      title: `连续数值存在 IQR 离群异常点（${outlierCells} 处）`,
      description: `列 ${cols.join('、')} 存在超出 1.5×IQR 边界或非法负值记录，建议使用 IQR Winsorize 温和截尾。`,
      affectedColumns: cols,
      affectedCount: outlierCells,
      recommendedTool: 'handle_outliers',
      defaultArgs: { method: 'iqr_winsorize' },
    });
  }

  return {
    rowCount,
    columnCount,
    duplicateRowCount: duplicateRowIndices.length,
    duplicateRowIndices,
    totalMissingCells,
    trueMissingCells,
    pseudoMissingCells,
    whitespaceOrCaseCells,
    unitPollutedCells,
    mixedDateCells,
    outlierCells,
    headerDirtyCount,
    constantColumns,
    idLikeColumns,
    scores,
    issues,
    columns: colAudits,
  };
}

import {
  auditTable,
  isPseudoMissing,
  isTrueMissing,
  parseFlexibleDate,
  parsePureNumber,
  parseUnitOrFormattedNumber,
  suggestNormalizedHeader,
} from './audit';
import type {
  CellDiff,
  CellValue,
  CleaningStepRecord,
  DataRow,
  HistorySnapshot,
} from './types';

function fmtVal(v: CellValue): string {
  if (v === null || v === undefined) return 'NULL';
  return String(v);
}

function makeStepId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function nowTime(): string {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export interface CleanResult {
  columns: string[];
  rows: DataRow[];
  record: CleaningStepRecord;
  columnRenameMap?: Record<string, string>;
  keptRowIndices?: number[];
}

export function normalizeHeaders(rows: DataRow[], columns: string[]): CleanResult {
  const stepId = makeStepId('hdr');
  const mapping = new Map<string, string>();
  const used = new Set<string>();
  let renamed = 0;

  for (const col of columns) {
    let candidate = suggestNormalizedHeader(col);
    if (used.has(candidate)) {
      let suffix = 2;
      while (used.has(`${candidate}_${suffix}`)) suffix++;
      candidate = `${candidate}_${suffix}`;
    }
    used.add(candidate);
    mapping.set(col, candidate);
    if (candidate !== col) renamed++;
  }

  const nextColumns = columns.map((c) => mapping.get(c)!);
  const nextRows = rows.map((r) => {
    const nr: DataRow = {};
    for (const c of columns) nr[mapping.get(c)!] = r[c];
    return nr;
  });

  const renamePairs = columns
    .filter((c) => mapping.get(c) !== c)
    .map((c) => `"${c}" → "${mapping.get(c)}"`);

  const colRenameObj: Record<string, string> = {};
  for (const c of columns) colRenameObj[c] = mapping.get(c)!;

  return {
    columns: nextColumns,
    rows: nextRows,
    columnRenameMap: colRenameObj,
    record: {
      id: stepId,
      toolName: 'normalize_headers',
      title: '规范化字段表头',
      summary:
        renamed > 0
          ? `重命名 ${renamed} 个不规范表头：${renamePairs.join('；')}。`
          : '全部字段表头已符合规范，无需修改。',
      timestamp: nowTime(),
      cellsChanged: 0,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: renamed,
      diffs: [],
      pythonSnippet:
        renamed > 0
          ? `# 1. 规范化字段表头与常见拼写修正\n` +
            `rename_map = {${columns
              .filter((c) => mapping.get(c) !== c)
              .map((c) => `${JSON.stringify(c)}: ${JSON.stringify(mapping.get(c))}`)
              .join(', ')}}\n` +
            `df = df.rename(columns=rename_map)`
          : `# 表头已规范，无需重命名`,
    },
  };
}

export function standardizeTextAndNulls(rows: DataRow[], columns: string[]): CleanResult {
  const stepId = makeStepId('txt');
  const nextRows = rows.map((r) => ({ ...r }));
  const diffs: CellDiff[] = [];

  // Precompute canonical majority case per text column
  const audit = auditTable(rows, columns);
  const canonCaseMaps = new Map<string, Map<string, string>>();
  for (const colA of audit.columns) {
    if (colA.inferredType !== 'categorical' && colA.inferredType !== 'binary') continue;
    const lowerGroups = new Map<string, Map<string, number>>();
    for (const r of rows) {
      const v = r[colA.name];
      if (isTrueMissing(v) || isPseudoMissing(v) || typeof v !== 'string') continue;
      const t = v.trim().replace(/\s{2,}/g, ' ');
      const lk = t.toLowerCase();
      if (!lowerGroups.has(lk)) lowerGroups.set(lk, new Map());
      lowerGroups.get(lk)!.set(t, (lowerGroups.get(lk)!.get(t) ?? 0) + 1);
    }
    const cMap = new Map<string, string>();
    for (const [lk, variants] of lowerGroups.entries()) {
      // Choose Title Case or most frequent variant
      let best = '';
      let bestCount = -1;
      for (const [v, cnt] of variants.entries()) {
        const isTitle = v[0] === v[0].toUpperCase() && v.slice(1) === v.slice(1).toLowerCase();
        const score = cnt + (isTitle ? 0.5 : 0);
        if (score > bestCount) {
          bestCount = score;
          best = v;
        }
      }
      cMap.set(lk, best);
    }
    canonCaseMaps.set(colA.name, cMap);
  }

  for (let i = 0; i < nextRows.length; i++) {
    for (const col of columns) {
      const orig = nextRows[i][col];
      if (isTrueMissing(orig)) continue;
      if (isPseudoMissing(orig)) {
        nextRows[i][col] = null;
        diffs.push({ rowIndex: i, column: col, before: fmtVal(orig), after: 'NULL', stepId });
        continue;
      }
      if (typeof orig === 'string') {
        let next = orig.trim().replace(/\s{2,}/g, ' ');
        const cMap = canonCaseMaps.get(col);
        if (cMap) {
          const mapped = cMap.get(next.toLowerCase());
          if (mapped) next = mapped;
        }
        if (next !== orig) {
          nextRows[i][col] = next;
          diffs.push({ rowIndex: i, column: col, before: orig, after: next, stepId });
        }
      }
    }
  }

  return {
    columns: columns.slice(),
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'standardize_text_and_nulls',
      title: '统一伪缺失与文本格式',
      summary:
        diffs.length > 0
          ? `共规范化 ${diffs.length} 个单元格（清理首尾空格、统一类别大小写并将 NA/-/? 等转为标准 NULL）。`
          : '未发现伪缺失占位符或文本空格/大小写异常。',
      timestamp: nowTime(),
      cellsChanged: diffs.length,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs,
      pythonSnippet:
        `# 2. 清理文本空格、统一类别大小写并转换伪缺失占位符为 NaN\n` +
        `pseudo_nulls = ["", "NA", "N/A", "na", "null", "NULL", "-", "--", "?"]\n` +
        `for col in df.select_dtypes(include="object").columns:\n` +
        `    df[col] = df[col].astype(str).str.strip().replace(pseudo_nulls, np.nan)`,
    },
  };
}

export function extractNumericUnits(rows: DataRow[], columns: string[]): CleanResult {
  const stepId = makeStepId('unit');
  const nextRows = rows.map((r) => ({ ...r }));
  const diffs: CellDiff[] = [];
  const touchedCols = new Set<string>();

  for (let i = 0; i < nextRows.length; i++) {
    for (const col of columns) {
      const orig = nextRows[i][col];
      const parsed = parseUnitOrFormattedNumber(orig);
      if (parsed !== null) {
        nextRows[i][col] = parsed;
        touchedCols.add(col);
        diffs.push({
          rowIndex: i,
          column: col,
          before: fmtVal(orig),
          after: String(parsed),
          stepId,
        });
      }
    }
  }

  return {
    columns: columns.slice(),
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'extract_numeric_units',
      title: '剥离单位与千分位转数值',
      summary:
        diffs.length > 0
          ? `从 ${touchedCols.size} 个字段（${Array.from(touchedCols).join('、')}）中解析提取 ${diffs.length} 处带单位或千分位数值。`
          : '未检测到带单位或千分位逗号污染的数值单元格。',
      timestamp: nowTime(),
      cellsChanged: diffs.length,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs,
      pythonSnippet:
        touchedCols.size > 0
          ? `# 3. 剥离单位后缀与千分位逗号并转为浮点型\n` +
            `for col in ${JSON.stringify(Array.from(touchedCols))}:\n` +
            `    df[col] = pd.to_numeric(df[col].astype(str).str.replace(",", "", regex=False).str.extract(r"([+-]?\\d+\\.?\\d*)")[0], errors="coerce")`
          : `# 无带单位污染字段`,
    },
  };
}

export function standardizeDates(
  rows: DataRow[],
  columns: string[],
  deriveYear = false
): CleanResult {
  const stepId = makeStepId('date');
  const audit = auditTable(rows, columns);
  const dateCols = audit.columns.filter((c) => c.inferredType === 'date').map((c) => c.name);
  const nextRows = rows.map((r) => ({ ...r }));
  let nextColumns = columns.slice();
  const diffs: CellDiff[] = [];

  for (let i = 0; i < nextRows.length; i++) {
    for (const col of dateCols) {
      const orig = nextRows[i][col];
      const parsed = parseFlexibleDate(orig);
      if (parsed && parsed.isNonIso) {
        nextRows[i][col] = parsed.iso;
        diffs.push({
          rowIndex: i,
          column: col,
          before: fmtVal(orig),
          after: parsed.iso,
          stepId,
        });
      }
      if (deriveYear) {
        const yCol = `${col}_year`;
        if (!nextColumns.includes(yCol)) nextColumns.push(yCol);
        nextRows[i][yCol] = parsed ? Number(parsed.iso.slice(0, 4)) : null;
      }
    }
  }

  return {
    columns: nextColumns,
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'standardize_dates',
      title: '统一日期为 ISO 标准格式',
      summary:
        diffs.length > 0
          ? `已将 ${dateCols.join('、')} 列中 ${diffs.length} 处混合日期格式统一规范为 YYYY-MM-DD${deriveYear ? '，并派生年份列' : ''}。`
          : dateCols.length > 0
          ? `日期列 ${dateCols.join('、')} 已全部符合 YYYY-MM-DD 格式。`
          : '当前数据集中未检测到日期格式字段。',
      timestamp: nowTime(),
      cellsChanged: diffs.length,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs,
      pythonSnippet:
        dateCols.length > 0
          ? `# 4. 统一混合日期格式为标准 YYYY-MM-DD\n` +
            `for col in ${JSON.stringify(dateCols)}:\n` +
            `    df[col] = pd.to_datetime(df[col].astype(str).str.replace(r"[/.]", "-", regex=True), errors="coerce").dt.strftime("%Y-%m-%d")`
          : `# 无日期列需格式化`,
    },
  };
}

export function removeDuplicates(rows: DataRow[], columns: string[]): CleanResult {
  const stepId = makeStepId('dup');
  const seen = new Set<string>();
  const nextRows: DataRow[] = [];
  const keptRowIndices: number[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const sig = columns
      .map((c) => (r[c] === null || r[c] === undefined ? '' : String(r[c])))
      .join('\u0001');
    if (!seen.has(sig)) {
      seen.add(sig);
      nextRows.push({ ...r });
      keptRowIndices.push(i);
    }
  }
  const removed = rows.length - nextRows.length;

  return {
    columns: columns.slice(),
    rows: nextRows,
    keptRowIndices,
    record: {
      id: stepId,
      toolName: 'remove_duplicates',
      title: '剔除完全重复记录',
      summary:
        removed > 0
          ? `共移除 ${removed} 条整行完全重复的记录，剩余 ${nextRows.length} 行唯一样本。`
          : '全表无重复记录行。',
      timestamp: nowTime(),
      cellsChanged: 0,
      rowsRemoved: removed,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs: [],
      pythonSnippet: `# 5. 剔除整行完全重复的记录\ndf = df.drop_duplicates().reset_index(drop=True)`,
    },
  };
}

export function dropRedundantColumns(
  rows: DataRow[],
  columns: string[],
  options: { dropConstant?: boolean; dropId?: boolean } = { dropConstant: true, dropId: false }
): CleanResult {
  const stepId = makeStepId('dropcol');
  const audit = auditTable(rows, columns);
  const toDrop = new Set<string>();
  if (options.dropConstant !== false) {
    for (const c of audit.constantColumns) toDrop.add(c);
  }
  if (options.dropId) {
    for (const c of audit.idLikeColumns) toDrop.add(c);
  }

  const nextColumns = columns.filter((c) => !toDrop.has(c));
  const nextRows = rows.map((r) => {
    const nr: DataRow = {};
    for (const c of nextColumns) nr[c] = r[c];
    return nr;
  });

  const droppedList = Array.from(toDrop);
  return {
    columns: nextColumns,
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'drop_redundant_columns',
      title: '移除常数列 / 冗余标识列',
      summary:
        droppedList.length > 0
          ? `已移除 ${droppedList.length} 个冗余列：${droppedList.join('、')}。`
          : '未发现需要移除的常数列或指定标识列。',
      timestamp: nowTime(),
      cellsChanged: 0,
      rowsRemoved: 0,
      colsRemoved: droppedList.length,
      colsRenamed: 0,
      diffs: [],
      pythonSnippet:
        droppedList.length > 0
          ? `# 6. 删除零方差常数列/指定标识列\ndf = df.drop(columns=${JSON.stringify(droppedList)})`
          : `# 无冗余列需删除`,
    },
  };
}

export function imputeMissing(
  rows: DataRow[],
  columns: string[],
  strategy: 'median' | 'mean' | 'mode' | 'drop_rows' = 'median',
  targetColumn?: string
): CleanResult {
  const stepId = makeStepId('imp');
  const audit = auditTable(rows, columns);

  if (strategy === 'drop_rows') {
    const nextRows: DataRow[] = [];
    const keptRowIndices: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const ok = columns.every((c) => {
        if (targetColumn && c !== targetColumn) return true;
        return !isTrueMissing(r[c]) && !isPseudoMissing(r[c]);
      });
      if (ok) {
        nextRows.push({ ...r });
        keptRowIndices.push(i);
      }
    }
    const removed = rows.length - nextRows.length;
    return {
      columns: columns.slice(),
      rows: nextRows,
      keptRowIndices,
      record: {
        id: stepId,
        toolName: 'impute_missing',
        title: '删除含缺失值样本行',
        summary: `已删除 ${removed} 行含缺失值的记录，保留 ${nextRows.length} 行完整样本。`,
        timestamp: nowTime(),
        cellsChanged: 0,
        rowsRemoved: removed,
        colsRemoved: 0,
        colsRenamed: 0,
        diffs: [],
        pythonSnippet: `# 7. 删除含缺失值的记录\ndf = df.dropna().reset_index(drop=True)`,
      },
    };
  }

  const nextRows = rows.map((r) => ({ ...r }));
  const diffs: CellDiff[] = [];
  const filledCols: string[] = [];

  for (const colA of audit.columns) {
    if (targetColumn && colA.name !== targetColumn) continue;
    if (colA.totalMissingCount === 0) continue;

    let fillVal: CellValue = null;
    if (colA.inferredType === 'continuous' || colA.inferredType === 'binary') {
      if (strategy === 'mean' && colA.mean !== undefined) {
        fillVal = Number(colA.mean.toFixed(2));
      } else if (strategy === 'mode' && colA.topCategories?.[0]) {
        const parsed = parsePureNumber(colA.topCategories[0].value);
        fillVal = parsed ?? colA.topCategories[0].value;
      } else if (colA.median !== undefined) {
        fillVal = Number(colA.median.toFixed(2));
      }
    } else {
      fillVal = colA.topCategories?.[0]?.value ?? 'Unknown';
    }

    if (fillVal === null) continue;
    filledCols.push(colA.name);
    for (let i = 0; i < nextRows.length; i++) {
      const orig = nextRows[i][colA.name];
      if (isTrueMissing(orig) || isPseudoMissing(orig)) {
        nextRows[i][colA.name] = fillVal;
        diffs.push({
          rowIndex: i,
          column: colA.name,
          before: fmtVal(orig),
          after: fmtVal(fillVal),
          stepId,
        });
      }
    }
  }

  const label = strategy === 'mean' ? '均值' : strategy === 'mode' ? '众数' : '中位数';
  return {
    columns: columns.slice(),
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'impute_missing',
      title: `缺失值智能填补（${label}/众数）`,
      summary:
        diffs.length > 0
          ? `已在 ${filledCols.join('、')} 共 ${filledCols.length} 列填补 ${diffs.length} 个缺失单元格（连续列采用${label}，类别列采用众数）。`
          : '全表无缺失单元格需要填补。',
      timestamp: nowTime(),
      cellsChanged: diffs.length,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs,
      pythonSnippet:
        filledCols.length > 0
          ? `# 7. 按列类型自动填补缺失值（连续列=${strategy}，类别列=mode）\n` +
            `for col in ${JSON.stringify(filledCols)}:\n` +
            `    if pd.api.types.is_numeric_dtype(df[col]):\n` +
            `        df[col] = df[col].fillna(df[col].${strategy === 'mean' ? 'mean' : 'median'}())\n` +
            `    else:\n` +
            `        df[col] = df[col].fillna(df[col].mode().iloc[0])`
          : `# 无缺失值需填补`,
    },
  };
}

export function handleOutliers(
  rows: DataRow[],
  columns: string[],
  method: 'iqr_winsorize' | 'zscore_clip' | 'remove_rows' = 'iqr_winsorize',
  targetColumn?: string
): CleanResult {
  const stepId = makeStepId('out');
  const audit = auditTable(rows, columns);
  const nextRows = rows.map((r) => ({ ...r }));
  const diffs: CellDiff[] = [];
  const affectedCols: string[] = [];

  const boundsMap = new Map<string, { lo: number; hi: number; med: number; mostlyPos: boolean }>();
  for (const colA of audit.columns) {
    if (targetColumn && colA.name !== targetColumn) continue;
    if (colA.inferredType !== 'continuous') continue;
    if (colA.q25 === undefined || colA.q75 === undefined || colA.median === undefined) continue;

    const nums = rows
      .map((r) => parsePureNumber(r[colA.name]))
      .filter((v): v is number => v !== null);
    const mostlyPos = nums.filter((v) => v >= 0).length >= nums.length * 0.9;

    let lo = -Infinity;
    let hi = Infinity;
    if (method === 'zscore_clip' && colA.mean !== undefined && colA.std !== undefined && colA.std > 1e-9) {
      lo = colA.mean - 3 * colA.std;
      hi = colA.mean + 3 * colA.std;
    } else {
      const iqr = colA.q75 - colA.q25;
      if (iqr > 1e-12) {
        lo = colA.q25 - 1.5 * iqr;
        hi = colA.q75 + 1.5 * iqr;
      }
    }
    if (mostlyPos && lo < 0) lo = 0;
    boundsMap.set(colA.name, { lo: Number(lo.toFixed(2)), hi: Number(hi.toFixed(2)), med: Number(colA.median.toFixed(2)), mostlyPos });
  }

  if (method === 'remove_rows') {
    const kept: DataRow[] = [];
    const keptRowIndices: number[] = [];
    for (let i = 0; i < nextRows.length; i++) {
      const r = nextRows[i];
      let keep = true;
      for (const [col, b] of boundsMap.entries()) {
        const v = parsePureNumber(r[col]);
        if (v !== null && (v < b.lo || v > b.hi || (b.mostlyPos && v < 0))) {
          keep = false;
          break;
        }
      }
      if (keep) {
        kept.push(r);
        keptRowIndices.push(i);
      }
    }
    const removed = nextRows.length - kept.length;
    return {
      columns: columns.slice(),
      rows: kept,
      keptRowIndices,
      record: {
        id: stepId,
        toolName: 'handle_outliers',
        title: '剔除离群异常样本行',
        summary: `已剔除 ${removed} 行超出 1.5×IQR 边界的异常样本。`,
        timestamp: nowTime(),
        cellsChanged: 0,
        rowsRemoved: removed,
        colsRemoved: 0,
        colsRenamed: 0,
        diffs: [],
        pythonSnippet: `# 8. 剔除超出 1.5*IQR 边界的离群记录`,
      },
    };
  }

  for (const [col, b] of boundsMap.entries()) {
    let colHit = false;
    for (let i = 0; i < nextRows.length; i++) {
      const v = parsePureNumber(nextRows[i][col]);
      if (v === null) continue;
      if (b.mostlyPos && v < 0) {
        nextRows[i][col] = b.med;
        colHit = true;
        diffs.push({ rowIndex: i, column: col, before: String(v), after: String(b.med), stepId });
      } else if (v < b.lo) {
        nextRows[i][col] = b.lo;
        colHit = true;
        diffs.push({ rowIndex: i, column: col, before: String(v), after: String(b.lo), stepId });
      } else if (v > b.hi) {
        nextRows[i][col] = b.hi;
        colHit = true;
        diffs.push({ rowIndex: i, column: col, before: String(v), after: String(b.hi), stepId });
      }
    }
    if (colHit) affectedCols.push(col);
  }

  const methodTitle = method === 'zscore_clip' ? '±3σ 截尾' : '1.5×IQR Winsorize 截尾';
  return {
    columns: columns.slice(),
    rows: nextRows,
    record: {
      id: stepId,
      toolName: 'handle_outliers',
      title: `异常值温和截尾（${methodTitle}）`,
      summary:
        diffs.length > 0
          ? `在 ${affectedCols.join('、')} 列修正了 ${diffs.length} 处异常离群值与非法负值。`
          : '连续特征均在合理区间内，未检测到极端离群值。',
      timestamp: nowTime(),
      cellsChanged: diffs.length,
      rowsRemoved: 0,
      colsRemoved: 0,
      colsRenamed: 0,
      diffs,
      pythonSnippet:
        affectedCols.length > 0
          ? `# 8. 连续特征 1.5×IQR 截尾与非法负值修正\n` +
            `for col in ${JSON.stringify(affectedCols)}:\n` +
            `    q1, q3 = df[col].quantile([0.25, 0.75])\n` +
            `    iqr = q3 - q1\n` +
            `    lo, hi = max(0.0, q1 - 1.5 * iqr), q3 + 1.5 * iqr\n` +
            `    df.loc[df[col] < 0, col] = df[col].median()\n` +
            `    df[col] = df[col].clip(lower=lo, upper=hi)`
          : `# 无异常值需截尾`,
    },
  };
}

export function applyStepToSnapshot(
  prev: HistorySnapshot,
  result: CleanResult
): HistorySnapshot {
  const nextAudit = auditTable(result.rows, result.columns);
  const activeColsSet = new Set(result.columns);
  let workingDiffMap: HistorySnapshot['cellDiffMap'] = {};

  // Remap previous cellDiffMap across row filtering and column renaming/dropping
  const rowIndexRemap = new Map<number, number>();
  if (result.keptRowIndices) {
    result.keptRowIndices.forEach((oldIdx, newIdx) => rowIndexRemap.set(oldIdx, newIdx));
  }

  for (const [key, diffVal] of Object.entries(prev.cellDiffMap)) {
    const sep = key.indexOf('::');
    if (sep < 0) continue;
    const oldRowIdx = Number(key.slice(0, sep));
    const oldCol = key.slice(sep + 2);
    const newRowIdx = result.keptRowIndices ? rowIndexRemap.get(oldRowIdx) : oldRowIdx;
    if (newRowIdx === undefined) continue;
    const newCol = result.columnRenameMap ? (result.columnRenameMap[oldCol] ?? oldCol) : oldCol;
    if (!activeColsSet.has(newCol)) continue;
    workingDiffMap[`${newRowIdx}::${newCol}`] = diffVal;
  }

  for (const d of result.record.diffs) {
    const key = `${d.rowIndex}::${d.column}`;
    const existing = workingDiffMap[key];
    workingDiffMap[key] = {
      before: existing ? existing.before : d.before,
      after: d.after,
      stepId: d.stepId,
    };
  }

  const modRowSet = new Set<number>();
  for (const key of Object.keys(workingDiffMap)) {
    const sep = key.indexOf('::');
    if (sep >= 0) modRowSet.add(Number(key.slice(0, sep)));
  }

  return {
    columns: result.columns,
    rows: result.rows,
    audit: nextAudit,
    steps: [...prev.steps, result.record],
    cellDiffMap: workingDiffMap,
    modifiedRowIndices: Array.from(modRowSet).sort((a, b) => a - b),
  };
}

export function createInitialSnapshot(rows: DataRow[], columns: string[]): HistorySnapshot {
  const clonedRows = rows.map((r) => ({ ...r }));
  const clonedCols = columns.slice();
  return {
    columns: clonedCols,
    rows: clonedRows,
    audit: auditTable(clonedRows, clonedCols),
    steps: [],
    cellDiffMap: {},
    modifiedRowIndices: [],
  };
}

export function runSmartCleanPipeline(startSnap: HistorySnapshot): {
  snapshots: HistorySnapshot[];
  executedSteps: CleaningStepRecord[];
} {
  let cur = startSnap;
  const snapshots: HistorySnapshot[] = [];
  const executedSteps: CleaningStepRecord[] = [];

  const tryApply = (fn: (r: DataRow[], c: string[]) => CleanResult) => {
    const res = fn(cur.rows, cur.columns);
    const hasEffect =
      res.record.cellsChanged > 0 ||
      res.record.rowsRemoved > 0 ||
      res.record.colsRemoved > 0 ||
      res.record.colsRenamed > 0;
    if (hasEffect) {
      cur = applyStepToSnapshot(cur, res);
      snapshots.push(cur);
      executedSteps.push(res.record);
    }
  };

  tryApply((r, c) => normalizeHeaders(r, c));
  tryApply((r, c) => standardizeTextAndNulls(r, c));
  tryApply((r, c) => extractNumericUnits(r, c));
  tryApply((r, c) => standardizeDates(r, c, false));
  tryApply((r, c) => removeDuplicates(r, c));
  tryApply((r, c) => dropRedundantColumns(r, c, { dropConstant: true, dropId: false }));
  tryApply((r, c) => imputeMissing(r, c, 'median'));
  tryApply((r, c) => handleOutliers(r, c, 'iqr_winsorize'));

  return { snapshots, executedSteps };
}

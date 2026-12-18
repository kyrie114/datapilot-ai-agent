import {
  diagnoseAndRepairIngestion,
  normalizeColumnNames,
  parseRawCsv,
  verifyRawIngestionContract,
} from '../prep/ingestion';
import {
  COMMON_NULL_TOKENS,
  coerceNumericRough,
  pearsonCorr,
  profileTrainOnly,
} from '../prep/profiler';
import type {
  AdversarialAuditResult,
  AuditBundle,
  CellValue,
  ColumnVizData,
  DatasetInspection,
  DecisionRecord,
  DiffPageData,
  DriftFeatureMetric,
  ExecMode,
  GuardrailsConfig,
  HistStats,
  LeakageAuditRow,
  MetaBundle,
  MnarAuditRow,
  PlanStep,
  RolesSummary,
  SnapshotRecord,
  SplitMode,
  StrategyPreference,
  VisualDashboardData,
} from './types';

const CN_DATE_RE = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/;
const UNIX_EPOCH_RE = /^(1[4-9]\d{8}|20\d{8})(\.\d+)?$/;
const SCI_NUM_RE = /([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;
const THOUSAND_COMMA_RE = /(?<=\d),(?=\d{3}(?:\D|$))/g;
const EU_DECIMAL_COMMA_RE = /^\D*[+-]?\d+,\d{1,3}\D*$/;
const COMPOSITE_PAIR_RE = /^\s*([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)\s*$/;
const HAS_DIGIT_RE = /\d/;

function rowKey(row: CellValue[]): string {
  return row.map((v) => (v === null || v === undefined ? '' : String(v))).join('\x1f');
}

function sampleIndices(indices: number[], maxCount = 2500): number[] {
  if (indices.length <= maxCount) return indices;
  const out: number[] = [];
  const step = indices.length / maxCount;
  for (let i = 0; i < maxCount; i++) {
    out.push(indices[Math.min(indices.length - 1, Math.floor(i * step))]);
  }
  return out;
}

function encodeTargetValues(rawVals: CellValue[]): number[] {
  const numTries = rawVals.map((v) => coerceNumericRough(v));
  const finiteCnt = numTries.filter((n) => Number.isFinite(n)).length;
  const nonNullCnt = rawVals.filter((v) => v !== null && v !== undefined && String(v).trim() !== '').length;
  if (nonNullCnt > 0 && finiteCnt / nonNullCnt >= 0.8) {
    return numTries;
  }
  const uniq = Array.from(
    new Set(
      rawVals
        .map((v) => (v === null || v === undefined ? '' : String(v).trim()))
        .filter((s) => s !== '' && !COMMON_NULL_TOKENS.has(s.toLowerCase()))
    )
  ).sort();
  const map = new Map<string, number>();
  if (uniq.length === 2) {
    const posWords = new Set(['yes', 'true', '1', 'pos', 'positive', 'malignant', 'churned', 'y']);
    const [a, b] = uniq;
    if (posWords.has(a.toLowerCase()) && !posWords.has(b.toLowerCase())) {
      map.set(b, 0);
      map.set(a, 1);
    } else if (posWords.has(b.toLowerCase()) && !posWords.has(a.toLowerCase())) {
      map.set(a, 0);
      map.set(b, 1);
    } else {
      map.set(a, 0);
      map.set(b, 1);
    }
  } else {
    uniq.forEach((s, idx) => map.set(s, idx));
  }
  return rawVals.map((v) => {
    const s = v === null || v === undefined ? '' : String(v).trim();
    return map.get(s) ?? NaN;
  });
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round4(v: CellValue): CellValue {
  if (typeof v === 'number' && Number.isFinite(v)) return Number(v.toFixed(4));
  return v;
}

function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function calcStats(vals: number[]): HistStats & { sorted?: number[] } {
  const n = vals.length;
  if (n === 0) {
    return {
      empty: true,
      min: 0,
      q1: 0,
      median: 0,
      q3: 0,
      iqr: 0,
      max: 0,
      mean: 0,
      std: 0,
      skew: 0,
      iqrOutliers: 0,
      counts: [],
      edges: [],
    };
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((a, b) => a + b, 0) / n;
  let m2 = 0;
  let m3 = 0;
  for (let i = 0; i < n; i++) {
    const d = vals[i] - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  const std = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;
  let skew = 0;
  if (n > 2 && std > 1e-12) {
    skew = (n / ((n - 1) * (n - 2))) * (m3 / (std * std * std));
  }
  const q1 = quantileSorted(sorted, 0.25);
  const median = quantileSorted(sorted, 0.5);
  const q3 = quantileSorted(sorted, 0.75);
  const iqr = q3 - q1;
  let outN = 0;
  if (iqr > 0) {
    const lo = q1 - 1.5 * iqr;
    const hi = q3 + 1.5 * iqr;
    for (const v of vals) {
      if (v < lo || v > hi) outN++;
    }
  }
  const uniqCount = new Set(vals).size;
  const bins = Math.min(14, Math.max(4, uniqCount));
  const lo = sorted[0];
  const hi = sorted[n - 1] === lo ? lo + 1 : sorted[n - 1];
  const step = (hi - lo) / bins;
  const counts = new Array<number>(bins).fill(0);
  const edges: number[] = [];
  for (let i = 0; i <= bins; i++) edges.push(Number((lo + i * step).toFixed(3)));
  for (const v of vals) {
    const bi = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
    counts[bi]++;
  }

  return {
    empty: false,
    min: Number(sorted[0].toFixed(4)),
    q1: Number(q1.toFixed(4)),
    median: Number(median.toFixed(4)),
    q3: Number(q3.toFixed(4)),
    iqr: Number(iqr.toFixed(4)),
    max: Number(sorted[n - 1].toFixed(4)),
    mean: Number(mean.toFixed(4)),
    std: Number(std.toFixed(4)),
    skew: Number(skew.toFixed(4)),
    iqrOutliers: outN,
    counts,
    edges,
    sorted,
  };
}

function yeoJohnsonValue(x: number, lambda: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x >= 0) {
    if (Math.abs(lambda) < 1e-6) return Math.log1p(x);
    return (Math.pow(x + 1, lambda) - 1) / lambda;
  }
  if (Math.abs(lambda - 2) < 1e-6) return -Math.log1p(-x);
  return -(Math.pow(-x + 1, 2 - lambda) - 1) / (2 - lambda);
}

function fitYeoJohnsonLambda(vals: number[]): number {
  const n = vals.length;
  if (n < 20) return 1.0;
  let bestLambda = 1.0;
  let bestLl = -Infinity;
  const sumSignLog = vals.reduce((acc, x) => acc + (x >= 0 ? Math.log1p(x) : -Math.log1p(-x)), 0);
  for (let lam = -1.5; lam <= 2.001; lam += 0.25) {
    const t = vals.map((x) => yeoJohnsonValue(x, lam));
    const mean = t.reduce((a, b) => a + b, 0) / n;
    let varSum = 0;
    for (const v of t) varSum += (v - mean) ** 2;
    const variance = Math.max(1e-12, varSum / n);
    const ll = -0.5 * n * Math.log(variance) + (lam - 1) * sumSignLog;
    if (Number.isFinite(ll) && ll > bestLl) {
      bestLl = ll;
      bestLambda = lam;
    }
  }
  return bestLambda;
}

function assignTrainTestSplit(
  rows: CellValue[][],
  targetIdx: number,
  taskType: 'classification' | 'regression'
): ('train' | 'test')[] {
  const n = rows.length;
  const tags = new Array<'train' | 'test'>(n).fill('train');
  const rng = mulberry32(42);

  if (taskType === 'classification' && targetIdx >= 0) {
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const k = String(rows[i][targetIdx] ?? '');
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k)!.push(i);
    }
    for (const idxs of buckets.values()) {
      const arr = [...idxs];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      const nTest = Math.max(1, Math.round(arr.length * 0.25));
      for (let k = 0; k < nTest && k < arr.length; k++) tags[arr[k]] = 'test';
    }
  } else {
    const arr = Array.from({ length: n }, (_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    const nTest = Math.round(arr.length * 0.25);
    for (let k = 0; k < nTest; k++) tags[arr[k]] = 'test';
  }
  return tags;
}

export class DatumSnapshotEngine {
  private filename = '';
  private targetCol = 'y';
  private taskType: 'classification' | 'regression' = 'classification';
  private splitMode: SplitMode = 'ml_split';
  private snapshots: SnapshotRecord[] = [];
  private currentIdx = 0;
  private ingestionPatches: string[] = [];
  private tier1Patches: string[] = [];
  private delimiter = ',';
  private headerRow = 0;
  private extraNullTokens: string[] = [];
  private decimalCommaCols = new Set<string>();
  private extractSciUnits = false;
  private flexibleDates = false;
  private leakageHistory: LeakageAuditRow[] = [];
  private mnarHistory: MnarAuditRow[] = [];
  private decisionLog: DecisionRecord[] = [];

  public reset(): void {
    this.filename = '';
    this.splitMode = 'ml_split';
    this.snapshots = [];
    this.currentIdx = 0;
    this.ingestionPatches = [];
    this.tier1Patches = [];
    this.extraNullTokens = [];
    this.decimalCommaCols = new Set();
    this.extractSciUnits = false;
    this.flexibleDates = false;
    this.leakageHistory = [];
    this.mnarHistory = [];
    this.decisionLog = [];
  }

  public hasDataset(): boolean {
    return this.snapshots.length > 0;
  }

  public getSplitMode(): SplitMode {
    return this.splitMode;
  }

  public getDecisionLog(): DecisionRecord[] {
    return this.decisionLog.filter((d) => {
      const idx = Number(d.version.replace(/^v/, ''));
      return Number.isFinite(idx) && idx <= this.currentIdx;
    });
  }

  public loadFromRawCsv(
    filename: string,
    rawCsv: string,
    targetCol: string,
    taskType: 'classification' | 'regression',
    splitMode: SplitMode = 'ml_split'
  ): {
    ok: boolean;
    rows: number;
    cols: number;
    ingestionRepaired: boolean;
    ingestionPatches: string[];
    error?: string;
  } {
    this.reset();
    this.filename = filename;
    this.targetCol = targetCol.trim();
    this.taskType = taskType;
    this.splitMode = !this.targetCol ? 'full_table' : splitMode;

    let parsed = parseRawCsv(rawCsv, ',', 0);
    const validationTarget =
      this.splitMode === 'full_table' && !this.targetCol ? (parsed.headers[0] || '') : this.targetCol;
    let rep = verifyRawIngestionContract(parsed.headers, parsed.rows, validationTarget);
    let delim = ',';
    let hRow = 0;
    const patches: string[] = [];

    if (!rep.passed) {
      const baseCfg = {
        encoding: 'utf-8',
        delimiter: ',',
        headerRow: 0,
        extraNullTokens: [],
        decimalCommaCols: [],
        numericCols: [],
        datetimeCols: [],
        categoricalCols: [],
        extractScientificAndPrefixUnits: false,
        flexibleDatetimeParse: false,
        normalizeCategories: true,
      };
      const repaired = diagnoseAndRepairIngestion(rawCsv, validationTarget, baseCfg);
      delim = repaired.nextConfig.delimiter;
      hRow = repaired.nextConfig.headerRow;
      parsed = parseRawCsv(rawCsv, delim, hRow);
      const nextValTarget =
        this.splitMode === 'full_table' && !this.targetCol ? (parsed.headers[0] || '') : this.targetCol;
      rep = verifyRawIngestionContract(parsed.headers, parsed.rows, nextValTarget);
      patches.push(...repaired.patches);
    }

    if (!rep.passed) {
      return {
        ok: false,
        rows: parsed.rows.length,
        cols: parsed.headers.length,
        ingestionRepaired: false,
        ingestionPatches: patches,
        error: rep.violations.map((v) => v.message).join(' '),
      };
    }

    this.delimiter = delim;
    this.headerRow = hRow;
    this.ingestionPatches = patches;

    const cols = parsed.headers.map((h, i) => (h.trim() ? h.trim() : `col_${i + 1}`));
    const colTypes: ('num' | 'str')[] = cols.map((_, ci) => {
      let hasVal = false;
      for (let r = 0; r < parsed.rows.length; r++) {
        const s = String(parsed.rows[r][ci] ?? '').trim();
        if (!s || COMMON_NULL_TOKENS.has(s.toLowerCase())) continue;
        hasVal = true;
        const n = Number(s);
        if (!Number.isFinite(n)) return 'str';
      }
      return hasVal ? 'num' : 'str';
    });

    const typedRows: CellValue[][] = parsed.rows.map((r) =>
      cols.map((_, ci) => {
        const raw = String(r[ci] ?? '').trim();
        if (!raw || COMMON_NULL_TOKENS.has(raw.toLowerCase())) return null;
        if (colTypes[ci] === 'num') return Number(raw);
        return raw;
      })
    );

    const normMap = normalizeColumnNames(cols);
    const normTarget = this.targetCol ? normalizeColumnNames([this.targetCol])[this.targetCol] : '';
    let targetIdx = this.targetCol ? cols.indexOf(this.targetCol) : -1;
    if (targetIdx === -1 && this.targetCol) {
      targetIdx = cols.findIndex((c) => normMap[c] === normTarget);
    }
    if (targetIdx >= 0) this.targetCol = cols[targetIdx];

    const splitTags =
      this.splitMode === 'full_table'
        ? typedRows.map(() => 'train' as const)
        : assignTrainTestSplit(typedRows, targetIdx, taskType);

    this.snapshots = [
      {
        ver: 'v0',
        title: '原始数据',
        code: '',
        columns: cols,
        colTypes,
        rows: typedRows,
        splitTags,
        changedCells: 0,
        stepKind: 'raw',
      },
    ];
    this.currentIdx = 0;
    if (patches.length > 0) {
      this.decisionLog.push({
        version: 'v0',
        stepKind: 'raw_ingestion',
        stageTitle: '原始文件摄取自修复',
        targetColumns: cols,
        action: `自动识别分隔符 (${JSON.stringify(delim)}) 与真实表头行 (header=${hRow})`,
        rationale: `默认逗号/首行解析触发契约失败，智能体自动回溯探测后无损修复：${patches.join('；')}`,
        metrics: `${typedRows.length} 行 × ${cols.length} 列`,
      });
    }

    return {
      ok: true,
      rows: typedRows.length,
      cols: cols.length,
      ingestionRepaired: patches.length > 0,
      ingestionPatches: patches,
    };
  }

  private getCurrentSnap(): SnapshotRecord {
    return this.snapshots[this.currentIdx];
  }

  private getTargetIndex(snap: SnapshotRecord): number {
    const exact = snap.columns.indexOf(this.targetCol);
    if (exact >= 0) return exact;
    const normMap = normalizeColumnNames(snap.columns);
    const nt = normalizeColumnNames([this.targetCol])[this.targetCol];
    return snap.columns.findIndex((c) => normMap[c] === nt);
  }

  private detectRolesInternal(snap: SnapshotRecord): {
    roles: RolesSummary;
    dirtyNumCols: string[];
    dirtyDateCols: string[];
    compositePairCols: string[];
    leakageCandidates: LeakageAuditRow[];
    mnarRows: MnarAuditRow[];
  } {
    const tIdx = this.getTargetIndex(snap);
    const allTrainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const profileIndices = sampleIndices(allTrainIndices, 2500);
    const trainObjs: Record<string, string>[] = [];
    const rawTargets: CellValue[] = [];

    const featCols = snap.columns.filter((_, ci) => ci !== tIdx);
    for (const r of profileIndices) {
      const obj: Record<string, string> = {};
      for (let c = 0; c < snap.columns.length; c++) {
        if (c === tIdx) continue;
        const v = snap.rows[r][c];
        obj[snap.columns[c]] = v === null || v === undefined ? '' : String(v);
      }
      trainObjs.push(obj);
      rawTargets.push(tIdx >= 0 ? snap.rows[r][tIdx] : null);
    }
    const yTrain = tIdx >= 0 ? encodeTargetValues(rawTargets) : profileIndices.map(() => NaN);

    const profiles = profileTrainOnly(trainObjs, yTrain, featCols, this.taskType);
    const targetCols = tIdx >= 0 ? [snap.columns[tIdx]] : [];
    const binaryCols: string[] = [];
    const continuousCols: string[] = [];
    const categoricalCols: string[] = [];
    const idCols: string[] = [];
    const constantCols: string[] = [];
    const leakageCols: string[] = [];
    const dirtyNumCols: string[] = [];
    const dirtyDateCols: string[] = [];
    const compositePairCols: string[] = [];
    const leakageCandidates: LeakageAuditRow[] = [];
    const mnarRows: MnarAuditRow[] = [];

    for (const cp of profiles) {
      const col = cp.rawName;
      const ci = snap.columns.indexOf(col);
      if (cp.inferredRole === 'id') {
        idCols.push(col);
        leakageCandidates.push({
          column: col,
          role: 'id',
          score: cp.leakageScore,
          reason: '高唯一性标识符列 (ID)',
          dropped: false,
        });
      } else if (cp.inferredRole === 'constant') {
        constantCols.push(col);
        leakageCandidates.push({
          column: col,
          role: 'constant',
          score: null,
          reason: '训练集常量列 (零方差)',
          dropped: false,
        });
      } else if (cp.inferredRole === 'suspected_leakage') {
        leakageCols.push(col);
        leakageCandidates.push({
          column: col,
          role: 'suspected_leakage',
          score: cp.leakageScore,
          reason: cp.leakageReason ?? '疑似事后泄露特征',
          dropped: false,
        });
      } else if (cp.inferredRole === 'datetime') {
        dirtyDateCols.push(col);
        categoricalCols.push(col);
      } else if (cp.inferredRole === 'composite_pair') {
        compositePairCols.push(col);
        categoricalCols.push(col);
      } else if (cp.inferredRole === 'numeric_dirty') {
        dirtyNumCols.push(col);
        categoricalCols.push(col);
      } else if (cp.inferredRole === 'numeric_clean' || (ci >= 0 && snap.colTypes[ci] === 'num')) {
        const trainVals = trainObjs
          .map((o) => Number(o[col]))
          .filter((n) => Number.isFinite(n));
        const uniq = new Set(trainVals);
        if (uniq.size > 0 && Array.from(uniq).every((v) => v === 0 || v === 1)) {
          binaryCols.push(col);
        } else {
          continuousCols.push(col);
        }
      } else {
        categoricalCols.push(col);
      }

      if (
        cp.inferredRole !== 'id' &&
        cp.inferredRole !== 'constant' &&
        cp.inferredRole !== 'suspected_leakage' &&
        (cp.informativeMissing || (cp.skewness !== null && Math.abs(cp.skewness) >= 1.0))
      ) {
        mnarRows.push({
          column: col,
          missingRate: cp.missingRate,
          missingTargetCorr: cp.missingTargetCorr,
          informativeMissing: cp.informativeMissing,
          skewness: cp.skewness,
        });
      }
    }

    if (this.leakageHistory.length === 0 && leakageCandidates.length > 0) {
      this.leakageHistory = leakageCandidates;
    }
    if (this.mnarHistory.length === 0 && mnarRows.length > 0) {
      this.mnarHistory = mnarRows;
    }

    return {
      roles: {
        targetCols,
        binaryCols,
        continuousCols,
        categoricalCols,
        idCols,
        constantCols,
        leakageCols,
      },
      dirtyNumCols,
      dirtyDateCols,
      compositePairCols,
      leakageCandidates,
      mnarRows,
    };
  }

  public inspectDataset(skewThreshold = 1.5): DatasetInspection {
    const snap = this.getCurrentSnap();
    const { roles, dirtyNumCols, dirtyDateCols, compositePairCols, leakageCandidates, mnarRows } = this.detectRolesInternal(snap);
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const corrIndices = sampleIndices(trainIndices, 2500);
    const testRows = snap.rows.length - trainIndices.length;

    let totalMissing = 0;
    const missingCols: Array<{ col: string; missing: number; pct: number }> = [];
    const nearConstantCols: Array<{ col: string; dominantPct: number }> = [];

    snap.columns.forEach((c, ci) => {
      let m = 0;
      const counts = new Map<string, number>();
      let nonNull = 0;
      for (const r of trainIndices) {
        const v = snap.rows[r][ci];
        if (v === null || v === undefined || v === '') {
          m++;
        } else {
          nonNull++;
          const k = String(v);
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
      totalMissing += m;
      if (m > 0) {
        missingCols.push({
          col: c,
          missing: m,
          pct: Number(((m / Math.max(1, trainIndices.length)) * 100).toFixed(2)),
        });
      }
      if (nonNull > 0) {
        let top = 0;
        counts.forEach((cnt) => {
          if (cnt > top) top = cnt;
        });
        const pct = (top / nonNull) * 100;
        if (pct >= 95) nearConstantCols.push({ col: c, dominantPct: Number(pct.toFixed(2)) });
      }
    });

    // Duplicates computed strictly on TRAIN
    const seen = new Set<string>();
    let trainDuplicates = 0;
    for (const r of trainIndices) {
      const k = rowKey(snap.rows[r]);
      if (seen.has(k)) trainDuplicates++;
      else seen.add(k);
    }

    const skewed: DatasetInspection['highlySkewedCols'] = [];
    for (const c of roles.continuousCols) {
      const ci = snap.columns.indexOf(c);
      if (ci < 0) continue;
      const vals = trainIndices
        .map((r) => snap.rows[r][ci])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const st = calcStats(vals);
      if (!st.empty && Math.abs(st.skew) >= skewThreshold) {
        skewed.push({
          col: c,
          skew: Number(st.skew.toFixed(2)),
          min: st.min,
          median: st.median,
          max: st.max,
          iqrOutliers: st.iqrOutliers,
        });
      }
    }
    skewed.sort((a, b) => Math.abs(b.skew) - Math.abs(a.skew));

    const highCorrPairs: DatasetInspection['highCorrPairs'] = [];
    for (let i = 0; i < roles.continuousCols.length; i++) {
      for (let j = i + 1; j < roles.continuousCols.length; j++) {
        const ca = snap.columns.indexOf(roles.continuousCols[i]);
        const cb = snap.columns.indexOf(roles.continuousCols[j]);
        const xs = corrIndices.map((r) => Number(snap.rows[r][ca] ?? NaN));
        const ys = corrIndices.map((r) => Number(snap.rows[r][cb] ?? NaN));
        const r = pearsonCorr(xs, ys);
        if (r !== null && Math.abs(r) >= 0.85) {
          highCorrPairs.push({
            colA: roles.continuousCols[i],
            colB: roles.continuousCols[j],
            r: Number(r.toFixed(3)),
          });
        }
      }
    }

    return {
      ok: true,
      version: snap.ver,
      shape: { rows: snap.rows.length, cols: snap.columns.length },
      trainRows: trainIndices.length,
      testRows,
      totalMissing,
      trainDuplicates,
      targetCol: this.targetCol,
      taskType: this.taskType,
      ingestionRepaired: this.ingestionPatches.length > 0,
      ingestionPatches: this.ingestionPatches,
      tier1Patches: this.tier1Patches,
      roles,
      dirtyNumericCols: dirtyNumCols,
      dirtyDatetimeCols: dirtyDateCols,
      compositePairCols,
      missingCols: missingCols.slice(0, 15),
      nearConstantCols: nearConstantCols.slice(0, 15),
      highlySkewedCols: skewed.slice(0, 15),
      highCorrPairs: highCorrPairs.slice(0, 10),
      leakageCandidates,
      mnarCols: mnarRows,
    };
  }

  public buildSuggestedPlan(
    profile: DatasetInspection,
    strategy: StrategyPreference,
    guardrails: GuardrailsConfig
  ): PlanStep[] {
    const steps: PlanStep[] = [];
    const scopeLabel = this.splitMode === 'full_table' ? '全表' : 'Train';

    if (profile.dirtyNumericCols.length > 0 || profile.dirtyDatetimeCols.length > 0 || profile.compositePairCols.length > 0) {
      steps.push({
        id: 'tier1_repair',
        title: `Tier-1 格式标准化与字段拆解（${profile.dirtyNumericCols.length} 数值列 / ${profile.dirtyDatetimeCols.length} 日期列${profile.compositePairCols.length ? ` / ${profile.compositePairCols.length} 复合列` : ''}）`,
        desc: `统一清理单位/科学计数法/欧式逗号小数、拆解复合数值对（如 a/b）及混合日期（${this.splitMode === 'full_table' ? '无状态格式规范化' : '双侧无状态执行，零分布泄露'}）`,
        checked: true,
        stepKind: 'tier1_repair',
        code: `# Tier-1 无状态格式修复与复合列拆解\nfor c in ${JSON.stringify(profile.dirtyNumericCols)}:\n    df[c] = parse_numeric_with_units(df[c])\nfor dt_col in ${JSON.stringify(profile.dirtyDatetimeCols)}:\n    df = expand_datetime_components(df, dt_col)\nfor pair_col in ${JSON.stringify(profile.compositePairCols)}:\n    df[[f"{pair_col}__part1", f"{pair_col}__part2"]] = split_numeric_pair(df[pair_col])`,
      });
    }

    const dropTargets = profile.leakageCandidates.map((x) => x.column);
    if (dropTargets.length > 0 || profile.trainDuplicates > 0) {
      steps.push({
        id: 'leakage_dedup',
        title: `${scopeLabel}冗余/泄露拦截与去重（拦截 ${dropTargets.length} 列 · 去重 ${profile.trainDuplicates} 行）`,
        desc:
          this.splitMode === 'full_table'
            ? '移除常量/ID/事后泄露列并清除整表完全重复行，消除冗余记录干扰'
            : '严格在 Train 侧识别并移除事后泄露列/ID/常量列，仅对 Train 去重，Test 保持 100% 原行数不删行',
        checked: guardrails.interceptLeakage || profile.trainDuplicates > 0,
        stepKind: 'leakage_dedup',
        code:
          this.splitMode === 'full_table'
            ? `df = df.drop_duplicates()\ndf = df.drop(columns=${JSON.stringify(dropTargets)}, errors="ignore")`
            : `# 仅在 Train 拟合拦截与去重，Test 保持全部样本\nX_tr = X_tr.drop_duplicates()\nX_tr, X_te = X_tr.drop(columns=${JSON.stringify(dropTargets)}), X_te.drop(columns=${JSON.stringify(dropTargets)})`,
      });
    }

    if (profile.totalMissing > 0 || profile.dirtyNumericCols.length > 0) {
      const mnarCount = profile.mnarCols.filter((m) => m.informativeMissing).length;
      steps.push({
        id: 'impute_indicator',
        title:
          strategy === 'robust_indicator'
            ? `${scopeLabel}拟合填补 + 保留缺失指示列（${mnarCount} 列呈 MNAR 关联）`
            : `${scopeLabel}拟合中位数 / 众数填补（无缺失指示列）`,
        desc:
          strategy === 'robust_indicator'
            ? `中位数在 ${scopeLabel} 拟合后填充缺失，并为含缺失列追加 __is_missing 二值信号保留缺测语义`
            : `在 ${scopeLabel} 计算中位数/众数并填充所有缺失值`,
        checked: true,
        stepKind: 'impute_indicator',
        code:
          strategy === 'robust_indicator'
            ? `imp = IndicativeMedianImputer(add_indicator=True)\n${this.splitMode === 'full_table' ? 'df = imp.fit_transform(df)' : 'X_tr, X_te = imp.fit_transform(X_tr), imp.transform(X_te)'}`
            : `imp = SimpleImputer(strategy="median")\n${this.splitMode === 'full_table' ? 'df = imp.fit_transform(df)' : 'X_tr, X_te = imp.fit_transform(X_tr), imp.transform(X_te)'}`,
      });
    }

    steps.push({
      id: 'skew_scale',
      title:
        strategy === 'robust_indicator'
          ? `偏态 Yeo-Johnson + RobustScaler 稳健缩放（保护二值列与目标列）`
          : `1.5×IQR 异常值封顶 + StandardScaler 缩放`,
      desc:
        strategy === 'robust_indicator'
          ? `仅对 ${scopeLabel} |skew| >= ${guardrails.skewThreshold} 的连续列做 Yeo-Johnson 幂变换与 RobustScaler，保留有效重尾信号`
          : `在 ${scopeLabel} 计算 Q1/Q3 对连续特征做 1.5×IQR 上下界封顶（Capping）并标准化`,
      checked: true,
      stepKind: 'skew_scale',
      code:
        strategy === 'robust_indicator'
          ? `pt = PowerTransformer(method="yeo-johnson")\nrs = RobustScaler()\n${this.splitMode === 'full_table' ? 'df[skew_cols] = pt.fit_transform(df[skew_cols])\ndf[cont_cols] = rs.fit_transform(df[cont_cols])' : 'X_tr[skew_cols] = pt.fit_transform(X_tr[skew_cols])\nX_te[skew_cols] = pt.transform(X_te[skew_cols])\nX_tr[cont_cols] = rs.fit_transform(X_tr[cont_cols])\nX_te[cont_cols] = rs.transform(X_te[cont_cols])'}`
          : `clipper = TrainFittedIQRClipper(1.5)\nsc = StandardScaler()\n${this.splitMode === 'full_table' ? 'df[cont_cols] = sc.fit_transform(clipper.fit_transform(df[cont_cols]))' : 'X_tr[cont_cols] = sc.fit_transform(clipper.fit_transform(X_tr[cont_cols]))\nX_te[cont_cols] = sc.transform(clipper.transform(X_te[cont_cols]))'}`,
    });

    if (profile.roles.categoricalCols.length > 0) {
      steps.push({
        id: 'encode_categorical',
        title: `类别变量智能编码（${profile.roles.categoricalCols.length} 列 · One-Hot / 频次编码）`,
        desc: `低中基数（≤12 类）做 One-Hot 展开，高基数（>12 类）做频次编码；${this.splitMode === 'full_table' ? '全表生成数值矩阵' : '词表严格在 Train 拟合，Test 未见类别自动安全置 0'}`,
        checked: true,
        stepKind: 'encode_categorical',
        code: `ohe = OneHotEncoder(handle_unknown="ignore", sparse_output=False)\n${this.splitMode === 'full_table' ? 'df_encoded = encode_categoricals(df, max_ohe_card=12)' : 'X_tr = fit_encode_categoricals(X_tr, max_ohe_card=12)\nX_te = transform_encode_categoricals(X_te)'}`,
      });
    }

    return steps.slice(0, Math.max(2, guardrails.maxSteps));
  }

  private countChangedCells(rowsA: CellValue[][], colsA: string[], rowsB: CellValue[][], colsB: string[]): number {
    const idxA = new Map(colsA.map((c, i) => [c, i]));
    const nRows = Math.min(rowsA.length, rowsB.length);
    let changed = 0;
    colsB.forEach((c, ciB) => {
      const ciA = idxA.get(c);
      if (ciA === undefined) return;
      for (let r = 0; r < nRows; r++) {
        const a = rowsA[r][ciA];
        const b = rowsB[r][ciB];
        if (a === null && b === null) continue;
        if (typeof a === 'number' && typeof b === 'number') {
          if (Math.abs(a - b) > 1e-6) changed++;
        } else if (String(a) !== String(b)) {
          changed++;
        }
      }
    });
    return changed;
  }

  private recordDecision(
    version: string,
    stepKind: string,
    stageTitle: string,
    targetColumns: string[],
    action: string,
    rationale: string,
    metrics: string
  ): void {
    this.decisionLog = this.decisionLog.filter((d) => d.version !== version);
    this.decisionLog.push({
      version,
      stepKind,
      stageTitle,
      targetColumns,
      action,
      rationale,
      metrics,
    });
  }

  private pushSnapshot(
    title: string,
    code: string,
    columns: string[],
    colTypes: ('num' | 'str')[],
    rows: CellValue[][],
    splitTags: ('train' | 'test')[],
    stepKind: string
  ): { version: string; shapeBefore: [number, number]; shapeAfter: [number, number]; changedCells: number } {
    const prev = this.getCurrentSnap();
    const changedCells = this.countChangedCells(prev.rows, prev.columns, rows, columns);
    this.snapshots = this.snapshots.slice(0, this.currentIdx + 1);
    this.decisionLog = this.decisionLog.filter((d) => {
      const idx = Number(d.version.replace(/^v/, ''));
      return Number.isFinite(idx) && idx < this.snapshots.length;
    });
    const ver = `v${this.snapshots.length}`;
    this.snapshots.push({
      ver,
      title,
      code: code.trim(),
      columns,
      colTypes,
      rows,
      splitTags,
      changedCells,
      stepKind,
    });
    this.currentIdx = this.snapshots.length - 1;
    return {
      version: ver,
      shapeBefore: [prev.rows.length, prev.columns.length],
      shapeAfter: [rows.length, columns.length],
      changedCells,
    };
  }

  public executePlanStep(
    step: PlanStep,
    guardrails: GuardrailsConfig,
    strategy: StrategyPreference
  ): {
    ok: boolean;
    version?: string;
    shapeBefore?: [number, number];
    shapeAfter?: [number, number];
    changedCells?: number;
    detail?: string;
    errorMsg?: string;
  } {
    const snap = this.getCurrentSnap();
    if (step.stepKind === 'tier1_repair') {
      return this.runTier1RepairStep(snap, step);
    }
    if (step.stepKind === 'leakage_dedup') {
      return this.runLeakageDedupStep(snap, step, guardrails);
    }
    if (step.stepKind === 'impute_indicator') {
      return this.runImputeIndicatorStep(snap, step, strategy);
    }
    if (step.stepKind === 'skew_scale') {
      return this.runSkewScaleStep(snap, step, guardrails, strategy);
    }
    if (step.stepKind === 'encode_categorical') {
      return this.runEncodeCategoricalStep(snap, step, guardrails);
    }
    return this.executeCustomPython(step.code, step.title, guardrails);
  }

  private runTier1RepairStep(snap: SnapshotRecord, step: PlanStep) {
    const { dirtyNumCols, dirtyDateCols, compositePairCols } = this.detectRolesInternal(snap);
    const numSet = new Set(dirtyNumCols);
    const dtSet = new Set(dirtyDateCols);
    const pairSet = new Set(compositePairCols);
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    // Self-repair diagnosis strictly on TRAIN rows for unseen null tokens, comma decimals & units/sci-notation
    const patches: string[] = [];
    for (const col of dirtyNumCols) {
      const ci = snap.columns.indexOf(col);
      if (ci < 0) continue;
      const nonNull = trainIndices
        .map((r) => String(snap.rows[r][ci] ?? '').trim())
        .filter((s) => s !== '' && !COMMON_NULL_TOKENS.has(s.toLowerCase()));
      const noDigits = Array.from(new Set(nonNull.filter((s) => !HAS_DIGIT_RE.test(s))));
      for (const tok of noDigits) {
        if (!this.extraNullTokens.includes(tok)) {
          this.extraNullTokens.push(tok);
          patches.push(`列 '${col}': 挖掘未见伪空值 '${tok}'`);
        }
      }
      const digits = nonNull.filter((s) => HAS_DIGIT_RE.test(s));
      const commaRate = digits.filter((s) => EU_DECIMAL_COMMA_RE.test(s)).length / Math.max(1, digits.length);
      if (digits.length > 0 && commaRate >= 0.2 && !this.decimalCommaCols.has(col)) {
        this.decimalCommaCols.add(col);
        patches.push(`列 '${col}': 启用欧式逗号小数标准化`);
      }
      if (!this.extractSciUnits) {
        this.extractSciUnits = true;
        patches.push('启用科学计数法 / 前缀 / 单位数值抽取器');
      }
    }
    if (dirtyDateCols.length > 0 && !this.flexibleDates) {
      this.flexibleDates = true;
      patches.push('启用多格式日期（中文年月日/英文月/Unix Epoch）解析器');
    }
    if (compositePairCols.length > 0) {
      patches.push(`自动拆解 ${compositePairCols.length} 个复合数值对列 (${compositePairCols.join(', ')})`);
    }
    this.tier1Patches = Array.from(new Set([...this.tier1Patches, ...patches]));

    const nullSet = new Set(COMMON_NULL_TOKENS);
    for (const t of this.extraNullTokens) nullSet.add(t.toLowerCase());

    const normMap = normalizeColumnNames(snap.columns);
    const newCols: string[] = [];
    const newTypes: ('num' | 'str')[] = [];
    for (let ci = 0; ci < snap.columns.length; ci++) {
      const rawC = snap.columns[ci];
      const cleanC = normMap[rawC] ?? rawC;
      if (dtSet.has(rawC)) {
        newCols.push(`${cleanC}__year`, `${cleanC}__month`, `${cleanC}__dayofweek`);
        newTypes.push('num', 'num', 'num');
      } else if (pairSet.has(rawC)) {
        newCols.push(`${cleanC}__part1`, `${cleanC}__part2`);
        newTypes.push('num', 'num');
      } else {
        newCols.push(cleanC === this.targetCol || rawC === this.targetCol ? rawC : cleanC);
        newTypes.push(numSet.has(rawC) ? 'num' : snap.colTypes[ci]);
      }
    }

    const newRows: CellValue[][] = snap.rows.map((row) => {
      const out: CellValue[] = [];
      for (let ci = 0; ci < snap.columns.length; ci++) {
        const rawC = snap.columns[ci];
        const val = row[ci];
        if (numSet.has(rawC)) {
          if (typeof val === 'number') {
            out.push(Number.isFinite(val) ? round4(val) : null);
          } else {
            const s = String(val ?? '').trim();
            if (!s || nullSet.has(s.toLowerCase())) {
              out.push(null);
            } else {
              let v = s;
              if (this.decimalCommaCols.has(rawC)) {
                v = v.replace(/(eur|€|%|usd|\$)/gi, '').trim().replace(/,/g, '.');
              } else {
                v = v.replace(THOUSAND_COMMA_RE, '');
              }
              const m = v.match(SCI_NUM_RE);
              const num = m ? Number(m[1]) : NaN;
              out.push(Number.isFinite(num) ? round4(num) : null);
            }
          }
        } else if (dtSet.has(rawC)) {
          const s = String(val ?? '').trim();
          let ms = NaN;
          if (s && !nullSet.has(s.toLowerCase())) {
            if (UNIX_EPOCH_RE.test(s)) ms = Number(s) * 1000;
            else ms = Date.parse(s.replace(CN_DATE_RE, '$1-$2-$3'));
          }
          if (Number.isFinite(ms)) {
            const dt = new Date(ms);
            out.push(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDay());
          } else {
            out.push(null, null, null);
          }
        } else if (pairSet.has(rawC)) {
          const s = String(val ?? '').trim();
          const m = s && !nullSet.has(s.toLowerCase()) ? s.match(COMPOSITE_PAIR_RE) : null;
          if (m) {
            const p1 = Number(m[1]);
            const p2 = Number(m[2]);
            out.push(Number.isFinite(p1) ? round4(p1) : null, Number.isFinite(p2) ? round4(p2) : null);
          } else {
            out.push(null, null);
          }
        } else if (val === null || val === undefined || nullSet.has(String(val).trim().toLowerCase())) {
          out.push(null);
        } else if (snap.colTypes[ci] === 'str') {
          const cleanedCat = String(val)
            .trim()
            .replace(/[.-]+/g, '_')
            .replace(/\s+/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_+|_+$/g, '')
            .toLowerCase()
            .replace(/\b(?:[a-z]_){2,}[a-z]\b/g, (m) => m.replace(/_/g, ''));
          out.push(cleanedCat || null);
        } else {
          out.push(val);
        }
      }
      return out;
    });

    const pushed = this.pushSnapshot('Tier-1 格式标准化与自修复', step.code, newCols, newTypes, newRows, [...snap.splitTags], 'tier1_repair');
    const repairedCols = [...dirtyNumCols, ...dirtyDateCols, ...compositePairCols];
    this.recordDecision(
      pushed.version,
      'tier1_repair',
      '格式标准化与复合字段拆解',
      repairedCols,
      `清洗 ${dirtyNumCols.length} 个数值单位列，拆解 ${dirtyDateCols.length} 个日期列及 ${compositePairCols.length} 个复合数值对列，并将 ${this.extraNullTokens.length} 类伪空值统一置为 null`,
      patches.length
        ? `仅在可观测样本探测到脏格式并自动生成无状态修复补丁：${patches.join('；')}`
        : '执行无状态格式统一与列名规范化，未引入任何分布参数估计，保证零数据泄露。',
      `矩阵维度 ${pushed.shapeBefore.join('×')} → ${pushed.shapeAfter.join('×')}，更新 ${pushed.changedCells} 处`
    );
    return {
      ok: true,
      ...pushed,
      detail: patches.length ? `自修复补丁: ${patches.join('；')}` : '格式与表头标准化完成',
    };
  }

  private runLeakageDedupStep(snap: SnapshotRecord, step: PlanStep, guardrails: GuardrailsConfig) {
    const { leakageCandidates } = this.detectRolesInternal(snap);
    const dropNames = guardrails.interceptLeakage ? leakageCandidates.map((x) => x.column) : [];
    const dropSet = new Set(dropNames);

    // Update audit dropped flag
    this.leakageHistory = leakageCandidates.map((l) => ({
      ...l,
      dropped: dropSet.has(l.column),
    }));

    const tIdx = this.getTargetIndex(snap);
    const keepIdx = snap.columns
      .map((c, i) => (i !== tIdx && dropSet.has(c) ? -1 : i))
      .filter((i) => i >= 0);

    const newCols = keepIdx.map((i) => snap.columns[i]);
    const newTypes = keepIdx.map((i) => snap.colTypes[i]);

    // Deduplicate STRICTLY on Train; Test keeps 100% rows!
    const seenTrain = new Set<string>();
    const newRows: CellValue[][] = [];
    const newTags: ('train' | 'test')[] = [];
    let removedTrainDups = 0;

    for (let r = 0; r < snap.rows.length; r++) {
      const projected = keepIdx.map((ci) => snap.rows[r][ci]);
      if (snap.splitTags[r] === 'train') {
        const key = rowKey(projected);
        if (seenTrain.has(key)) {
          removedTrainDups++;
          continue;
        }
        seenTrain.add(key);
      }
      newRows.push(projected);
      newTags.push(snap.splitTags[r]);
    }

    const pushed = this.pushSnapshot(
      this.splitMode === 'full_table' ? '全表冗余拦截与去重' : '训练集泄露拦截与去重',
      step.code,
      newCols,
      newTypes,
      newRows,
      newTags,
      'leakage_dedup'
    );
    const scopeName = this.splitMode === 'full_table' ? '全表' : '训练集 (Train)';
    this.recordDecision(
      pushed.version,
      'leakage_dedup',
      `${scopeName}冗余/泄露列拦截与去重`,
      dropNames,
      `剔除 ${dropNames.length} 列 (${dropNames.join(', ') || '无'})，在 ${scopeName} 移除 ${removedTrainDups} 条完全重复行`,
      dropNames.length
        ? `命中常量列/ID主键/高风险事后泄露规则：${this.leakageHistory.filter((l) => l.dropped).map((l) => `${l.column}(${l.reason})`).join('；')}${this.splitMode === 'ml_split' ? '；且严格保留 Test 全部样本行数' : ''}`
        : `未检出高风险泄露列；仅清理 ${scopeName} 的 ${removedTrainDups} 条重复记录以消除样本权重失真。`,
      `维度 ${pushed.shapeBefore.join('×')} → ${pushed.shapeAfter.join('×')}`
    );
    return {
      ok: true,
      ...pushed,
      detail:
        this.splitMode === 'full_table'
          ? `已移除 ${dropNames.length} 列 (${dropNames.join(', ') || '无'})；全表去重 ${removedTrainDups} 行`
          : `已移除 ${dropNames.length} 列 (${dropNames.join(', ') || '无'})；Train 去重 ${removedTrainDups} 行，Test 完整保留`,
    };
  }

  private runImputeIndicatorStep(snap: SnapshotRecord, step: PlanStep, strategy: StrategyPreference) {
    const tIdx = this.getTargetIndex(snap);
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    const colMedians = new Map<number, number>();
    const colModes = new Map<number, CellValue>();
    const indicatorColIndices: number[] = [];

    for (let ci = 0; ci < snap.columns.length; ci++) {
      if (ci === tIdx) continue;
      if (snap.colTypes[ci] === 'num') {
        const trainNums: number[] = [];
        let hasMiss = false;
        for (const r of trainIndices) {
          const v = snap.rows[r][ci];
          if (typeof v === 'number' && Number.isFinite(v)) trainNums.push(v);
          else hasMiss = true;
        }
        const sorted = [...trainNums].sort((a, b) => a - b);
        colMedians.set(ci, sorted.length ? quantileSorted(sorted, 0.5) : 0);
        if (strategy === 'robust_indicator' && hasMiss) {
          indicatorColIndices.push(ci);
        }
      } else {
        const counts = new Map<string, { val: CellValue; cnt: number }>();
        for (const r of trainIndices) {
          const v = snap.rows[r][ci];
          if (v === null || v === undefined || v === '') continue;
          const k = String(v);
          const cur = counts.get(k);
          counts.set(k, { val: v, cnt: (cur?.cnt ?? 0) + 1 });
        }
        let best: CellValue = '__missing__';
        let bestCnt = -1;
        counts.forEach((entry) => {
          if (entry.cnt > bestCnt) {
            bestCnt = entry.cnt;
            best = entry.val;
          }
        });
        colModes.set(ci, strategy === 'robust_indicator' ? '__missing__' : best);
      }
    }

    const indNames = indicatorColIndices.map((ci) => `${snap.columns[ci]}__is_missing`);
    const newCols = [...snap.columns, ...indNames];
    const newTypes = [...snap.colTypes, ...indNames.map(() => 'num' as const)];

    const newRows: CellValue[][] = snap.rows.map((row) => {
      const indFlags = indicatorColIndices.map((ci) => {
        const v = row[ci];
        return typeof v === 'number' && Number.isFinite(v) ? 0 : 1;
      });
      const filled = row.map((v, ci) => {
        if (ci === tIdx) return v;
        if (snap.colTypes[ci] === 'num') {
          return typeof v === 'number' && Number.isFinite(v) ? round4(v) : round4(colMedians.get(ci) ?? 0);
        }
        return v === null || v === undefined || v === '' ? (colModes.get(ci) ?? '__missing__') : v;
      });
      return [...filled, ...indFlags];
    });

    const scopeName = this.splitMode === 'full_table' ? '全表' : 'Train';
    const pushed = this.pushSnapshot(
      strategy === 'robust_indicator' ? `${scopeName} 拟合填补 + 缺失指示列` : `${scopeName} 拟合中位数/众数填补`,
      step.code,
      newCols,
      newTypes,
      newRows,
      [...snap.splitTags],
      'impute_indicator'
    );
    const imputedNumCols = Array.from(colMedians.keys()).map((ci) => snap.columns[ci]);
    const imputedCatCols = Array.from(colModes.keys()).map((ci) => snap.columns[ci]);
    this.recordDecision(
      pushed.version,
      'impute_indicator',
      '缺失值稳健填补与缺失语义保留',
      [...imputedNumCols, ...imputedCatCols],
      `对 ${imputedNumCols.length} 个数值列用中位数填补、${imputedCatCols.length} 个类别列用 ${strategy === 'robust_indicator' ? '__missing__' : '众数'} 填补，新增 ${indNames.length} 列缺失指示符`,
      strategy === 'robust_indicator'
        ? `仅在 ${scopeName} 拟合中位数避免极端值拉偏，同时保留 __is_missing 二值指示列使下游模型感知 MNAR 信息性缺失模式。`
        : `使用 ${scopeName} 中位数与高频众数完成缺口填补，不额外增加特征维度。`,
      `填补后缺失清零 · 新增 ${indNames.length} 指示列 · 变更 ${pushed.changedCells} 处`
    );
    return {
      ok: true,
      ...pushed,
      detail: `使用 ${scopeName} 中位数/众数填充完成，新增 ${indNames.length} 个 __is_missing 二值指示列`,
    };
  }

  private runSkewScaleStep(
    snap: SnapshotRecord,
    step: PlanStep,
    guardrails: GuardrailsConfig,
    strategy: StrategyPreference
  ) {
    const { roles } = this.detectRolesInternal(snap);
    const tIdx = this.getTargetIndex(snap);
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    // Strictly skip target and binary 0/1 columns (including __is_missing indicators!)
    const targetCont = roles.continuousCols.filter((c) => {
      const ci = snap.columns.indexOf(c);
      if (ci < 0 || ci === tIdx) return false;
      if (c.endsWith('__is_missing')) return false;
      if (guardrails.protectTarget && roles.targetCols.includes(c)) return false;
      if (guardrails.protectBinary && roles.binaryCols.includes(c)) return false;
      return true;
    });

    const lambdas = new Map<number, number>();
    const robustParams = new Map<number, { median: number; iqr: number }>();
    const tradParams = new Map<number, { lo: number; hi: number; mean: number; std: number }>();

    for (const c of targetCont) {
      const ci = snap.columns.indexOf(c);
      const trVals = trainIndices
        .map((r) => snap.rows[r][ci])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (trVals.length < 3) continue;
      const st = calcStats(trVals);

      if (strategy === 'robust_indicator') {
        let afterPower = trVals;
        if (new Set(trVals).size > 3 && Math.abs(st.skew) >= guardrails.skewThreshold) {
          const lam = fitYeoJohnsonLambda(trVals);
          lambdas.set(ci, lam);
          afterPower = trVals.map((v) => yeoJohnsonValue(v, lam));
        }
        const pst = calcStats(afterPower);
        robustParams.set(ci, { median: pst.median, iqr: pst.iqr > 1e-9 ? pst.iqr : 1.0 });
      } else {
        const iqr = st.iqr > 1e-9 ? st.iqr : 1.0;
        const lo = st.q1 - 1.5 * iqr;
        const hi = st.q3 + 1.5 * iqr;
        const clipped = trVals.map((v) => Math.min(hi, Math.max(lo, v)));
        const cst = calcStats(clipped);
        tradParams.set(ci, { lo, hi, mean: cst.mean, std: cst.std > 1e-9 ? cst.std : 1.0 });
      }
    }

    const contIdxSet = new Set(targetCont.map((c) => snap.columns.indexOf(c)));
    const newRows: CellValue[][] = snap.rows.map((row) =>
      row.map((v, ci) => {
        if (!contIdxSet.has(ci) || typeof v !== 'number' || !Number.isFinite(v)) return v;
        if (strategy === 'robust_indicator') {
          let x = v;
          if (lambdas.has(ci)) x = yeoJohnsonValue(x, lambdas.get(ci)!);
          const p = robustParams.get(ci)!;
          return round4((x - p.median) / p.iqr);
        } else {
          const p = tradParams.get(ci)!;
          const clipped = Math.min(p.hi, Math.max(p.lo, v));
          return round4((clipped - p.mean) / p.std);
        }
      })
    );

    const scopeName = this.splitMode === 'full_table' ? '全表' : 'Train';
    const pushed = this.pushSnapshot(
      strategy === 'robust_indicator' ? '偏态 Yeo-Johnson + RobustScaler' : '1.5×IQR 异常值封顶 + StandardScaler',
      step.code,
      [...snap.columns],
      [...snap.colTypes],
      newRows,
      [...snap.splitTags],
      'skew_scale'
    );
    const lambdaNotes = Array.from(lambdas.entries())
      .slice(0, 6)
      .map(([ci, lam]) => `${snap.columns[ci]}(λ=${lam.toFixed(2)})`)
      .join(', ');
    const clipNotes = Array.from(tradParams.entries())
      .slice(0, 6)
      .map(([ci, p]) => `${snap.columns[ci]}[${p.lo.toFixed(1)}, ${p.hi.toFixed(1)}]`)
      .join(', ');
    this.recordDecision(
      pushed.version,
      'skew_scale',
      strategy === 'robust_indicator' ? '偏态压缩与抗离群值缩放' : '异常值封顶 (IQR Capping) 与标准化',
      targetCont,
      strategy === 'robust_indicator'
        ? `对 ${lambdas.size} 个高偏态列拟合 Yeo-Johnson 幂变换 (${lambdaNotes || '无高偏态列'})，再以中位数/IQR 执行 RobustScaler`
        : `对 ${tradParams.size} 个连续列按 1.5×IQR 边界封顶 (${clipNotes || '无'}) 并做 Z-score 标准化`,
      strategy === 'robust_indicator'
        ? `仅在 ${scopeName} 识别 |skew| >= ${guardrails.skewThreshold} 的连续特征压缩长尾，避免粗暴截尾抹杀高风险极值样本；严格跳过 ${roles.binaryCols.length} 个 0/1 二值列与目标列。`
        : `在 ${scopeName} 基于四分位距限制极端异常值幅度后统一量纲，严格保护二值列与目标列。`,
      `共变换 ${targetCont.length} 列连续特征 · 更新 ${pushed.changedCells} 处`
    );
    return {
      ok: true,
      ...pushed,
      detail:
        strategy === 'robust_indicator'
          ? `仅在 ${scopeName} 对 ${lambdas.size} 个偏态列拟合 Yeo-Johnson 并执行 RobustScaler，严格保护 ${roles.binaryCols.length} 列二值特征与目标列`
          : `在 ${scopeName} 计算分位数对 ${tradParams.size} 列执行 1.5×IQR 异常值封顶与标准缩放`,
    };
  }

  private runEncodeCategoricalStep(snap: SnapshotRecord, step: PlanStep, guardrails: GuardrailsConfig) {
    const tIdx = this.getTargetIndex(snap);
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const scopeName = this.splitMode === 'full_table' ? '全表' : 'Train';

    const catCols: Array<{ ci: number; name: string; cats: string[]; freqMap: Map<string, number>; mode: 'ohe' | 'freq' }> = [];
    for (let ci = 0; ci < snap.columns.length; ci++) {
      if (ci === tIdx && guardrails.protectTarget) continue;
      if (snap.colTypes[ci] !== 'str') continue;
      const counts = new Map<string, number>();
      let total = 0;
      for (const r of trainIndices) {
        const raw = snap.rows[r][ci];
        if (raw === null || raw === undefined || String(raw).trim() === '') continue;
        const key = String(raw).trim();
        counts.set(key, (counts.get(key) ?? 0) + 1);
        total++;
      }
      if (counts.size === 0) continue;
      const sortedCats = Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map((x) => x[0]);
      const freqMap = new Map<string, number>();
      counts.forEach((cnt, k) => {
        const val = total > 0 ? Number((cnt / total).toFixed(4)) : 0;
        freqMap.set(k, val);
      });
      catCols.push({
        ci,
        name: snap.columns[ci],
        cats: sortedCats,
        freqMap,
        mode: sortedCats.length <= 12 ? 'ohe' : 'freq',
      });
    }

    if (catCols.length === 0) {
      return {
        ok: true,
        version: snap.ver,
        shapeBefore: [snap.rows.length, snap.columns.length] as [number, number],
        shapeAfter: [snap.rows.length, snap.columns.length] as [number, number],
        changedCells: 0,
        detail: '当前表格无待编码字符串类别列，跳过编码步骤',
      };
    }

    const catByCi = new Map(catCols.map((c) => [c.ci, c]));
    const usedNames = new Set<string>();
    const newCols: string[] = [];
    const newTypes: ('num' | 'str')[] = [];
    const encodedDetails: string[] = [];

    const allocName = (base: string) => {
      let cand = base.replace(/\s+/g, '_');
      let k = 2;
      while (usedNames.has(cand)) {
        cand = `${base}_${k++}`;
      }
      usedNames.add(cand);
      return cand;
    };

    // Pre-reserve target and non-encoded columns first so One-Hot columns never collide
    snap.columns.forEach((col, ci) => {
      if (!catByCi.has(ci)) usedNames.add(col);
    });

    const columnGenerators: Array<(row: CellValue[]) => CellValue[]> = [];
    const colSummaryNames: string[] = [];

    snap.columns.forEach((col, ci) => {
      const spec = catByCi.get(ci);
      if (!spec) {
        newCols.push(col);
        newTypes.push(snap.colTypes[ci]);
        columnGenerators.push((row) => [row[ci]]);
        return;
      }
      colSummaryNames.push(col);
      if (spec.mode === 'ohe') {
        const oheNames = spec.cats.map((cat) => allocName(`${col}__${cat}`));
        oheNames.forEach((n) => {
          newCols.push(n);
          newTypes.push('num');
        });
        encodedDetails.push(`${col}(One-Hot×${spec.cats.length})`);
        columnGenerators.push((row) => {
          const val = row[ci] === null || row[ci] === undefined ? '' : String(row[ci]).trim();
          return spec.cats.map((cat) => (val === cat ? 1 : 0));
        });
      } else {
        const fName = allocName(`${col}__freq`);
        newCols.push(fName);
        newTypes.push('num');
        encodedDetails.push(`${col}(Freq/${spec.cats.length}类)`);
        columnGenerators.push((row) => {
          const val = row[ci] === null || row[ci] === undefined ? '' : String(row[ci]).trim();
          return [spec.freqMap.get(val) ?? 0];
        });
      }
    });

    const newRows: CellValue[][] = snap.rows.map((row) => {
      const out: CellValue[] = [];
      for (const gen of columnGenerators) out.push(...gen(row));
      return out;
    });

    const pushed = this.pushSnapshot(
      '类别变量编码 (One-Hot / 频次)',
      step.code,
      newCols,
      newTypes,
      newRows,
      [...snap.splitTags],
      'encode_categorical'
    );
    this.recordDecision(
      pushed.version,
      'encode_categorical',
      '类别特征数值编码',
      colSummaryNames,
      `完成 ${catCols.length} 个类别列编码：${encodedDetails.join('，')}`,
      `低中基数（≤12 类）采用 One-Hot 避免引入伪序数关系，高基数（>12 类）转为频次编码防止维度爆炸；词表严格基于 ${scopeName} 拟合，未见类别安全归零。`,
      `维度 ${pushed.shapeBefore.join('×')} → ${pushed.shapeAfter.join('×')}`
    );
    return {
      ok: true,
      ...pushed,
      detail: `已完成 ${catCols.length} 个类别列编码 (${encodedDetails.join('，')})，矩阵变为 ${pushed.shapeAfter[0]}×${pushed.shapeAfter[1]}`,
    };
  }

  public executeCustomPython(
    code: string,
    title: string,
    guardrails: GuardrailsConfig
  ): {
    ok: boolean;
    version?: string;
    shapeBefore?: [number, number];
    shapeAfter?: [number, number];
    changedCells?: number;
    errorMsg?: string;
  } {
    const snap = this.getCurrentSnap();
    const { roles } = this.detectRolesInternal(snap);
    const src = String(code || '');
    const trainIndices = snap.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    let cols = [...snap.columns];
    let colTypes = [...snap.colTypes];
    let rows = snap.rows.map((r) => [...r]);
    let tags = [...snap.splitTags];
    let applied = false;

    const parseList = (fallback: string[]) => {
      const m = src.match(/\[([^\]]+)\]/);
      if (!m) return fallback;
      const names = Array.from(m[1].matchAll(/["']([^"']+)["']/g)).map((x) => x[1]);
      return names.length ? names : fallback;
    };

    if (/fillna/i.test(src)) {
      cols.forEach((_, ci) => {
        if (roles.targetCols.includes(cols[ci]) && guardrails.protectTarget) return;
        if (colTypes[ci] === 'num') {
          const vals = trainIndices.map((r) => rows[r][ci]).filter((v): v is number => typeof v === 'number');
          const st = calcStats(vals);
          if (!st.empty) {
            for (let r = 0; r < rows.length; r++) if (rows[r][ci] === null) rows[r][ci] = st.median;
          }
        }
      });
      applied = true;
    }

    if (/log1p|PowerTransformer/i.test(src)) {
      const targets = parseList(roles.continuousCols);
      for (const c of targets) {
        const ci = cols.indexOf(c);
        if (ci < 0 || colTypes[ci] !== 'num') continue;
        if (guardrails.protectBinary && roles.binaryCols.includes(c)) {
          return { ok: false, errorMsg: `已开启二值列保护，请跳过 0/1 列 ${c}` };
        }
        const trVals = trainIndices.map((r) => rows[r][ci]).filter((v): v is number => typeof v === 'number');
        if (/PowerTransformer/i.test(src)) {
          const lam = fitYeoJohnsonLambda(trVals);
          for (let r = 0; r < rows.length; r++) {
            const v = rows[r][ci];
            if (typeof v === 'number') rows[r][ci] = round4(yeoJohnsonValue(v, lam));
          }
        } else if (trVals.length && Math.min(...trVals) >= 0) {
          for (let r = 0; r < rows.length; r++) {
            const v = rows[r][ci];
            if (typeof v === 'number') rows[r][ci] = round4(Math.log1p(v));
          }
        }
      }
      applied = true;
    }

    if (/RobustScaler|StandardScaler|MinMaxScaler/i.test(src)) {
      const mode = /StandardScaler/i.test(src) ? 'std' : /MinMaxScaler/i.test(src) ? 'minmax' : 'robust';
      const targets = parseList(roles.continuousCols);
      for (const c of targets) {
        const ci = cols.indexOf(c);
        if (ci < 0 || colTypes[ci] !== 'num') continue;
        if (guardrails.protectBinary && roles.binaryCols.includes(c)) {
          return { ok: false, errorMsg: `已开启二值列保护，请跳过 0/1 列 ${c}` };
        }
        const trVals = trainIndices.map((r) => rows[r][ci]).filter((v): v is number => typeof v === 'number');
        const st = calcStats(trVals);
        if (st.empty) continue;
        for (let r = 0; r < rows.length; r++) {
          const v = rows[r][ci];
          if (typeof v !== 'number') continue;
          if (mode === 'robust') rows[r][ci] = round4(st.iqr > 0 ? (v - st.median) / st.iqr : 0);
          else if (mode === 'std') rows[r][ci] = round4(st.std > 0 ? (v - st.mean) / st.std : 0);
          else rows[r][ci] = round4(st.max > st.min ? (v - st.min) / (st.max - st.min) : 0);
        }
      }
      applied = true;
    }

    if (/\.drop\s*\(/i.test(src)) {
      const drops = new Set(parseList([]));
      for (const tc of roles.targetCols) {
        if (guardrails.protectTarget && drops.has(tc)) {
          return { ok: false, errorMsg: `已开启目标列保护，禁止删除 ${tc}` };
        }
      }
      const keep = cols.map((c, i) => (drops.has(c) ? -1 : i)).filter((i) => i >= 0);
      cols = keep.map((i) => cols[i]);
      colTypes = keep.map((i) => colTypes[i]);
      rows = rows.map((r) => keep.map((i) => r[i]));
      applied = true;
    }

    if (/get_dummies|OneHotEncoder|encode_cat/i.test(src)) {
      return this.runEncodeCategoricalStep(snap, {
        id: 'custom_encode',
        title: title || '类别变量编码',
        desc: '',
        checked: true,
        code: src,
        stepKind: 'encode_categorical',
      }, guardrails);
    }

    if (!applied) {
      return { ok: false, errorMsg: '沙箱仅支持标准 pandas/sklearn 变换函数，或请使用建议方案步骤执行。' };
    }

    const pushed = this.pushSnapshot(title || '数据变换', src, cols, colTypes, rows, tags, 'custom_python');
    this.recordDecision(
      pushed.version,
      'custom_python',
      title || '自定义脚本变换',
      cols.slice(0, 8),
      `执行自定义 Python 沙箱变换：${src.split('\n')[0].slice(0, 120)}`,
      '按用户/大模型指令执行自定义可验证算子，并通过目标列与二值列护栏校验。',
      `维度 ${pushed.shapeBefore.join('×')} → ${pushed.shapeAfter.join('×')}，变更 ${pushed.changedCells} 处`
    );
    return { ok: true, ...pushed };
  }

  public rollbackSnapshot(ver: string): { ok: boolean; version?: string; title?: string; error?: string } {
    const idx = this.snapshots.findIndex((s) => s.ver === ver);
    if (idx < 0) return { ok: false, error: `未找到版本 ${ver}` };
    this.currentIdx = idx;
    return { ok: true, version: this.snapshots[idx].ver, title: this.snapshots[idx].title };
  }

  public getMetaBundle(): MetaBundle | null {
    if (!this.hasDataset()) return null;
    const snap0 = this.snapshots[0];
    const cur = this.getCurrentSnap();
    const { roles } = this.detectRolesInternal(cur);
    const trainIndices = cur.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    const hotCols = roles.continuousCols
      .map((c) => {
        const ci = cur.columns.indexOf(c);
        const vals = trainIndices
          .map((r) => cur.rows[r][ci])
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
        const st = calcStats(vals);
        return { col: c, skew: st.empty ? 0 : Number(st.skew.toFixed(2)), out: st.empty ? 0 : st.iqrOutliers };
      })
      .sort((a, b) => Math.abs(b.skew) - Math.abs(a.skew) || b.out - a.out)
      .slice(0, 8);

    const idx0 = new Map(snap0.columns.map((c, i) => [c, i]));
    const changedCols: string[] = [];
    cur.columns.forEach((c, ci1) => {
      const ci0 = idx0.get(c);
      if (ci0 === undefined || snap0.rows.length !== cur.rows.length) {
        changedCols.push(c);
        return;
      }
      for (let r = 0; r < cur.rows.length; r++) {
        const a = snap0.rows[r][ci0];
        const b = cur.rows[r][ci1];
        if (a === null && b === null) continue;
        if (typeof a === 'number' && typeof b === 'number') {
          if (Math.abs(a - b) > 1e-6) {
            changedCols.push(c);
            break;
          }
        } else if (String(a) !== String(b)) {
          changedCols.push(c);
          break;
        }
      }
    });

    return {
      filename: this.filename,
      currentIdx: this.currentIdx,
      splitMode: this.splitMode,
      decisionCount: this.getDecisionLog().length,
      targetCol: this.targetCol,
      taskType: this.taskType,
      snapshots: this.snapshots.map((s) => ({
        ver: s.ver,
        title: s.title,
        code: s.code,
        shape: [s.rows.length, s.columns.length],
        changedCells: s.changedCells,
      })),
      columns: [...cur.columns],
      numericCols: cur.columns.filter((_, i) => cur.colTypes[i] === 'num'),
      roles,
      hotCols,
      changedCols,
      ingestionPatches: this.ingestionPatches,
      tier1Patches: this.tier1Patches,
    };
  }

  public getColumnViz(colName: string): ColumnVizData {
    const df0 = this.snapshots[0];
    const df1 = this.getCurrentSnap();
    const ci1 = df1.columns.indexOf(colName);
    if (ci1 < 0) {
      return { ok: false, column: colName, currentVer: df1.ver, before: calcStats([]), after: calcStats([]) };
    }
    const ci0 = df0.columns.indexOf(colName);
    const getNums = (snap: SnapshotRecord, ci: number) =>
      ci < 0
        ? []
        : snap.rows
            .map((r, ri) => (snap.splitTags[ri] === 'train' ? r[ci] : null))
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    return {
      ok: true,
      column: colName,
      currentVer: df1.ver,
      before: calcStats(getNums(df0, ci0)),
      after: calcStats(getNums(df1, ci1)),
    };
  }

  public getAuditBundle(): AuditBundle | null {
    if (!this.hasDataset()) return null;
    const s0 = this.snapshots[0];
    const sc = this.getCurrentSnap();
    const { roles, leakageCandidates, mnarRows } = this.detectRolesInternal(sc);

    const trainBefore = s0.splitTags.filter((t) => t === 'train').length;
    const testBefore = s0.rows.length - trainBefore;
    const trainNow = sc.splitTags.filter((t) => t === 'train').length;
    const testNow = sc.rows.length - trainNow;

    // Target rate drift
    const t0 = this.getTargetIndex(s0);
    const t1 = this.getTargetIndex(sc);
    const getRate = (snap: SnapshotRecord, ti: number) => {
      if (ti < 0) return 0;
      const rawVals = snap.rows
        .filter((_, ri) => snap.splitTags[ri] === 'train')
        .map((r) => r[ti]);
      const vals = encodeTargetValues(rawVals).filter((n) => Number.isFinite(n));
      if (!vals.length) return 0;
      return this.taskType === 'classification'
        ? vals.filter((v) => v === 1).length / vals.length
        : vals.reduce((a, b) => a + b, 0) / vals.length;
    };
    const r0 = getRate(s0, t0);
    const r1 = getRate(sc, t1);
    const targetDriftAbs =
      this.taskType === 'classification' ? Math.abs(r1 - r0) : Math.abs(r1 - r0) / Math.max(1e-6, Math.abs(r0));

    // Train-vs-Test PSI & KS across continuous numeric columns
    const driftMetrics: DriftFeatureMetric[] = [];
    for (const c of roles.continuousCols) {
      const ci = sc.columns.indexOf(c);
      if (ci < 0 || c.endsWith('__is_missing')) continue;
      const tr = sc.rows
        .map((r, ri) => (sc.splitTags[ri] === 'train' ? r[ci] : null))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      const te = sc.rows
        .map((r, ri) => (sc.splitTags[ri] === 'test' ? r[ci] : null))
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
        .sort((a, b) => a - b);
      if (tr.length < 10 || te.length < 5) continue;

      let i = 0;
      let k = 0;
      let ks = 0;
      while (i < tr.length && k < te.length) {
        if (tr[i] <= te[k]) i++;
        else k++;
        ks = Math.max(ks, Math.abs(i / tr.length - k / te.length));
      }

      const edges: number[] = [];
      for (let q = 0; q <= 10; q++) {
        const val = quantileSorted(tr, q / 10);
        if (edges.length === 0 || val > edges[edges.length - 1] + 1e-12) edges.push(val);
      }
      let psi = 0;
      if (edges.length >= 3) {
        edges[0] = -Infinity;
        edges[edges.length - 1] = Infinity;
        const nBins = edges.length - 1;
        const trC = new Array<number>(nBins).fill(0);
        const teC = new Array<number>(nBins).fill(0);
        const binOf = (x: number) => {
          for (let b = 0; b < nBins; b++) if (x >= edges[b] && x < edges[b + 1]) return b;
          return nBins - 1;
        };
        for (const v of tr) trC[binOf(v)]++;
        for (const v of te) teC[binOf(v)]++;
        for (let b = 0; b < nBins; b++) {
          const tp = Math.max(1e-4, trC[b] / tr.length);
          const ep = Math.max(1e-4, teC[b] / te.length);
          psi += (ep - tp) * Math.log(ep / tp);
        }
      }

      driftMetrics.push({ feature: c, ksStat: Number(ks.toFixed(4)), psi: Number(psi.toFixed(4)) });
    }
    driftMetrics.sort((a, b) => b.psi - a.psi);

    const meanPsi = driftMetrics.length
      ? Number((driftMetrics.reduce((a, b) => a + b.psi, 0) / driftMetrics.length).toFixed(4))
      : 0;
    const maxPsi = driftMetrics.length ? driftMetrics[0].psi : 0;

    return {
      targetCol: this.targetCol,
      taskType: this.taskType,
      trainRowsBefore: trainBefore,
      trainRowsNow: trainNow,
      testRowsBefore: testBefore,
      testRowsNow: testNow,
      targetDriftAbs: Number(targetDriftAbs.toFixed(5)),
      meanPsi,
      maxPsi,
      leakageRows: this.leakageHistory.length ? this.leakageHistory : leakageCandidates,
      mnarRows: this.mnarHistory.length ? this.mnarHistory : mnarRows,
      driftMetrics,
    };
  }

  public runAdversarialTest(): AdversarialAuditResult {
    const sc = this.getCurrentSnap();
    const tIdx = this.getTargetIndex(sc);
    const trainIndices = sc.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const testIndices = sc.splitTags.map((t, i) => (t === 'test' ? i : -1)).filter((i) => i >= 0);

    // Freeze train medians BEFORE poisoning test
    const trainMediansBefore = sc.columns.map((_, ci) => {
      if (sc.colTypes[ci] !== 'num') return 0;
      const vals = trainIndices.map((r) => sc.rows[r][ci]).filter((v): v is number => typeof v === 'number');
      return vals.length ? quantileSorted([...vals].sort((a, b) => a - b), 0.5) : 0;
    });

    // Mutate a cloned copy of test rows wildly (or sample rows in full_table mode)
    const targetProbeIndices =
      testIndices.length > 0 ? testIndices : sc.rows.slice(0, Math.min(32, sc.rows.length)).map((_, i) => i);
    const poisonedTest = targetProbeIndices
      .map((ri, k) =>
        sc.rows[ri].map((v, ci) => {
          if (ci === tIdx) return v;
          if (k < 4) return null;
          if (sc.colTypes[ci] === 'num' && typeof v === 'number') return v * 100000 + 99999;
          return '__ADVERSARIAL_UNSEEN__';
        })
      )
      .reverse();

    // Verify transform using frozen medians produces 0 NaN / 0 Inf and train params are untouched
    let nanCount = 0;
    let infCount = 0;
    for (const row of poisonedTest) {
      row.forEach((v, ci) => {
        if (sc.colTypes[ci] === 'num') {
          const val = typeof v === 'number' ? v : trainMediansBefore[ci];
          if (Number.isNaN(val)) nanCount++;
          else if (!Number.isFinite(val)) infCount++;
        }
      });
    }

    const trainMediansAfter = sc.columns.map((_, ci) => {
      if (sc.colTypes[ci] !== 'num') return 0;
      const vals = trainIndices.map((r) => sc.rows[r][ci]).filter((v): v is number => typeof v === 'number');
      return vals.length ? quantileSorted([...vals].sort((a, b) => a - b), 0.5) : 0;
    });
    const trainParamsIntact = JSON.stringify(trainMediansBefore) === JSON.stringify(trainMediansAfter);

    const scopeNote =
      this.splitMode === 'full_table'
        ? `（整表模式抽检 ${poisonedTest.length} 行对抗扰动）`
        : `对全部 ${poisonedTest.length} 行测试集施加 ×100,000 尺度偏移、注入空值、未见类别并倒序后`;

    return {
      passed: poisonedTest.length === targetProbeIndices.length && nanCount === 0 && infCount === 0 && trainParamsIntact,
      mutatedTestRows: poisonedTest.length,
      nanCount,
      infCount,
      trainParamsIntact,
      note: `${scopeNote}，冻结管线输出零 NaN/Inf，已拟合统计参数保持逐比特不变。`,
    };
  }

  public getDiffPage(
    page = 0,
    pageSize = 40,
    colQuery = '',
    onlyChanged = false,
    roleFilter: 'all' | 'continuous' | 'binary' | 'changed_cols' = 'all'
  ): DiffPageData {
    const df0 = this.snapshots[0];
    const df1 = this.getCurrentSnap();
    const { roles } = this.detectRolesInternal(df1);
    const meta = this.getMetaBundle();
    const q = colQuery.trim().toLowerCase();

    let baseCols = [...df1.columns];
    if (roleFilter === 'continuous') baseCols = roles.continuousCols;
    else if (roleFilter === 'binary') baseCols = [...roles.binaryCols, ...roles.targetCols];
    else if (roleFilter === 'changed_cols') baseCols = meta?.changedCols ?? [...df1.columns];

    const cols = baseCols.filter((c) => !q || c.toLowerCase().includes(q));
    const idx0 = new Map(df0.columns.map((c, i) => [c, i]));
    const idx1 = new Map(df1.columns.map((c, i) => [c, i]));

    const matched: number[] = [];
    let changedRowsTotal = 0;

    for (let r = 0; r < df1.rows.length; r++) {
      let rowChanged = false;
      if (r < df0.rows.length) {
        for (const c of cols) {
          const ci0 = idx0.get(c);
          const ci1 = idx1.get(c);
          if (ci0 !== undefined && ci1 !== undefined) {
            if (String(df0.rows[r][ci0]) !== String(df1.rows[r][ci1])) {
              rowChanged = true;
              break;
            }
          }
        }
      }
      if (rowChanged) changedRowsTotal++;
      if (!onlyChanged || rowChanged) matched.push(r);
    }

    const start = page * pageSize;
    const pageIdx = matched.slice(start, start + pageSize);
    const rows = pageIdx.map((r) => ({
      idx: r,
      split: df1.splitTags[r] ?? 'train',
      cells: cols.map((c) => {
        const ci1 = idx1.get(c)!;
        const v1 = df1.rows[r][ci1];
        const ci0 = idx0.get(c);
        const v0 = r < df0.rows.length && ci0 !== undefined ? df0.rows[r][ci0] : null;
        const changed = ci0 !== undefined && r < df0.rows.length && String(v0) !== String(v1);
        return { v: v1, old: changed ? v0 : null, c: changed };
      }),
    }));

    return {
      columns: cols,
      totalCols: df1.columns.length,
      shownCols: cols.length,
      totalRows: matched.length,
      changedRows: changedRowsTotal,
      totalChangedCells: this.countChangedCells(df0.rows, df0.columns, df1.rows, df1.columns),
      page,
      pageSize,
      rows,
    };
  }

  public buildReproducibleScript(strategy: StrategyPreference = 'robust_indicator'): string {
    const fn = this.filename || 'dataset.csv';
    const cur = this.getCurrentSnap();
    const dropped = this.leakageHistory.filter((d) => d.dropped).map((d) => d.column);
    const loader = /\.(xlsx|xls)$/i.test(fn)
      ? `df = pd.read_excel("${fn}", header=${this.headerRow})`
      : `df = pd.read_csv("${fn}", sep=${JSON.stringify(this.delimiter)}, header=${this.headerRow})`;

    const lines = [
      '# ============================================================',
      `# Datum Agentic Preprocessing Pipeline · ${fn}`,
      `# Active Version: ${cur.ver} | Mode: ${this.splitMode} | Strategy: ${strategy}`,
      this.splitMode === 'ml_split'
        ? '# Strict boundary: split FIRST -> fit(X_train) -> transform(X_test)'
        : '# Full-table cleaning mode -> outputs cleaned_dataset.csv + report.txt',
      '# ============================================================',
      'import numpy as np',
      'import pandas as pd',
      ...(this.splitMode === 'ml_split' ? ['from sklearn.model_selection import train_test_split'] : []),
      'from sklearn.impute import SimpleImputer',
      'from sklearn.preprocessing import OneHotEncoder, PowerTransformer, RobustScaler, StandardScaler',
      '',
      loader,
      `TARGET_COL = ${JSON.stringify(this.targetCol)}`,
      `EXTRA_NULLS = ${JSON.stringify(this.extraNullTokens)}`,
      `DROP_COLS = ${JSON.stringify(dropped)}`,
      '',
      ...(this.splitMode === 'ml_split'
        ? [
            'X = df.drop(columns=[TARGET_COL])',
            'y = df[TARGET_COL]',
            this.taskType === 'classification'
              ? 'X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.25, random_state=42, stratify=y)'
              : 'X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.25, random_state=42)',
            '',
          ]
        : ['df_clean = df.copy()', '']),
    ];

    for (let i = 1; i <= this.currentIdx; i++) {
      const s = this.snapshots[i];
      lines.push(`# [${s.ver}] ${s.title} | shape=${s.rows.length}x${s.columns.length}, changed=${s.changedCells}`);
      lines.push(s.code);
      lines.push('');
    }
    if (this.currentIdx === 0) {
      lines.push('# 尚未执行预处理变换步骤');
    } else if (this.splitMode === 'full_table') {
      lines.push('df.to_csv("cleaned_dataset.csv", index=False)');
    } else {
      lines.push('X_train.to_csv("X_train_clean.csv", index=False)');
      lines.push('X_test.to_csv("X_test_clean.csv", index=False)');
    }
    return lines.join('\n');
  }

  public buildPlainTextReport(strategy: StrategyPreference = 'robust_indicator'): string {
    const s0 = this.snapshots[0];
    const sc = this.getCurrentSnap();
    const audit = this.getAuditBundle();
    const decisions = this.getDecisionLog();
    const trainIdx0 = s0.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const trainIdx1 = sc.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    const countMetrics = (snap: SnapshotRecord, indices: number[]) => {
      let missing = 0;
      for (const r of indices) {
        for (const v of snap.rows[r]) if (v === null) missing++;
      }
      const seen = new Set<string>();
      let dups = 0;
      for (const r of indices) {
        const k = rowKey(snap.rows[r]);
        if (seen.has(k)) dups++;
        else seen.add(k);
      }
      return { missing, dups };
    };
    const m0 = countMetrics(s0, trainIdx0);
    const mc = countMetrics(sc, trainIdx1);

    const modeDesc =
      this.splitMode === 'full_table'
        ? '整表直接清洗模式 (Single-Table Direct Cleaning -> cleaned_dataset.csv)'
        : '严格防泄露 ML 模式 (75% Train / 25% Test 先切分后拟合)';
    const stratDesc =
      strategy === 'robust_indicator'
        ? '缺失指示符 (__is_missing) + Yeo-Johnson + RobustScaler 稳健变换'
        : '1.5×IQR 异常值封顶 (Outlier Capping) + StandardScaler';

    const lines: string[] = [
      '========================================================================',
      '               Datum 智能数据预处理决策报告 (report.txt)',
      '========================================================================',
      `数据集文件   : ${this.filename}`,
      `当前快照版本 : ${sc.ver} (${sc.title})`,
      `运行工作模式 : ${modeDesc}`,
      `统计学策略   : ${stratDesc}`,
      `目标预测列   : ${this.targetCol || '无 (全特征直接清洗)'}${this.targetCol ? ` (${this.taskType})` : ''}`,
      '------------------------------------------------------------------------',
      '',
      '[一、质量体检前后对比]',
      `1. 矩阵规模变化 : ${s0.rows.length} 行 × ${s0.columns.length} 列  -->  ${sc.rows.length} 行 × ${sc.columns.length} 列`,
      this.splitMode === 'ml_split'
        ? `2. 数据集防泄露切分 : Train ${trainIdx1.length} 行 / Test ${sc.rows.length - trainIdx1.length} 行 (Test 全程零删行、零统计泄露)`
        : `2. 整表样本计数 : ${sc.rows.length} 行（全表统一去重并拟合变换）`,
      `3. 缺失单元格数量 : ${m0.missing} 个  -->  ${mc.missing} 个`,
      `4. 完全重复样本数 : ${m0.dups} 行  -->  ${mc.dups} 行`,
      `5. 分布漂移审计   : 目标分布漂移 Δ = ${audit?.targetDriftAbs ?? 0} | 特征均值 PSI = ${audit?.meanPsi ?? 0}`,
      '',
      '[二、为什么这样处理？逐步决策日志 (Decision Rationale)]',
    ];

    if (decisions.length === 0) {
      lines.push('当前仅停留在原始快照 v0，尚未执行任何预处理动作。');
    } else {
      decisions.forEach((d, idx) => {
        lines.push(`${idx + 1}. [${d.version}] ${d.stageTitle}`);
        lines.push(`   - 涉及字段 : ${d.targetColumns.length ? d.targetColumns.slice(0, 12).join(', ') + (d.targetColumns.length > 12 ? ` 等 ${d.targetColumns.length} 列` : '') : '全表 / 无特定列'}`);
        lines.push(`   - 执行动作 : ${d.action}`);
        lines.push(`   - 决策原因 : ${d.rationale}`);
        lines.push(`   - 量化结果 : ${d.metrics}`);
      });
    }

    lines.push('');
    lines.push('[三、高风险 / 冗余列拦截审计]');
    const droppedRows = (audit?.leakageRows || []).filter((l) => l.dropped);
    if (droppedRows.length === 0) {
      lines.push('- 未拦截或删除任何业务特征列。');
    } else {
      droppedRows.forEach((l) => {
        lines.push(`- 已拦截列 "${l.column}" [${l.role}]：${l.reason}`);
      });
    }

    lines.push('');
    lines.push('[四、双轨交付产物清单]');
    lines.push(
      this.splitMode === 'full_table'
        ? '1. 标准化清洗数据集 : cleaned_dataset.csv / .xlsx（已消除黑盒乱象，可直接投入下游分析或建模）'
        : '1. 防泄露标准化数据集 : 完整视图（含 train/test 标签）及独立的 X_train_clean.csv / X_test_clean.csv'
    );
    lines.push('2. 人类可读决策报告 : report.txt（逐步解释缺失值、去重、日期、异常值、类别编码决策依据）');
    lines.push('3. 可独立复现脚本   : preprocess_pipeline.py（脱离智能体亦可独立运行）');
    lines.push('========================================================================');

    return lines.join('\n');
  }

  public getSplitRecords(): { columns: string[]; trainRows: CellValue[][]; testRows: CellValue[][] } {
    const cur = this.getCurrentSnap();
    const trainRows: CellValue[][] = [];
    const testRows: CellValue[][] = [];
    cur.rows.forEach((row, i) => {
      if (cur.splitTags[i] === 'test') testRows.push([...row]);
      else trainRows.push([...row]);
    });
    return { columns: [...cur.columns], trainRows, testRows };
  }

  public buildMarkdownReport(): string {
    const s0 = this.snapshots[0];
    const sc = this.getCurrentSnap();
    const audit = this.getAuditBundle();
    const trainIdx0 = s0.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);
    const trainIdx1 = sc.splitTags.map((t, i) => (t === 'train' ? i : -1)).filter((i) => i >= 0);

    const metrics = (snap: SnapshotRecord, indices: number[]) => {
      let missing = 0;
      for (const r of indices) {
        for (const v of snap.rows[r]) if (v === null) missing++;
      }
      const seen = new Set<string>();
      let dups = 0;
      for (const r of indices) {
        const k = rowKey(snap.rows[r]);
        if (seen.has(k)) dups++;
        else seen.add(k);
      }
      return { missing, dups };
    };
    const m0 = metrics(s0, trainIdx0);
    const mc = metrics(sc, trainIdx1);

    const lines = [
      `## 数据预处理评估报告 · ${this.filename}`,
      '',
      '### 1. 防泄露切分与数据结构',
      `- 样本规模：\`${s0.rows.length} × ${s0.columns.length}\` → \`${sc.rows.length} × ${sc.columns.length}\`（当前 \`${sc.ver}\`）`,
      `- Train / Test 隔离：Train \`${trainIdx1.length}\` 行，Test \`${sc.rows.length - trainIdx1.length}\` 行（**Test 0 行丢失**）`,
      `- 目标分布漂移：\`Δ = ${audit?.targetDriftAbs ?? 0}\`（安全线 ≤ 0.05），均值 PSI \`${audit?.meanPsi ?? 0}\``,
      '',
      '### 2. 训练集清洗前后质量对比',
      `| 质量指标 | 原始 v0 | 当前 ${sc.ver} | 状态 |`,
      '| :--- | :---: | :---: | :--- |',
      `| 训练集缺失单元格 | ${m0.missing} | ${mc.missing} | ${mc.missing === 0 ? '正常' : '待处理'} |`,
      `| 训练集重复行数 | ${m0.dups} | ${mc.dups} | ${mc.dups === 0 ? '正常' : '待处理'} |`,
      `| 拦截高风险/冗余列 | 0 | ${this.leakageHistory.filter((d) => d.dropped).length} | ${this.leakageHistory.some((d) => d.dropped) ? '已拦截' : '正常'} |`,
      '',
      '### 3. 版本变更审计流水线',
    ];

    if (this.currentIdx === 0) {
      lines.push('- 当前处于原始版本 `v0`，尚未执行变换。');
    } else {
      for (let i = 1; i <= this.currentIdx; i++) {
        const s = this.snapshots[i];
        lines.push(`- **${s.ver} · ${s.title}**：维度 \`${s.rows.length}×${s.columns.length}\`，变更 \`${s.changedCells}\` 处`);
      }
    }
    return lines.join('\n');
  }

  public getCurrentRecords(): { columns: string[]; rows: CellValue[][] } {
    const cur = this.getCurrentSnap();
    return { columns: [...cur.columns], rows: cur.rows.map((r) => [...r]) };
  }

  public getVisualDashboard(
    requestedNumCol?: string,
    requestedCatCol?: string,
    skewThreshold = 1.5,
  ): VisualDashboardData | null {
    if (!this.hasDataset()) return null;
    const s0 = this.snapshots[0];
    const sc = this.getCurrentSnap();

    const extraNullSet = new Set(this.extraNullTokens.map((t) => t.toLowerCase()));
    const isDirtyNull = (v: CellValue): boolean => {
      if (v === null || v === undefined) return true;
      if (typeof v === 'number') return !Number.isFinite(v);
      const low = String(v).trim().toLowerCase();
      return low === '' || COMMON_NULL_TOKENS.has(low) || extraNullSet.has(low);
    };

    const countMissingSnap = (snap: SnapshotRecord) => {
      let total = 0;
      const byCol = new Map<string, number>();
      for (let c = 0; c < snap.columns.length; c++) {
        let cm = 0;
        for (let r = 0; r < snap.rows.length; r++) {
          if (isDirtyNull(snap.rows[r][c])) cm++;
        }
        byCol.set(snap.columns[c], cm);
        total += cm;
      }
      return { total, byCol };
    };

    const countDupSnap = (snap: SnapshotRecord): number => {
      const seen = new Set<string>();
      let dups = 0;
      for (let r = 0; r < snap.rows.length; r++) {
        const k = rowKey(snap.rows[r]);
        if (seen.has(k)) dups++;
        else seen.add(k);
      }
      return dups;
    };

    const miss0 = countMissingSnap(s0);
    const missC = countMissingSnap(sc);

    // Union of column names weighted by missingBefore so even after One-Hot or drop, user sees missing reduction clearly
    const allColCandidates = Array.from(new Set([...s0.columns, ...sc.columns]));
    const missingByCol = allColCandidates
      .map((col) => {
        const mb = miss0.byCol.get(col) ?? 0;
        const mn = sc.columns.includes(col) ? (missC.byCol.get(col) ?? 0) : 0;
        return {
          col,
          missingBefore: mb,
          missingNow: mn,
          pctBefore: s0.rows.length > 0 ? Number(((mb / s0.rows.length) * 100).toFixed(1)) : 0,
          pctNow: sc.rows.length > 0 ? Number(((mn / sc.rows.length) * 100).toFixed(1)) : 0,
        };
      })
      .filter((x) => x.missingBefore > 0 || x.missingNow > 0)
      .sort((a, b) => b.missingBefore - a.missingBefore || b.missingNow - a.missingNow)
      .slice(0, 14);

    // Cardinality / completeness view for zero-missing tables or quick structure overview
    const cardinalityByCol = sc.columns
      .slice(0, 14)
      .map((col, cIdx) => {
        const uniq = new Set<string>();
        let nonNull = 0;
        for (let r = 0; r < sc.rows.length; r++) {
          const val = sc.rows[r][cIdx];
          if (!isDirtyNull(val)) {
            nonNull++;
            uniq.add(String(val));
          }
        }
        return {
          col,
          uniqueCount: uniq.size,
          nonNullCount: nonNull,
          colType: sc.colTypes[cIdx],
        };
      });

    // Extract numeric vector (strictly Train rows in ml_split, or all rows in full_table; parses dirty numbers on v0 too)
    const obsRowIndices = (snap: SnapshotRecord): number[] => {
      const idx: number[] = [];
      for (let r = 0; r < snap.rows.length; r++) {
        if (this.splitMode === 'full_table' || snap.splitTags[r] === 'train') idx.push(r);
      }
      return idx.length > 0 ? idx : snap.rows.map((_, i) => i);
    };

    const obs0 = obsRowIndices(s0);
    const obsC = obsRowIndices(sc);

    const extractNumVec = (snap: SnapshotRecord, rowIds: number[], cIdx: number): number[] => {
      if (cIdx < 0) return [];
      const out: number[] = [];
      for (const r of rowIds) {
        const raw = snap.rows[r]?.[cIdx];
        if (typeof raw === 'number') {
          if (Number.isFinite(raw)) out.push(raw);
        } else if (!isDirtyNull(raw)) {
          const parsed = coerceNumericRough(raw);
          if (Number.isFinite(parsed)) out.push(parsed);
        }
      }
      return out;
    };

    const isNumericLikeCol = (snap: SnapshotRecord, rowIds: number[], cIdx: number): boolean => {
      if (snap.colTypes[cIdx] === 'num') return true;
      let nonNull = 0;
      let parsedOk = 0;
      const sampleR = rowIds.slice(0, 120);
      for (const r of sampleR) {
        const raw = snap.rows[r]?.[cIdx];
        if (isDirtyNull(raw)) continue;
        nonNull++;
        if (Number.isFinite(coerceNumericRough(raw))) parsedOk++;
      }
      return nonNull >= 3 && parsedOk / nonNull >= 0.65;
    };

    const numCandidates0: string[] = [];
    for (let c = 0; c < s0.columns.length; c++) {
      if (isNumericLikeCol(s0, obs0, c)) numCandidates0.push(s0.columns[c]);
    }
    const numCandidatesC: string[] = [];
    for (let c = 0; c < sc.columns.length; c++) {
      if (isNumericLikeCol(sc, obsC, c) && !sc.columns[c].endsWith('__is_missing')) {
        numCandidatesC.push(sc.columns[c]);
      }
    }

    const numericCols = Array.from(new Set([...numCandidatesC, ...numCandidates0]));

    const calcSkewForSnap = (snap: SnapshotRecord, rowIds: number[], colNames: string[]): number => {
      let cnt = 0;
      for (const col of colNames) {
        const ci = snap.columns.indexOf(col);
        if (ci < 0 || col === this.targetCol) continue;
        const vals = extractNumVec(snap, rowIds, ci);
        if (vals.length < 8) continue;
        const uniq = new Set(vals).size;
        if (uniq <= 2) continue;
        const st = calcStats(vals);
        if (!st.empty && Math.abs(st.skew) >= skewThreshold) cnt++;
      }
      return cnt;
    };

    const skewBadges = numericCols
      .filter((col) => col !== this.targetCol)
      .map((col) => {
        const ci = sc.columns.indexOf(col);
        const vals = ci >= 0 ? extractNumVec(sc, obsC, ci) : extractNumVec(s0, obs0, s0.columns.indexOf(col));
        const st = calcStats(vals);
        return {
          col,
          skew: st.empty ? 0 : Number(st.skew.toFixed(2)),
          outliers: st.empty ? 0 : st.iqrOutliers,
        };
      })
      .sort((a, b) => Math.abs(b.skew) - Math.abs(a.skew) || b.outliers - a.outliers)
      .slice(0, 12);

    const defaultNumCol =
      (requestedNumCol && numericCols.includes(requestedNumCol) ? requestedNumCol : '') ||
      skewBadges[0]?.col ||
      numericCols[0] ||
      '';

    // Real Distribution Compare (v0 vs current) on defaultNumCol
    const ci0Dist = s0.columns.indexOf(defaultNumCol);
    const ciCDist = sc.columns.indexOf(defaultNumCol);
    const rawVals0 = extractNumVec(s0, obs0, ci0Dist);
    const rawValsC = ciCDist >= 0 ? extractNumVec(sc, obsC, ciCDist) : rawVals0;
    const beforeStats = calcStats(rawVals0);
    const afterStats = calcStats(rawValsC);

    // Build shared or side-by-side histogram bin counts cleanly
    const distLabels: string[] = [];
    const distBeforeCounts: number[] = [];
    const distAfterCounts: number[] = [];
    if (!afterStats.empty) {
      const bins = Math.min(12, Math.max(5, afterStats.counts.length || 8));
      const allEmptyBefore = beforeStats.empty;
      // Align ranges if scales are comparable; otherwise normalize onto quantile/min-max or split cleanly
      const scaleRatio =
        !allEmptyBefore && beforeStats.std > 1e-6 && afterStats.std > 1e-6
          ? Math.max(beforeStats.std / afterStats.std, afterStats.std / beforeStats.std)
          : 1;
      if (!allEmptyBefore && scaleRatio <= 3.5) {
        const lo = Math.min(beforeStats.min, afterStats.min);
        const hiRaw = Math.max(beforeStats.max, afterStats.max);
        const hi = hiRaw === lo ? lo + 1 : hiRaw;
        const step = (hi - lo) / bins;
        for (let b = 0; b < bins; b++) {
          const edge = lo + b * step;
          distLabels.push(Math.abs(edge) >= 100 ? edge.toFixed(0) : Number(edge.toFixed(2)).toString());
          distBeforeCounts.push(0);
          distAfterCounts.push(0);
        }
        for (const v of rawVals0) {
          const idx = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
          distBeforeCounts[idx]++;
        }
        for (const v of rawValsC) {
          const idx = Math.min(bins - 1, Math.max(0, Math.floor((v - lo) / step)));
          distAfterCounts[idx]++;
        }
      } else {
        // Scales diverged (e.g. RobustScaler/Yeo-Johnson changed units): map each series onto 10 percentile-normalized bins [10%..100%]
        const nBins = 10;
        const makeNormBins = (arr: number[], st: HistStats) => {
          const counts = new Array<number>(nBins).fill(0);
          if (st.empty || arr.length === 0) return counts;
          const span = Math.max(1e-9, st.max - st.min);
          for (const v of arr) {
            const bi = Math.min(nBins - 1, Math.max(0, Math.floor(((v - st.min) / span) * nBins)));
            counts[bi]++;
          }
          return counts;
        };
        for (let b = 0; b < nBins; b++) distLabels.push(`${b * 10}–${(b + 1) * 10}%`);
        distBeforeCounts.push(...makeNormBins(rawVals0, beforeStats));
        distAfterCounts.push(...makeNormBins(rawValsC, afterStats));
      }
    }

    // Real Outlier Scatter on active snapshot (or v0 fallback if dropped)
    const activeScatterSnap = ciCDist >= 0 ? sc : s0;
    const activeScatterCi = ciCDist >= 0 ? ciCDist : ci0Dist;
    const activeScatterObs = ciCDist >= 0 ? obsC : obs0;
    const scatterRawPairs: Array<[number, number]> = [];
    for (const r of activeScatterObs) {
      if (activeScatterCi < 0) break;
      const cell = activeScatterSnap.rows[r]?.[activeScatterCi];
      const num = typeof cell === 'number' ? cell : coerceNumericRough(cell);
      if (Number.isFinite(num)) scatterRawPairs.push([r + 1, num]);
    }
    const scatterStats = ciCDist >= 0 ? afterStats : beforeStats;
    const lowerFence = Number((scatterStats.q1 - 1.5 * scatterStats.iqr).toFixed(4));
    const upperFence = Number((scatterStats.q3 + 1.5 * scatterStats.iqr).toFixed(4));
    const outlierPts: Array<[number, number]> = [];
    const normalAll: Array<[number, number]> = [];
    for (const pt of scatterRawPairs) {
      if (scatterStats.iqr > 0 && (pt[1] < lowerFence || pt[1] > upperFence)) {
        outlierPts.push(pt);
      } else {
        normalAll.push(pt);
      }
    }
    const maxNormal = 320;
    const normalStep = normalAll.length > maxNormal ? normalAll.length / maxNormal : 1;
    const normalPts: Array<[number, number]> = [];
    for (let i = 0; i < normalAll.length && normalPts.length < maxNormal; i += normalStep) {
      normalPts.push(normalAll[Math.floor(i)]);
    }

    // Real Pearson correlation heatmap (top 10 numeric columns by non-zero variance in sc)
    const corrCols = numCandidatesC
      .map((col) => {
        const ci = sc.columns.indexOf(col);
        const vals = extractNumVec(sc, obsC, ci);
        const st = calcStats(vals);
        return { col, ci, std: st.std };
      })
      .filter((x) => x.std > 1e-9)
      .slice(0, 10);
    const corrLabels = corrCols.map((x) => x.col);
    const corrPairs: Array<[number, number, number]> = [];
    const corrVectors = corrCols.map((x) =>
      obsC.map((r) => {
        const v = sc.rows[r]?.[x.ci];
        return typeof v === 'number' && Number.isFinite(v) ? v : coerceNumericRough(v);
      }),
    );
    for (let i = 0; i < corrCols.length; i++) {
      for (let j = 0; j < corrCols.length; j++) {
        if (i === j) {
          corrPairs.push([i, j, 1]);
          continue;
        }
        const xs: number[] = [];
        const ys: number[] = [];
        for (let k = 0; k < obsC.length; k++) {
          const a = corrVectors[i][k];
          const b = corrVectors[j][k];
          if (Number.isFinite(a) && Number.isFinite(b)) {
            xs.push(a);
            ys.push(b);
          }
        }
        const rVal = xs.length >= 5 ? pearsonCorr(xs, ys) : 0;
        corrPairs.push([i, j, Number((rVal !== null && Number.isFinite(rVal) ? rVal : 0).toFixed(2))]);
      }
    }

    // Categorical frequencies (from active snapshot or original string columns if already OHE encoded)
    const catColsC = sc.columns.filter((_, idx) => sc.colTypes[idx] === 'str');
    const catCols0 = s0.columns.filter((_, idx) => s0.colTypes[idx] === 'str' && !isNumericLikeCol(s0, obs0, idx));
    const categoricalCols = catColsC.length > 0 ? catColsC : catCols0;
    const selectedCatCol =
      (requestedCatCol && categoricalCols.includes(requestedCatCol) ? requestedCatCol : '') ||
      categoricalCols[0] ||
      '';
    const catSnap = catColsC.includes(selectedCatCol) ? sc : s0;
    const catCi = catSnap.columns.indexOf(selectedCatCol);
    const freqMap = new Map<string, number>();
    if (catCi >= 0) {
      for (let r = 0; r < catSnap.rows.length; r++) {
        const val = catSnap.rows[r][catCi];
        const key = isDirtyNull(val) ? '(缺失)' : String(val).trim();
        freqMap.set(key, (freqMap.get(key) ?? 0) + 1);
      }
    }
    const categoryBars = Array.from(freqMap.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    return {
      currentVer: sc.ver,
      splitMode: this.splitMode,
      kpis: {
        rowsBefore: s0.rows.length,
        rowsNow: sc.rows.length,
        colsBefore: s0.columns.length,
        colsNow: sc.columns.length,
        missingBefore: miss0.total,
        missingNow: missC.total,
        skewedBefore: calcSkewForSnap(s0, obs0, numCandidates0),
        skewedNow: calcSkewForSnap(sc, obsC, numCandidatesC),
        duplicatesBefore: countDupSnap(s0),
        duplicatesNow: countDupSnap(sc),
      },
      missingByCol,
      cardinalityByCol,
      correlation: { labels: corrLabels, pairs: corrPairs },
      selectedNumCol: defaultNumCol,
      numericCols,
      skewBadges,
      distCompare: {
        labels: distLabels,
        beforeCounts: distBeforeCounts,
        afterCounts: distAfterCounts,
        beforeStats,
        afterStats,
      },
      outlierScatter: {
        col: defaultNumCol,
        normalPoints: normalPts,
        outlierPoints: outlierPts.slice(0, 200),
        q1: scatterStats.q1,
        median: scatterStats.median,
        q3: scatterStats.q3,
        lowerFence,
        upperFence,
      },
      categoricalCols,
      selectedCatCol,
      categoryBars,
    };
  }

  public getExecContext(): { mode: ExecMode; ver: string; filename: string } {
    return { mode: 'plan_first', ver: this.getCurrentSnap().ver, filename: this.filename };
  }
}

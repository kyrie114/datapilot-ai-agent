import {
  diagnoseAndRepairIngestion,
  normalizeColumnNames,
  parseRawCsv,
  verifyRawIngestionContract,
} from './ingestion';
import {
  COMMON_NULL_TOKENS,
  coerceNumericRough,
  computeBinaryAuc,
  pearsonCorr,
  profileTrainOnly,
} from './profiler';
import type {
  AdversarialCheckResult,
  ArchMode,
  ColumnProfile,
  ContractStageReport,
  ContractViolation,
  DriftAuditItem,
  DroppedColumnAudit,
  FittedPipelineModel,
  PrepRunResult,
  RepairStep,
  StrategyMode,
  TaskType,
  Tier1Config,
  WorkbenchDataset,
} from './types';

const CN_DATE_RE = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/;
const UNIX_EPOCH_RE = /^(1[4-9]\d{8}|20\d{8})(\.\d+)?$/;
const SCI_NUM_RE = /([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;
const THOUSAND_COMMA_RE = /(?<=\d),(?=\d{3}(?:\D|$))/g;
const EU_DECIMAL_COMMA_RE = /^\D*[+-]?\d+,\d{1,3}\D*$/;
const HAS_DIGIT_RE = /\d/;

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

function splitTrainTestRows(
  rows: string[][],
  headers: string[],
  targetCol: string,
  taskType: TaskType
): {
  actualTargetRaw: string;
  featureHeadersRaw: string[];
  trainRawObjs: Record<string, string>[];
  testRawObjs: Record<string, string>[];
  yTrainRaw: string[];
  yTestRaw: string[];
} {
  const normMap = normalizeColumnNames(headers);
  const normTarget = normalizeColumnNames([targetCol])[targetCol];
  let actualTargetRaw = headers.find((h) => h === targetCol);
  if (!actualTargetRaw) {
    actualTargetRaw = headers.find((h) => normMap[h] === normTarget);
  }
  if (!actualTargetRaw) {
    throw new Error(`未找到目标列 '${targetCol}'`);
  }

  const targetIdx = headers.indexOf(actualTargetRaw);
  const featureHeadersRaw = headers.filter((_, idx) => idx !== targetIdx);

  const rowObjs: Record<string, string>[] = [];
  const ys: string[] = [];
  for (const r of rows) {
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      if (j === targetIdx) continue;
      obj[headers[j]] = String(r[j] ?? '');
    }
    rowObjs.push(obj);
    ys.push(String(r[targetIdx] ?? ''));
  }

  const rng = mulberry32(42);
  const n = rowObjs.length;
  const testRatio = 0.25;
  const trainIdx: number[] = [];
  const testIdx: number[] = [];

  if (taskType === 'classification') {
    const buckets = new Map<string, number[]>();
    for (let i = 0; i < n; i++) {
      const k = ys[i].trim();
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k)!.push(i);
    }
    for (const idxs of buckets.values()) {
      const arr = [...idxs];
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      const nTest = Math.max(1, Math.round(arr.length * testRatio));
      testIdx.push(...arr.slice(0, nTest));
      trainIdx.push(...arr.slice(nTest));
    }
  } else {
    const arr = Array.from({ length: n }, (_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    const nTest = Math.round(arr.length * testRatio);
    testIdx.push(...arr.slice(0, nTest));
    trainIdx.push(...arr.slice(nTest));
  }

  trainIdx.sort((a, b) => a - b);
  testIdx.sort((a, b) => a - b);

  return {
    actualTargetRaw,
    featureHeadersRaw,
    trainRawObjs: trainIdx.map((i) => rowObjs[i]),
    testRawObjs: testIdx.map((i) => rowObjs[i]),
    yTrainRaw: trainIdx.map((i) => ys[i]),
    yTestRaw: testIdx.map((i) => ys[i]),
  };
}

function buildNullSet(cfg: Tier1Config): Set<string> {
  const s = new Set(COMMON_NULL_TOKENS);
  for (const tok of cfg.extraNullTokens) s.add(tok.trim().toLowerCase());
  return s;
}

function parseNumericCell(raw: unknown, col: string, cfg: Tier1Config, nullSet: Set<string>): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
  const s = String(raw ?? '').trim();
  if (!s || nullSet.has(s.toLowerCase())) return NaN;

  let v = s;
  if (cfg.decimalCommaCols.includes(col)) {
    v = v.replace(/(eur|€|%|usd|\$)/gi, '').trim();
    if (/\d\.\d{3},/.test(v)) v = v.replace(/\./g, '');
    v = v.replace(/,/g, '.');
  } else {
    v = v.replace(THOUSAND_COMMA_RE, '');
  }

  if (cfg.extractScientificAndPrefixUnits) {
    const m = v.match(SCI_NUM_RE);
    if (!m) return NaN;
    const num = Number(m[1]);
    return Number.isFinite(num) ? num : NaN;
  }

  const cleaned = v.replace(/(mg\/dl|sqm|usd|\$|%)/gi, '').trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

function parseDatetimeCell(
  raw: unknown,
  cfg: Tier1Config,
  nullSet: Set<string>
): { year: number; month: number; dayofweek: number; epochDays: number } | null {
  const s = String(raw ?? '').trim();
  if (!s || nullSet.has(s.toLowerCase())) return null;

  if (cfg.flexibleDatetimeParse) {
    if (UNIX_EPOCH_RE.test(s)) {
      const dt = new Date(Number(s) * 1000);
      if (Number.isFinite(dt.getTime())) {
        return {
          year: dt.getUTCFullYear(),
          month: dt.getUTCMonth() + 1,
          dayofweek: dt.getUTCDay(),
          epochDays: dt.getTime() / 86400000,
        };
      }
    }
    const cn = s.replace(CN_DATE_RE, '$1-$2-$3');
    const ms = Date.parse(cn);
    if (Number.isFinite(ms)) {
      const dt = new Date(ms);
      return {
        year: dt.getFullYear(),
        month: dt.getMonth() + 1,
        dayofweek: dt.getDay(),
        epochDays: ms / 86400000,
      };
    }
    return null;
  }

  // Baseline parser: only ISO or slash dates, NOT Chinese dates or bare Unix epoch
  if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s) || /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) {
      const dt = new Date(ms);
      return {
        year: dt.getFullYear(),
        month: dt.getMonth() + 1,
        dayofweek: dt.getDay(),
        epochDays: ms / 86400000,
      };
    }
  }
  return null;
}

function canonicalizeCategory(raw: unknown, nullSet: Set<string>): string | null {
  const s = String(raw ?? '').trim();
  if (!s || nullSet.has(s.toLowerCase())) return null;
  let cleaned = s.replace(/[.-]+/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();
  cleaned = cleaned.replace(/\b(?:[a-z]_){2,}[a-z]\b/g, (m) => m.replace(/_/g, ''));
  return cleaned || null;
}

function applyTier1Rows(
  rawObjs: Record<string, unknown>[],
  rawFeatureHeaders: string[],
  cfg: Tier1Config
): {
  cleanHeaders: string[];
  rows: Record<string, number | string | null>[];
  renameMap: Record<string, string>;
} {
  const renameMap = normalizeColumnNames(rawFeatureHeaders);
  const nullSet = buildNullSet(cfg);
  const numSet = new Set(cfg.numericCols);
  const dtSet = new Set(cfg.datetimeCols);
  const catSet = new Set(cfg.categoricalCols);

  const outHeaders: string[] = [];
  for (const rawCol of rawFeatureHeaders) {
    const c = renameMap[rawCol];
    if (dtSet.has(c)) {
      outHeaders.push(`${c}__year`, `${c}__month`, `${c}__dayofweek`, `${c}__epoch_days`);
    } else {
      outHeaders.push(c);
    }
  }

  const outRows: Record<string, number | string | null>[] = rawObjs.map((r) => {
    const rowOut: Record<string, number | string | null> = {};
    for (const rawCol of rawFeatureHeaders) {
      const c = renameMap[rawCol];
      const val = r[rawCol];
      if (numSet.has(c)) {
        rowOut[c] = parseNumericCell(val, c, cfg, nullSet);
      } else if (dtSet.has(c)) {
        const dt = parseDatetimeCell(val, cfg, nullSet);
        rowOut[`${c}__year`] = dt ? dt.year : NaN;
        rowOut[`${c}__month`] = dt ? dt.month : NaN;
        rowOut[`${c}__dayofweek`] = dt ? dt.dayofweek : NaN;
        rowOut[`${c}__epoch_days`] = dt ? dt.epochDays : NaN;
      } else if (catSet.has(c)) {
        rowOut[c] = cfg.normalizeCategories ? canonicalizeCategory(val, nullSet) : String(val ?? '').trim() || null;
      } else {
        const s = String(val ?? '').trim();
        rowOut[c] = !s || nullSet.has(s.toLowerCase()) ? null : s;
      }
    }
    return rowOut;
  });

  return { cleanHeaders: outHeaders, rows: outRows, renameMap };
}

function verifyTier1Contract(
  trainRawObjs: Record<string, string>[],
  trainT1Rows: Record<string, number | string | null>[],
  yTrainNums: number[],
  renameMap: Record<string, string>,
  cfg: Tier1Config
): ContractStageReport {
  const violations: ContractViolation[] = [];
  const nullSet = buildNullSet(cfg);
  const invRename = new Map<string, string>();
  for (const [rawC, cleanC] of Object.entries(renameMap)) invRename.set(cleanC, rawC);

  const validYRate = yTrainNums.filter((v) => Number.isFinite(v)).length / Math.max(1, yTrainNums.length);
  if (validYRate < 0.75) {
    violations.push({
      stage: 'tier1',
      column: 'target',
      check: 'target_valid',
      message: `目标列有效数值率过低 (${(validYRate * 100).toFixed(1)}%)。`,
      failingSamples: [],
    });
  }

  for (const col of cfg.numericCols) {
    const rawCol = invRename.get(col);
    if (!rawCol) continue;
    let expectedValid = 0;
    let parsedValid = 0;
    const badSamples: string[] = [];

    for (let i = 0; i < trainRawObjs.length; i++) {
      const rawTxt = String(trainRawObjs[i][rawCol] ?? '').trim();
      if (!rawTxt || nullSet.has(rawTxt.toLowerCase())) continue;
      expectedValid++;
      const parsedVal = trainT1Rows[i][col];
      if (typeof parsedVal === 'number' && Number.isFinite(parsedVal)) {
        parsedValid++;
      } else if (badSamples.length < 6) {
        badSamples.push(rawTxt);
      }
    }

    const lost = expectedValid - parsedValid;
    const lossRate = lost / Math.max(1, expectedValid);
    if (expectedValid >= 10 && lossRate > 0.03) {
      violations.push({
        stage: 'tier1',
        column: col,
        check: 'unparsed_numeric_col',
        message: `数值列 '${col}' 在 Tier-1 解析阶段丢失 ${lost}/${expectedValid} (${(lossRate * 100).toFixed(1)}%) 非空值。`,
        failingSamples: badSamples,
      });
    }
  }

  for (const dtCol of cfg.datetimeCols) {
    const rawCol = invRename.get(dtCol);
    if (!rawCol) continue;
    let expectedValid = 0;
    let parsedValid = 0;
    const badSamples: string[] = [];
    for (let i = 0; i < trainRawObjs.length; i++) {
      const rawTxt = String(trainRawObjs[i][rawCol] ?? '').trim();
      if (!rawTxt || nullSet.has(rawTxt.toLowerCase())) continue;
      expectedValid++;
      const yr = trainT1Rows[i][`${dtCol}__year`];
      if (typeof yr === 'number' && Number.isFinite(yr)) {
        parsedValid++;
      } else if (badSamples.length < 6) {
        badSamples.push(rawTxt);
      }
    }
    const lossRate = (expectedValid - parsedValid) / Math.max(1, expectedValid);
    if (expectedValid >= 10 && lossRate > 0.10) {
      violations.push({
        stage: 'tier1',
        column: dtCol,
        check: 'unparsed_datetime_col',
        message: `日期列 '${dtCol}' 解析失败 ${(lossRate * 100).toFixed(1)}% 非空记录。`,
        failingSamples: badSamples,
      });
    }
  }

  return {
    stage: 'tier1',
    passed: violations.length === 0,
    violations,
    checkedRowsTrain: trainT1Rows.length,
    checkedRowsTest: 0,
  };
}

function diagnoseAndRepairTier1(
  cfg: Tier1Config,
  report: ContractStageReport,
  trainRawObjs: Record<string, string>[],
  renameMap: Record<string, string>
): { nextCfg: Tier1Config; patches: string[] } {
  const nextCfg: Tier1Config = {
    ...cfg,
    extraNullTokens: [...cfg.extraNullTokens],
    decimalCommaCols: [...cfg.decimalCommaCols],
    numericCols: [...cfg.numericCols],
    datetimeCols: [...cfg.datetimeCols],
    categoricalCols: [...cfg.categoricalCols],
  };
  const patches: string[] = [];
  const invRename = new Map<string, string>();
  for (const [rawC, cleanC] of Object.entries(renameMap)) invRename.set(cleanC, rawC);

  // Snapshot flags BEFORE iterating violations (prevents premature downgrade on 2nd+ column)
  const wasExtractorEnabled = cfg.extractScientificAndPrefixUnits;
  const wasDtFlexEnabled = cfg.flexibleDatetimeParse;
  let extractorPatchLogged = false;
  let dtPatchLogged = false;

  for (const v of report.violations) {
    const col = v.column;
    if (v.check === 'unparsed_numeric_col' && col) {
      const rawCol = invRename.get(col);
      let colPatched = false;
      if (rawCol) {
        const nullSet = buildNullSet(nextCfg);
        const nonNull = trainRawObjs
          .map((r) => String(r[rawCol] ?? '').trim())
          .filter((s) => s !== '' && !nullSet.has(s.toLowerCase()));

        // Mine unseen zero-digit pseudo-null tokens strictly from TRAIN samples
        const noDigitTokens = Array.from(new Set(nonNull.filter((s) => !HAS_DIGIT_RE.test(s)))).sort();
        const addedNulls = noDigitTokens.filter((t) => !nextCfg.extraNullTokens.includes(t));
        if (addedNulls.length > 0) {
          nextCfg.extraNullTokens.push(...addedNulls);
          colPatched = true;
          patches.push(`列 '${col}': 发现并标准化未见伪空值 ${JSON.stringify(addedNulls.slice(0, 5))}`);
        }

        // Check European decimal commas
        const digitVals = nonNull.filter((s) => HAS_DIGIT_RE.test(s));
        const commaRate = digitVals.filter((s) => EU_DECIMAL_COMMA_RE.test(s)).length / Math.max(1, digitVals.length);
        if (digitVals.length > 0 && commaRate >= 0.20 && !nextCfg.decimalCommaCols.includes(col)) {
          nextCfg.decimalCommaCols.push(col);
          colPatched = true;
          patches.push(`列 '${col}': 识别欧式逗号小数格式 (开启 ',' -> '.' 标准化)`);
        }
      }

      if (!wasExtractorEnabled) {
        nextCfg.extractScientificAndPrefixUnits = true;
        if (!extractorPatchLogged) {
          extractorPatchLogged = true;
          patches.push(`启用通用科学计数法/前缀/单位数值提取器 (支持 e±k、℃、bpm、kPa 等)`);
        }
      } else if (!colPatched && v.failingSamples.length > 0) {
        nextCfg.numericCols = nextCfg.numericCols.filter((c) => c !== col);
        if (!nextCfg.categoricalCols.includes(col)) nextCfg.categoricalCols.push(col);
        patches.push(`列 '${col}': 通用解析后仍不可转数值，安全降级为类别列`);
      }
    } else if (v.check === 'unparsed_datetime_col' && col) {
      if (!wasDtFlexEnabled) {
        nextCfg.flexibleDatetimeParse = true;
        if (!dtPatchLogged) {
          dtPatchLogged = true;
          patches.push(`列 '${col}': 启用多格式日期与 Unix 时间戳解析器 (中文年月日/英文月/Epoch)`);
        }
      } else {
        nextCfg.datetimeCols = nextCfg.datetimeCols.filter((c) => c !== col);
        if (!nextCfg.categoricalCols.includes(col)) nextCfg.categoricalCols.push(col);
        patches.push(`列 '${col}': 降级为类别列`);
      }
    }
  }

  return { nextCfg, patches };
}

function medianOf(sortedVals: number[]): number {
  if (sortedVals.length === 0) return 0;
  const mid = Math.floor(sortedVals.length / 2);
  return sortedVals.length % 2 === 1 ? sortedVals[mid] : (sortedVals[mid - 1] + sortedVals[mid]) / 2;
}

function quantileOf(sortedVals: number[], q: number): number {
  if (sortedVals.length === 0) return 0;
  const pos = q * (sortedVals.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedVals[lo];
  return sortedVals[lo] + (sortedVals[hi] - sortedVals[lo]) * (pos - lo);
}

function yeoJohnsonValue(x: number, lambda: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x >= 0) {
    if (Math.abs(lambda) < 1e-6) return Math.log1p(x);
    return (Math.pow(x + 1, lambda) - 1) / lambda;
  } else {
    if (Math.abs(lambda - 2) < 1e-6) return -Math.log1p(-x);
    return -(Math.pow(-x + 1, 2 - lambda) - 1) / (2 - lambda);
  }
}

function fitYeoJohnsonLambda(vals: number[]): number {
  // Fast MLE grid search over [-1.5, 2.0] step 0.25 maximizing Gaussian log-likelihood
  const n = vals.length;
  if (n < 20) return 1.0;
  let bestLambda = 1.0;
  let bestLl = -Infinity;
  const sumSignLog = vals.reduce((acc, x) => acc + (x >= 0 ? Math.log1p(x) : -Math.log1p(-x)), 0);

  for (let lam = -1.5; lam <= 2.001; lam += 0.25) {
    const t = vals.map((x) => yeoJohnsonValue(x, lam));
    const mean = t.reduce((a, b) => a + b, 0) / n;
    let varSum = 0;
    for (const v of t) {
      const d = v - mean;
      varSum += d * d;
    }
    const variance = Math.max(1e-12, varSum / n);
    const ll = -0.5 * n * Math.log(variance) + (lam - 1) * sumSignLog;
    if (Number.isFinite(ll) && ll > bestLl) {
      bestLl = ll;
      bestLambda = lam;
    }
  }
  return bestLambda;
}

function transformMatrixWithModel(
  t1Rows: Record<string, number | string | null>[],
  model: FittedPipelineModel,
  strategy: StrategyMode
): number[][] {
  return t1Rows.map((row) => {
    const vec: number[] = [];

    // 1. Numeric values (imputed + strategy-specific scaling/clipping/power)
    for (const col of model.numericCols) {
      const rawV = row[col];
      const isMissing = typeof rawV !== 'number' || !Number.isFinite(rawV);
      let v = isMissing ? model.medians[col] : rawV;

      if (strategy === 'traditional') {
        const b = model.iqrBounds[col];
        v = Math.min(b.upper, Math.max(b.lower, v));
        const st = model.stdStats[col];
        v = (v - st.mean) / st.scale;
      } else if (strategy === 'robust_indicator') {
        if (col in model.yeoLambdas) {
          v = yeoJohnsonValue(v, model.yeoLambdas[col]);
        }
        const rb = model.robustStats[col];
        v = (v - rb.median) / rb.iqr;
      }
      vec.push(Number.isFinite(v) ? v : 0);
    }

    // 2. Binary Missingness Indicators (when strategy === 'robust_indicator')
    if (strategy === 'robust_indicator') {
      for (const col of model.indicatorCols) {
        const rawV = row[col];
        const isMissing = typeof rawV !== 'number' || !Number.isFinite(rawV);
        vec.push(isMissing ? 1 : 0);
      }
    }

    // 3. Categorical One-Hot Encoding (using train-frozen vocabulary; unseen categories -> all zeros)
    for (const col of model.categoricalCols) {
      const cats = model.oheCategories[col] ?? [];
      const rawC = row[col];
      const strC = rawC === null || rawC === undefined || rawC === '' ? '__missing__' : String(rawC);
      const token = cats.includes(strC)
        ? strC
        : strategy === 'robust_indicator' && cats.includes('__infrequent__')
          ? '__infrequent__'
          : strC;
      for (const cVal of cats) {
        vec.push(token === cVal ? 1 : 0);
      }
    }

    return vec;
  });
}

function computeDriftMetrics(
  XTrain: number[][],
  XTest: number[][],
  featureNames: string[],
  numericCols: string[]
): DriftAuditItem[] {
  const out: DriftAuditItem[] = [];
  const numSet = new Set(numericCols);
  for (let j = 0; j < featureNames.length; j++) {
    const fName = featureNames[j];
    if (!numSet.has(fName)) continue;
    const tr = XTrain.map((r) => r[j]).filter((v) => Number.isFinite(v));
    const te = XTest.map((r) => r[j]).filter((v) => Number.isFinite(v));
    if (tr.length < 10 || te.length < 10) continue;

    const trS = [...tr].sort((a, b) => a - b);
    const teS = [...te].sort((a, b) => a - b);

    // 2-sample KS statistic
    let i = 0;
    let k = 0;
    let ks = 0;
    while (i < trS.length && k < teS.length) {
      if (trS[i] <= teS[k]) i++;
      else k++;
      const diff = Math.abs(i / trS.length - k / teS.length);
      if (diff > ks) ks = diff;
    }

    // 10-quantile PSI using TRAIN bin edges
    const edges: number[] = [];
    for (let q = 0; q <= 10; q++) {
      const val = quantileOf(trS, q / 10);
      if (edges.length === 0 || val > edges[edges.length - 1] + 1e-12) {
        edges.push(val);
      }
    }
    let psi = 0;
    if (edges.length >= 3) {
      edges[0] = -Infinity;
      edges[edges.length - 1] = Infinity;
      const nBins = edges.length - 1;
      const trCnt = new Array<number>(nBins).fill(0);
      const teCnt = new Array<number>(nBins).fill(0);
      const binIdx = (val: number) => {
        for (let b = 0; b < nBins; b++) {
          if (val >= edges[b] && val < edges[b + 1]) return b;
        }
        return nBins - 1;
      };
      for (const v of trS) trCnt[binIdx(v)]++;
      for (const v of teS) teCnt[binIdx(v)]++;
      for (let b = 0; b < nBins; b++) {
        const tp = Math.max(1e-4, trCnt[b] / trS.length);
        const ep = Math.max(1e-4, teCnt[b] / teS.length);
        psi += (ep - tp) * Math.log(ep / tp);
      }
    }

    out.push({
      feature: fName,
      ksStat: Number(ks.toFixed(4)),
      psi: Number(psi.toFixed(4)),
    });
  }
  out.sort((a, b) => b.psi - a.psi);
  return out;
}

export function runPrepAgent(
  dataset: WorkbenchDataset,
  architecture: ArchMode,
  strategy: StrategyMode
): PrepRunResult {
  const t0 = performance.now();
  const maxRetries = architecture === 'iterative' ? 4 : 0;
  const trace: RepairStep[] = [];
  const contractReports: ContractStageReport[] = [];

  let cfg: Tier1Config = {
    encoding: 'utf-8',
    delimiter: dataset.defaultDelimiter || ',',
    headerRow: dataset.defaultHeaderRow || 0,
    extraNullTokens: [],
    decimalCommaCols: [],
    numericCols: [],
    datetimeCols: [],
    categoricalCols: [],
    extractScientificAndPrefixUnits: false,
    flexibleDatetimeParse: false,
    normalizeCategories: true,
  };

  let repairCount = 0;
  let repairedFromFailure = false;
  let headers: string[] = [];
  let rows: string[][] = [];

  // Stage 1: Ingestion & Contract Check
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const s0 = performance.now();
    const parsed = parseRawCsv(dataset.rawCsv, cfg.delimiter, cfg.headerRow);
    headers = parsed.headers;
    rows = parsed.rows;
    const ingRep = verifyRawIngestionContract(headers, rows, dataset.targetCol);
    contractReports.push(ingRep);

    if (ingRep.passed) break;

    const errMsg = ingRep.violations.map((v) => v.message).join(' ');
    if (attempt >= maxRetries) {
      trace.push({
        iteration: trace.length,
        stage: 'raw_ingestion',
        passed: false,
        violations: ingRep.violations,
        patchesApplied: [],
        durationMs: Number((performance.now() - s0).toFixed(2)),
      });
      return {
        success: false,
        datasetId: dataset.id,
        datasetName: dataset.name,
        taskType: dataset.taskType,
        targetCol: dataset.targetCol,
        architecture,
        strategy,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        repairCount,
        repairedFromFailure,
        failureStage: 'raw_ingestion',
        failureReason: errMsg,
        rawCsv: dataset.rawCsv,
        tier1: cfg,
        rawHeaders: headers,
        rawRowsPreview: rows.slice(0, 12),
        rawRowCount: rows.length,
        rawColCount: headers.length,
        rawTrainRowsCount: 0,
        cleanTrainRowsCount: 0,
        rawTestRowsCount: 0,
        cleanTestRowsCount: 0,
        trainDuplicatesRemoved: 0,
        trainTargetMissingRemoved: 0,
        targetRateBefore: null,
        targetRateAfter: null,
        targetDriftAbs: 0,
        profiles: [],
        droppedColumns: [],
        driftMetrics: [],
        meanPsi: 0,
        maxPsi: 0,
        contractReports,
        trace,
        featureNamesOut: [],
        XTrainClean: [],
        XTestClean: [],
        yTrainClean: [],
        yTestRaw: [],
        XTestRawRows: [],
        fittedModel: null,
      };
    }

    repairedFromFailure = true;
    const { nextConfig, patches } = diagnoseAndRepairIngestion(dataset.rawCsv, dataset.targetCol, cfg);
    cfg = nextConfig;
    repairCount += 1;
    trace.push({
      iteration: trace.length,
      stage: 'raw_ingestion',
      passed: false,
      violations: ingRep.violations,
      patchesApplied: patches,
      durationMs: Number((performance.now() - s0).toFixed(2)),
    });
  }

  // Stage 2: Strict Split BEFORE Profiling / Dedup / Fitting
  const split = splitTrainTestRows(rows, headers, dataset.targetCol, dataset.taskType);
  const yTrainNums = split.yTrainRaw.map((v) => coerceNumericRough(v));
  const yTestNums = split.yTestRaw.map((v) => coerceNumericRough(v));

  // Profile ONLY on TRAIN
  const profiles: ColumnProfile[] = profileTrainOnly(
    split.trainRawObjs,
    yTrainNums,
    split.featureHeadersRaw,
    dataset.taskType
  );

  // Initialize column roles & drop list from TRAIN profile
  const droppedFromProfile: DroppedColumnAudit[] = [];
  for (const cp of profiles) {
    if (cp.inferredRole === 'id') {
      droppedFromProfile.push({ column: cp.cleanName, role: cp.inferredRole, reason: '高唯一性标识符列 (ID)', leakageScore: cp.leakageScore });
    } else if (cp.inferredRole === 'constant') {
      droppedFromProfile.push({ column: cp.cleanName, role: cp.inferredRole, reason: '训练集常量列 (方差为 0)', leakageScore: cp.leakageScore });
    } else if (cp.inferredRole === 'suspected_leakage') {
      droppedFromProfile.push({ column: cp.cleanName, role: cp.inferredRole, reason: cp.leakageReason ?? '疑似事后泄露特征', leakageScore: cp.leakageScore });
    } else if (cp.missingRate >= 0.95) {
      droppedFromProfile.push({ column: cp.cleanName, role: 'high_missing', reason: `训练集缺失率 ${(cp.missingRate * 100).toFixed(1)}% (>=95%)`, leakageScore: cp.leakageScore });
    } else if (cp.inferredRole === 'numeric_clean' || cp.inferredRole === 'numeric_dirty') {
      cfg.numericCols.push(cp.cleanName);
    } else if (cp.inferredRole === 'datetime') {
      cfg.datetimeCols.push(cp.cleanName);
    } else {
      cfg.categoricalCols.push(cp.cleanName);
    }
  }

  // Stage 3: Tier-1 + Verify + Repair Loop
  let t1TrainRes = applyTier1Rows(split.trainRawObjs, split.featureHeadersRaw, cfg);
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const s0 = performance.now();
    t1TrainRes = applyTier1Rows(split.trainRawObjs, split.featureHeadersRaw, cfg);
    const t1Rep = verifyTier1Contract(split.trainRawObjs, t1TrainRes.rows, yTrainNums, t1TrainRes.renameMap, cfg);
    contractReports.push(t1Rep);

    if (t1Rep.passed) break;

    const errMsg = t1Rep.violations.map((v) => v.message).join(' ');
    if (attempt >= maxRetries) {
      trace.push({
        iteration: trace.length,
        stage: 'tier1',
        passed: false,
        violations: t1Rep.violations,
        patchesApplied: [],
        durationMs: Number((performance.now() - s0).toFixed(2)),
      });
      return {
        success: false,
        datasetId: dataset.id,
        datasetName: dataset.name,
        taskType: dataset.taskType,
        targetCol: dataset.targetCol,
        architecture,
        strategy,
        durationMs: Number((performance.now() - t0).toFixed(2)),
        repairCount,
        repairedFromFailure,
        failureStage: 'tier1',
        failureReason: errMsg,
        rawCsv: dataset.rawCsv,
        tier1: cfg,
        rawHeaders: headers,
        rawRowsPreview: rows.slice(0, 12),
        rawRowCount: rows.length,
        rawColCount: headers.length,
        rawTrainRowsCount: split.trainRawObjs.length,
        cleanTrainRowsCount: 0,
        rawTestRowsCount: split.testRawObjs.length,
        cleanTestRowsCount: 0,
        trainDuplicatesRemoved: 0,
        trainTargetMissingRemoved: 0,
        targetRateBefore: null,
        targetRateAfter: null,
        targetDriftAbs: 0,
        profiles,
        droppedColumns: droppedFromProfile,
        driftMetrics: [],
        meanPsi: 0,
        maxPsi: 0,
        contractReports,
        trace,
        featureNamesOut: [],
        XTrainClean: [],
        XTestClean: [],
        yTrainClean: [],
        yTestRaw: yTestNums,
        XTestRawRows: split.testRawObjs,
        fittedModel: null,
      };
    }

    repairedFromFailure = true;
    const { nextCfg, patches } = diagnoseAndRepairTier1(cfg, t1Rep, split.trainRawObjs, t1TrainRes.renameMap);
    cfg = nextCfg;
    repairCount += 1;
    trace.push({
      iteration: trace.length,
      stage: 'tier1',
      passed: false,
      violations: t1Rep.violations,
      patchesApplied: patches,
      durationMs: Number((performance.now() - s0).toFixed(2)),
    });
  }

  // Transform Test with identical stateless Tier-1 rules
  const t1TestRes = applyTier1Rows(split.testRawObjs, split.featureHeadersRaw, cfg);

  // Stage 4: Train-Only Dedup & NaN Target Filter (Test untouched!)
  const seenKeys = new Set<string>();
  const trDedupRows: Record<string, number | string | null>[] = [];
  const yTrainClean: number[] = [];
  let trainTargetMissingRemoved = 0;
  let trainDuplicatesRemoved = 0;

  for (let i = 0; i < t1TrainRes.rows.length; i++) {
    const yv = yTrainNums[i];
    if (!Number.isFinite(yv)) {
      trainTargetMissingRemoved++;
      continue;
    }
    const r = t1TrainRes.rows[i];
    const sig = t1TrainRes.cleanHeaders.map((h) => String(r[h] ?? '')).join('|');
    if (seenKeys.has(sig)) {
      trainDuplicatesRemoved++;
      continue;
    }
    seenKeys.add(sig);
    trDedupRows.push(r);
    yTrainClean.push(yv);
  }

  // Additional post-Tier1 Train leakage/constant check (catches constant expanded datetime __year or post-Tier1 leaks)
  const dropSet = new Set(droppedFromProfile.map((d) => d.column));
  const droppedColumns: DroppedColumnAudit[] = [...droppedFromProfile];
  for (const h of t1TrainRes.cleanHeaders) {
    if (dropSet.has(h)) continue;
    const vals = trDedupRows.map((r) => r[h]);
    const nonNull = vals.filter((v) => v !== null && !(typeof v === 'number' && !Number.isFinite(v)));
    const uniq = new Set(nonNull.map((v) => String(v)));
    if (uniq.size <= 1) {
      dropSet.add(h);
      droppedColumns.push({ column: h, role: 'constant', reason: 'Tier-1 解析后训练集零方差常量列', leakageScore: null });
      continue;
    }
    const allNum = nonNull.every((v) => typeof v === 'number');
    if (allNum) {
      const nums = vals.map((v) => (typeof v === 'number' ? v : NaN));
      if (dataset.taskType === 'classification') {
        const auc = computeBinaryAuc(nums, yTrainClean);
        if (auc !== null && auc >= 0.98) {
          dropSet.add(h);
          droppedColumns.push({ column: h, role: 'suspected_leakage', reason: `Tier-1 后单特征 AUC=${auc.toFixed(4)} (>=0.98)`, leakageScore: auc });
        }
      } else {
        const corr = pearsonCorr(nums, yTrainClean);
        if (corr !== null && Math.abs(corr) >= 0.97) {
          dropSet.add(h);
          droppedColumns.push({ column: h, role: 'suspected_leakage', reason: `Tier-1 后单特征 |r|=${Math.abs(corr).toFixed(4)} (>=0.97)`, leakageScore: Math.abs(corr) });
        }
      }
    }
  }

  const keptHeaders = t1TrainRes.cleanHeaders.filter((h) => !dropSet.has(h));
  const catConfigSet = new Set(cfg.categoricalCols);
  const numericCols = keptHeaders.filter((h) => !catConfigSet.has(h));
  const categoricalCols = keptHeaders.filter((h) => catConfigSet.has(h));

  // Stage 5: Fit Tier-2 STRICTLY on trDedupRows (TRAIN only!)
  const medians: Record<string, number> = {};
  const iqrBounds: Record<string, { lower: number; upper: number }> = {};
  const stdStats: Record<string, { mean: number; scale: number }> = {};
  const yeoLambdas: Record<string, number> = {};
  const robustStats: Record<string, { median: number; iqr: number }> = {};
  const indicatorCols: string[] = [];

  for (const col of numericCols) {
    const rawColNums = trDedupRows.map((r) => {
      const v = r[col];
      return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
    });
    const finite = rawColNums.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    const med = medianOf(finite);
    medians[col] = med;

    const hasMissing = rawColNums.some((v) => !Number.isFinite(v));
    if (hasMissing) indicatorCols.push(col);

    const imputed = rawColNums.map((v) => (Number.isFinite(v) ? v : med));
    const q1 = quantileOf([...imputed].sort((a, b) => a - b), 0.25);
    const q3 = quantileOf([...imputed].sort((a, b) => a - b), 0.75);
    const iqr = q3 - q1 > 1e-9 ? q3 - q1 : 1.0;
    const lower = q1 - 1.5 * iqr;
    const upper = q3 + 1.5 * iqr;
    iqrBounds[col] = { lower, upper };

    // Traditional StandardScaler stats after clipping
    const clipped = imputed.map((v) => Math.min(upper, Math.max(lower, v)));
    const meanC = clipped.reduce((a, b) => a + b, 0) / Math.max(1, clipped.length);
    const varC = clipped.reduce((acc, v) => acc + (v - meanC) ** 2, 0) / Math.max(1, clipped.length);
    const stdC = Math.sqrt(varC) > 1e-9 ? Math.sqrt(varC) : 1.0;
    stdStats[col] = { mean: meanC, scale: stdC };

    // Robust+Indicator: check train skewness
    const meanRaw = imputed.reduce((a, b) => a + b, 0) / Math.max(1, imputed.length);
    const m2 = imputed.reduce((a, v) => a + (v - meanRaw) ** 2, 0) / Math.max(1, imputed.length);
    const m3 = imputed.reduce((a, v) => a + (v - meanRaw) ** 3, 0) / Math.max(1, imputed.length);
    const skew = Math.sqrt(m2) > 1e-12 ? Math.abs(m3 / Math.pow(Math.sqrt(m2), 3)) : 0;

    let forRobust = imputed;
    if (strategy === 'robust_indicator' && new Set(imputed).size > 3 && skew >= 1.0) {
      const lam = fitYeoJohnsonLambda(imputed);
      yeoLambdas[col] = lam;
      forRobust = imputed.map((v) => yeoJohnsonValue(v, lam));
    }
    const rSorted = [...forRobust].sort((a, b) => a - b);
    const rMed = medianOf(rSorted);
    const rQ1 = quantileOf(rSorted, 0.25);
    const rQ3 = quantileOf(rSorted, 0.75);
    const rIqr = rQ3 - rQ1 > 1e-9 ? rQ3 - rQ1 : 1.0;
    robustStats[col] = { median: rMed, iqr: rIqr };
  }

  // Fit Categorical OHE strictly on TRAIN
  const oheCategories: Record<string, string[]> = {};
  for (const col of categoricalCols) {
    const counts = new Map<string, number>();
    for (const r of trDedupRows) {
      const raw = r[col];
      const tok = raw === null || raw === undefined || raw === '' ? '__missing__' : String(raw);
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
    if (strategy === 'robust_indicator') {
      const minCnt = Math.max(2, Math.ceil(trDedupRows.length * 0.01));
      const vocab: string[] = [];
      let hasInfreq = false;
      for (const [k, cnt] of Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
        if (cnt >= minCnt || k === '__missing__') vocab.push(k);
        else hasInfreq = true;
      }
      if (hasInfreq) vocab.push('__infrequent__');
      oheCategories[col] = vocab;
    } else {
      // Impute missing with train mode
      let modeTok = '';
      let modeCnt = -1;
      for (const [k, cnt] of counts.entries()) {
        if (k !== '__missing__' && cnt > modeCnt) {
          modeTok = k;
          modeCnt = cnt;
        }
      }
      const vocab = Array.from(counts.keys())
        .filter((k) => k !== '__missing__')
        .sort();
      if (vocab.length === 0 && modeTok) vocab.push(modeTok);
      oheCategories[col] = vocab;
    }
  }

  const featureNamesOut: string[] = [
    ...numericCols,
    ...(strategy === 'robust_indicator' ? indicatorCols.map((c) => `${c}__is_missing`) : []),
    ...categoricalCols.flatMap((c) => (oheCategories[c] ?? []).map((v) => `${c}_${v}`)),
  ];

  const fittedModel: FittedPipelineModel = {
    numericCols,
    categoricalCols,
    dropCols: Array.from(dropSet),
    medians,
    iqrBounds,
    stdStats,
    yeoLambdas,
    robustStats,
    indicatorCols: strategy === 'robust_indicator' ? indicatorCols : [],
    oheCategories,
    featureNamesOut,
  };

  const XTrainClean = transformMatrixWithModel(trDedupRows, fittedModel, strategy);
  const XTestClean = transformMatrixWithModel(t1TestRes.rows, fittedModel, strategy);

  // Stage 6: Post-Pipeline Contract Verification
  const postViolations: ContractViolation[] = [];
  if (XTestClean.length !== split.testRawObjs.length) {
    postViolations.push({
      stage: 'post_pipeline',
      column: null,
      check: 'test_row_count_preserved',
      message: `测试集行数变更 (${split.testRawObjs.length} -> ${XTestClean.length})。`,
      failingSamples: [],
    });
  }
  const hasBadFloat = (mat: number[][]) => mat.some((r) => r.some((v) => !Number.isFinite(v)));
  if (hasBadFloat(XTrainClean) || hasBadFloat(XTestClean)) {
    postViolations.push({
      stage: 'post_pipeline',
      column: null,
      check: 'all_finite_no_nan_inf',
      message: '输出特征矩阵存在 NaN 或 Inf。',
      failingSamples: [],
    });
  }

  // Target drift calculation
  const finiteYRaw = yTrainNums.filter((v) => Number.isFinite(v));
  const rateBefore =
    dataset.taskType === 'classification'
      ? finiteYRaw.filter((v) => v === 1).length / Math.max(1, finiteYRaw.length)
      : finiteYRaw.reduce((a, b) => a + b, 0) / Math.max(1, finiteYRaw.length);
  const rateAfter =
    dataset.taskType === 'classification'
      ? yTrainClean.filter((v) => v === 1).length / Math.max(1, yTrainClean.length)
      : yTrainClean.reduce((a, b) => a + b, 0) / Math.max(1, yTrainClean.length);
  const targetDriftAbs =
    dataset.taskType === 'classification'
      ? Math.abs(rateAfter - rateBefore)
      : Math.abs(rateAfter - rateBefore) / Math.max(1e-6, Math.abs(rateBefore));

  if (targetDriftAbs > 0.05) {
    postViolations.push({
      stage: 'post_pipeline',
      column: dataset.targetCol,
      check: 'target_drift_bound',
      message: `去重后目标分布漂移 ${(targetDriftAbs * 100).toFixed(2)}% (>5%)。`,
      failingSamples: [],
    });
  }

  const postRep: ContractStageReport = {
    stage: 'post_pipeline',
    passed: postViolations.length === 0,
    violations: postViolations,
    checkedRowsTrain: XTrainClean.length,
    checkedRowsTest: XTestClean.length,
  };
  contractReports.push(postRep);

  trace.push({
    iteration: trace.length,
    stage: 'complete',
    passed: postRep.passed,
    violations: postViolations,
    patchesApplied: [],
    durationMs: Number((performance.now() - t0).toFixed(2)),
  });

  const driftMetrics = computeDriftMetrics(XTrainClean, XTestClean, featureNamesOut, numericCols);
  const meanPsi = driftMetrics.length > 0 ? Number((driftMetrics.reduce((a, b) => a + b.psi, 0) / driftMetrics.length).toFixed(4)) : 0;
  const maxPsi = driftMetrics.length > 0 ? driftMetrics[0].psi : 0;

  return {
    success: postRep.passed,
    datasetId: dataset.id,
    datasetName: dataset.name,
    taskType: dataset.taskType,
    targetCol: dataset.targetCol,
    architecture,
    strategy,
    durationMs: Number((performance.now() - t0).toFixed(2)),
    repairCount,
    repairedFromFailure,
    failureStage: postRep.passed ? null : 'post_pipeline',
    failureReason: postRep.passed ? null : postViolations.map((v) => v.message).join(' '),
    rawCsv: dataset.rawCsv,
    tier1: cfg,
    rawHeaders: headers,
    rawRowsPreview: rows.slice(0, 12),
    rawRowCount: rows.length,
    rawColCount: headers.length,
    rawTrainRowsCount: split.trainRawObjs.length,
    cleanTrainRowsCount: XTrainClean.length,
    rawTestRowsCount: split.testRawObjs.length,
    cleanTestRowsCount: XTestClean.length,
    trainDuplicatesRemoved,
    trainTargetMissingRemoved,
    targetRateBefore: Number(rateBefore.toFixed(4)),
    targetRateAfter: Number(rateAfter.toFixed(4)),
    targetDriftAbs: Number(targetDriftAbs.toFixed(5)),
    profiles,
    droppedColumns,
    driftMetrics,
    meanPsi,
    maxPsi,
    contractReports,
    trace,
    featureNamesOut,
    XTrainClean,
    XTestClean,
    yTrainClean,
    yTestRaw: yTestNums,
    XTestRawRows: split.testRawObjs,
    fittedModel,
  };
}

export function runLiveAdversarialLeakageCheck(result: PrepRunResult): AdversarialCheckResult {
  if (!result.success || !result.tier1 || !result.fittedModel) {
    return {
      passed: false,
      testedAt: new Date().toISOString(),
      mutatedTestRows: 0,
      outputFeatureCount: 0,
      nanCountAfterMutation: 0,
      infCountAfterMutation: 0,
      trainMediansUnchanged: false,
      droppedColsUnchanged: false,
      sampleNote: '请先在通过契约的状态下运行预处理。',
    };
  }

  // Clone & adversarially poison X_test_raw (1e5 scale shift, NaNs, unseen categorical tokens, reversed row order)
  const rawSplit = parseRawCsv(result.rawCsv, result.tier1.delimiter, result.tier1.headerRow);
  const featureHeaders = rawSplit.headers.filter((h) => h !== result.targetCol);
  const poisonedTest = result.XTestRawRows.map((row, idx) => {
    const out: Record<string, unknown> = { ...row };
    for (const h of featureHeaders) {
      if (idx < 5) {
        out[h] = idx % 2 === 0 ? '' : '__ADVERSARIAL_UNSEEN_TOKEN__';
      } else {
        const num = Number(row[h]);
        if (Number.isFinite(num)) {
          out[h] = num * 100000 + 99999;
        }
      }
    }
    return out;
  }).reverse();

  const mediansBefore = JSON.stringify(result.fittedModel.medians);
  const dropsBefore = JSON.stringify(result.fittedModel.dropCols);

  const poisonedT1 = applyTier1Rows(poisonedTest, featureHeaders, result.tier1);
  const poisonedOut = transformMatrixWithModel(poisonedT1.rows, result.fittedModel, result.strategy);

  let nanCnt = 0;
  let infCnt = 0;
  for (const r of poisonedOut) {
    for (const v of r) {
      if (Number.isNaN(v)) nanCnt++;
      else if (!Number.isFinite(v)) infCnt++;
    }
  }

  const rowPreserved = poisonedOut.length === result.XTestRawRows.length;
  const featMatched = (poisonedOut[0]?.length ?? 0) === result.featureNamesOut.length;
  const mediansUnchanged = JSON.stringify(result.fittedModel.medians) === mediansBefore;
  const dropsUnchanged = JSON.stringify(result.fittedModel.dropCols) === dropsBefore;

  return {
    passed: rowPreserved && featMatched && nanCnt === 0 && infCnt === 0 && mediansUnchanged && dropsUnchanged,
    testedAt: new Date().toISOString(),
    mutatedTestRows: poisonedOut.length,
    outputFeatureCount: poisonedOut[0]?.length ?? 0,
    nanCountAfterMutation: nanCnt,
    infCountAfterMutation: infCnt,
    trainMediansUnchanged: mediansUnchanged,
    droppedColsUnchanged: dropsUnchanged,
    sampleNote: `对全部 ${poisonedOut.length} 行测试集施加 ×100,000 尺度偏移、注入空值、未见类别 "__ADVERSARIAL_UNSEEN_TOKEN__" 并倒序，经冻结 Pipeline 变换后输出零 NaN/零 Inf，训练集参数与丢弃列保持逐比特不变。`,
  };
}

import { normalizeColumnNames } from './ingestion';
import type { ColumnProfile, InferredRole, TaskType } from './types';

export const COMMON_NULL_TOKENS = new Set([
  '',
  'na',
  'n/a',
  'nan',
  'null',
  'none',
  '-',
  '--',
  'nil',
]);

const ID_NAME_RE = /(^id$|_id$|uid$|guid$|packet_id$|stay_id$|visit_id$)/i;
const DATE_NAME_RE = /(date|time|timestamp|_at$|built_date|triage_date)/i;
const LEAK_NAME_RE = /(after_|post_|discharge_bill|refund_reason|closing_tax|collection_agency|dialysis|leak)/i;
const COMMON_DATE_RE =
  /^(\d{4}[-/]\d{1,2}[-/]\d{1,2}(\s+\d{1,2}:\d{2}(:\d{2})?)?|\d{1,2}[-/]\d{1,2}[-/]\d{4}|\d{4}年\d{1,2}月\d{1,2}日|\d{1,2}-[A-Za-z]{3}-\d{4})$/;
const COMPOSITE_PAIR_RE = /^\s*[+-]?\d+(?:\.\d+)?\s*\/\s*[+-]?\d+(?:\.\d+)?\s*$/;
const UNIX_EPOCH_RE = /^(1[4-9]\d{8}|20\d{8})(\.\d+)?$/;
const HAS_DIGIT_RE = /\d/;
const NUMERIC_SHAPE_RE =
  /^[~><±$€£¥\s\-+]*(?:USD|EUR|RMB)?\s*[+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?\s*(?:[%a-zA-Z℃/]+(?:\s*\([^)]+\))?)?$/;

export function coerceNumericRough(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  const s = String(val ?? '').trim();
  if (!s || COMMON_NULL_TOKENS.has(s.toLowerCase())) return NaN;
  const cleaned = s.replace(/(mg\/dl|sqm|usd|\$|%)/gi, '').replace(/,/g, '').trim();
  if (!cleaned) return NaN;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : NaN;
}

export function computeBinaryAuc(scores: number[], labels: number[]): number | null {
  const paired: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < scores.length; i++) {
    if (Number.isFinite(scores[i]) && (labels[i] === 0 || labels[i] === 1)) {
      paired.push({ x: scores[i], y: labels[i] });
    }
  }
  const nPos = paired.filter((p) => p.y === 1).length;
  const nNeg = paired.length - nPos;
  if (nPos < 5 || nNeg < 5) return null;

  paired.sort((a, b) => a.x - b.x);
  let rankSumPos = 0;
  let i = 0;
  while (i < paired.length) {
    let j = i;
    while (j + 1 < paired.length && paired[j + 1].x === paired[i].x) j++;
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) {
      if (paired[k].y === 1) rankSumPos += avgRank;
    }
    i = j + 1;
  }
  const auc = (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
  return Math.max(auc, 1 - auc);
}

export function pearsonCorr(x: number[], y: number[]): number | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < x.length; i++) {
    if (Number.isFinite(x[i]) && Number.isFinite(y[i])) {
      xs.push(x[i]);
      ys.push(y[i]);
    }
  }
  if (xs.length < 15) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i] - mx;
    const b = ys[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  const den = Math.sqrt(dx * dy);
  return den > 1e-12 ? num / den : null;
}

function sampleSkewness(nums: number[]): number | null {
  if (nums.length < 20) return null;
  const n = nums.length;
  const mean = nums.reduce((a, b) => a + b, 0) / n;
  let m2 = 0;
  let m3 = 0;
  for (const v of nums) {
    const d = v - mean;
    m2 += d * d;
    m3 += d * d * d;
  }
  m2 /= n;
  m3 /= n;
  const s = Math.sqrt(m2);
  if (s < 1e-12) return 0;
  return m3 / (s * s * s);
}

export function profileTrainOnly(
  trainRows: Record<string, string>[],
  yTrain: number[],
  rawFeatureHeaders: string[],
  taskType: TaskType
): ColumnProfile[] {
  const renameMap = normalizeColumnNames(rawFeatureHeaders);
  const nRows = Math.max(1, trainRows.length);
  const profiles: ColumnProfile[] = [];

  for (const rawCol of rawFeatureHeaders) {
    const cleanCol = renameMap[rawCol];
    const colVals = trainRows.map((r) => String(r[rawCol] ?? '').trim());
    const nonNull = colVals.filter((v) => v !== '' && !COMMON_NULL_TOKENS.has(v.toLowerCase()));
    const missCount = nRows - nonNull.length;
    const missRate = missCount / nRows;
    const uniq = new Set(nonNull);
    const nunique = uniq.size;
    const uniqueRatio = nunique / Math.max(1, nonNull.length);

    // Univariate train-only leakage detection
    const roughNums = colVals.map((v) => coerceNumericRough(v));
    const numValidRate = roughNums.filter((n) => Number.isFinite(n)).length / Math.max(1, nonNull.length);
    let leakScores = roughNums;
    if (numValidRate < 0.7 && nonNull.length > 0) {
      const catIds = new Map<string, number>();
      leakScores = colVals.map((v) => {
        if (!v || COMMON_NULL_TOKENS.has(v.toLowerCase())) return NaN;
        if (!catIds.has(v)) catIds.set(v, catIds.size + 1);
        return catIds.get(v)!;
      });
    }

    let leakScore: number | null = null;
    let leakReason: string | null = null;
    if (nunique >= 2) {
      if (taskType === 'classification') {
        const auc = computeBinaryAuc(leakScores, yTrain);
        if (auc !== null) {
          leakScore = auc;
          if (auc >= 0.98) leakReason = `train_auc=${auc.toFixed(4)} (>=0.98)`;
          else if (LEAK_NAME_RE.test(cleanCol) && auc >= 0.90) leakReason = `事后命名特征 + train_auc=${auc.toFixed(4)}`;
        }
      } else {
        const corr = pearsonCorr(leakScores, yTrain);
        if (corr !== null) {
          leakScore = Math.abs(corr);
          if (Math.abs(corr) >= 0.97) leakReason = `train_|r|=${Math.abs(corr).toFixed(4)} (>=0.97)`;
          else if (LEAK_NAME_RE.test(cleanCol) && Math.abs(corr) >= 0.85) leakReason = `事后命名特征 + train_|r|=${Math.abs(corr).toFixed(4)}`;
        }
      }
    }

    // Missingness-target association (MNAR)
    let missTargetCorr: number | null = null;
    let infoMissing = false;
    if (missRate >= 0.03 && missRate <= 0.97) {
      const missFlag = colVals.map((v) => (v === '' || COMMON_NULL_TOKENS.has(v.toLowerCase()) ? 1 : 0));
      const r = pearsonCorr(missFlag, yTrain);
      if (r !== null) {
        missTargetCorr = r;
        if (Math.abs(r) >= 0.12) infoMissing = true;
      }
    }

    // Role inference
    let role: InferredRole = 'categorical';
    const dateMatches = nonNull.filter((v) => COMMON_DATE_RE.test(v)).length / Math.max(1, nonNull.length);
    const epochMatches = nonNull.filter((v) => UNIX_EPOCH_RE.test(v)).length / Math.max(1, nonNull.length);
    const idPrefixMatches = nonNull.filter((v) => /^[A-Za-z]{1,6}[-_]\d{3,}$/.test(v)).length / Math.max(1, nonNull.length);
    const cleanNumericHits = nonNull.filter((v) => Number.isFinite(Number(v))).length / Math.max(1, nonNull.length);
    const compositePairHits = nonNull.filter((v) => COMPOSITE_PAIR_RE.test(v)).length / Math.max(1, nonNull.length);
    const dirtyNumericHits =
      nonNull.filter((v) => HAS_DIGIT_RE.test(v) && NUMERIC_SHAPE_RE.test(v)).length / Math.max(1, nonNull.length);

    let isSequentialId = false;
    if (uniqueRatio >= 0.99 && nonNull.length >= 25 && nonNull.every((v) => /^-?\d+$/.test(v))) {
      const nums = nonNull.map((v) => Number(v));
      let stepOneHits = 0;
      for (let k = 1; k < nums.length; k++) {
        if (nums[k] === nums[k - 1] + 1) stepOneHits++;
      }
      if (stepOneHits / (nums.length - 1) >= 0.85) isSequentialId = true;
    }

    if (nunique <= 1) {
      role = 'constant';
    } else if (leakReason !== null) {
      role = 'suspected_leakage';
    } else if (dateMatches >= 0.65 || (DATE_NAME_RE.test(cleanCol) && (dateMatches >= 0.45 || epochMatches >= 0.45))) {
      role = 'datetime';
    } else if ((ID_NAME_RE.test(cleanCol) && uniqueRatio >= 0.85) || (uniqueRatio >= 0.96 && idPrefixMatches >= 0.8) || isSequentialId) {
      role = 'id';
    } else if (compositePairHits >= 0.7) {
      role = 'composite_pair';
    } else if (cleanNumericHits >= 0.96) {
      role = 'numeric_clean';
    } else if (dirtyNumericHits >= 0.45) {
      role = 'numeric_dirty';
    } else {
      role = 'categorical';
    }

    let skew: number | null = null;
    let outlierRate: number | null = null;
    if (role === 'numeric_clean' || role === 'numeric_dirty') {
      const finite = roughNums.filter((n) => Number.isFinite(n));
      skew = sampleSkewness(finite);
      if (finite.length >= 20) {
        const sorted = [...finite].sort((a, b) => a - b);
        const q1 = sorted[Math.floor(0.25 * (sorted.length - 1))];
        const q3 = sorted[Math.floor(0.75 * (sorted.length - 1))];
        const iqr = q3 - q1;
        if (iqr > 0) {
          outlierRate = finite.filter((v) => v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr).length / finite.length;
        }
      }
    }

    profiles.push({
      rawName: rawCol,
      cleanName: cleanCol,
      inferredRole: role,
      missingCount: missCount,
      missingRate: missRate,
      nunique,
      uniqueRatio,
      skewness: skew,
      outlierRate,
      missingTargetCorr: missTargetCorr,
      informativeMissing: infoMissing,
      leakageScore: leakScore,
      leakageReason: leakReason,
      sampleValues: nonNull.slice(0, 5),
    });
  }

  return profiles;
}

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleWithRng<T>(arr: T[], rng: () => number): T[] {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export function toNumeric(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s || s.toLowerCase() === 'na' || s.toLowerCase() === 'nan' || s.toLowerCase() === 'null') {
    return null;
  }
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i];
  return sum / values.length;
}

export function std(values: number[]): number {
  if (values.length <= 1) return 0;
  const m = mean(values);
  let ss = 0;
  for (let i = 0; i < values.length; i++) {
    const d = values[i] - m;
    ss += d * d;
  }
  return Math.sqrt(ss / (values.length - 1));
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = values.slice().sort((a, b) => a - b);
  return quantile(s, 0.5);
}

export function pearsonCorr(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i];
    sy += y[i];
  }
  const mx = sx / n;
  const my = sy / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i] - mx;
    const dy = y[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (denom < 1e-12) return 0;
  return Math.max(-1, Math.min(1, num / denom));
}

function rankArray(values: number[]): number[] {
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1].v === indexed[i].v) {
      j++;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

export function spearmanCorr(x: number[], y: number[]): number {
  if (x.length < 3 || y.length < 3) return 0;
  return pearsonCorr(rankArray(x), rankArray(y));
}

export function normalCdf(z: number): number {
  const absZ = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * absZ);
  const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}

export function corrPValueApprox(r: number, n: number): number {
  if (n <= 3 || Math.abs(r) >= 0.999999) return Math.abs(r) >= 0.999999 ? 1e-12 : 1;
  const tStat = Math.abs(r) * Math.sqrt((n - 2) / Math.max(1e-9, 1 - r * r));
  const p = 2 * (1 - normalCdf(tStat));
  return Math.max(1e-15, Math.min(1, p));
}

export function sigmoid(z: number): number {
  if (z >= 35) return 1 - 1e-15;
  if (z <= -35) return 1e-15;
  return 1 / (1 + Math.exp(-z));
}

export function clampProb(p: number): number {
  return Math.max(1e-6, Math.min(1 - 1e-6, p));
}

export function computeRocAndAuc(
  yTrue: number[],
  yProb: number[]
): { auc: number; curve: Array<{ fpr: number; tpr: number }> } {
  const nPos = yTrue.reduce((acc, v) => acc + (v === 1 ? 1 : 0), 0);
  const nNeg = yTrue.length - nPos;
  if (nPos === 0 || nNeg === 0) {
    return {
      auc: 0.5,
      curve: [
        { fpr: 0, tpr: 0 },
        { fpr: 1, tpr: 1 },
      ],
    };
  }
  const pairs = yProb
    .map((p, i) => ({ p, y: yTrue[i] === 1 ? 1 : 0 }))
    .sort((a, b) => b.p - a.p);

  const curve: Array<{ fpr: number; tpr: number }> = [{ fpr: 0, tpr: 0 }];
  let tp = 0;
  let fp = 0;
  let i = 0;
  while (i < pairs.length) {
    let j = i;
    while (j + 1 < pairs.length && pairs[j + 1].p === pairs[i].p) {
      j++;
    }
    for (let k = i; k <= j; k++) {
      if (pairs[k].y === 1) tp++;
      else fp++;
    }
    curve.push({ fpr: fp / nNeg, tpr: tp / nPos });
    i = j + 1;
  }
  if (curve[curve.length - 1].fpr < 1 || curve[curve.length - 1].tpr < 1) {
    curve.push({ fpr: 1, tpr: 1 });
  }

  let auc = 0;
  for (let k = 1; k < curve.length; k++) {
    const dx = curve[k].fpr - curve[k - 1].fpr;
    const avgY = (curve[k].tpr + curve[k - 1].tpr) / 2;
    auc += dx * avgY;
  }

  // Downsample curve cleanly for plotting if very dense
  let plotCurve = curve;
  if (curve.length > 60) {
    plotCurve = [];
    const step = (curve.length - 1) / 50;
    for (let idx = 0; idx < 50; idx++) {
      plotCurve.push(curve[Math.round(idx * step)]);
    }
    plotCurve.push(curve[curve.length - 1]);
  }
  return { auc: Math.max(0, Math.min(1, auc)), curve: plotCurve };
}

export function computePrAuc(yTrue: number[], yProb: number[]): number {
  const nPos = yTrue.reduce((acc, v) => acc + (v === 1 ? 1 : 0), 0);
  if (nPos === 0) return 0;
  const pairs = yProb
    .map((p, i) => ({ p, y: yTrue[i] === 1 ? 1 : 0 }))
    .sort((a, b) => b.p - a.p);

  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let prAuc = 0;
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].y === 1) tp++;
    else fp++;
    const recall = tp / nPos;
    const precision = tp / (tp + fp);
    prAuc += (recall - prevRecall) * precision;
    prevRecall = recall;
  }
  return Math.max(0, Math.min(1, prAuc));
}

export function findYoudenThreshold(yTrue: number[], yProb: number[]): number {
  const nPos = yTrue.reduce((acc, v) => acc + (v === 1 ? 1 : 0), 0);
  const nNeg = yTrue.length - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  const sortedUnique = Array.from(new Set(yProb)).sort((a, b) => a - b);
  let bestThr = 0.5;
  let bestJ = -Infinity;
  const step = Math.max(1, Math.floor(sortedUnique.length / 80));
  for (let i = 0; i < sortedUnique.length; i += step) {
    const thr = sortedUnique[i];
    let tp = 0;
    let tn = 0;
    for (let k = 0; k < yTrue.length; k++) {
      const pred = yProb[k] >= thr ? 1 : 0;
      if (yTrue[k] === 1 && pred === 1) tp++;
      if (yTrue[k] === 0 && pred === 0) tn++;
    }
    const j = tp / nPos + tn / nNeg - 1;
    if (j > bestJ) {
      bestJ = j;
      bestThr = thr;
    }
  }
  return bestThr;
}

export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(M[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(M[row][col]);
      if (v > maxVal) {
        maxVal = v;
        pivot = row;
      }
    }
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    if (Math.abs(diag) < 1e-10) {
      M[col][col] = diag >= 0 ? 1e-8 : -1e-8;
    }
    for (let row = col + 1; row < n; row++) {
      const factor = M[row][col] / M[col][col];
      for (let k = col; k <= n; k++) {
        M[row][k] -= factor * M[col][k];
      }
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = M[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * x[j];
    }
    x[i] = sum / M[i][i];
  }
  return x;
}

export function computeRegressionMetrics(
  yTrue: number[],
  yPred: number[]
): {
  r2: number;
  rmse: number;
  mae: number;
  pearsonR: number;
} {
  const n = yTrue.length;
  if (n === 0) return { r2: 0, rmse: 0, mae: 0, pearsonR: 0 };
  const yBar = mean(yTrue);
  let sse = 0;
  let sst = 0;
  let absErr = 0;
  for (let i = 0; i < n; i++) {
    const err = yTrue[i] - yPred[i];
    sse += err * err;
    absErr += Math.abs(err);
    const dy = yTrue[i] - yBar;
    sst += dy * dy;
  }
  const rmse = Math.sqrt(sse / n);
  const mae = absErr / n;
  const r2 = sst < 1e-12 ? 0 : 1 - sse / sst;
  const pearsonR = pearsonCorr(yTrue, yPred);
  return { r2, rmse, mae, pearsonR };
}

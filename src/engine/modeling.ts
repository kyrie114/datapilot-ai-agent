import {
  clampProb,
  computePrAuc,
  computeRegressionMetrics,
  computeRocAndAuc,
  createRng,
  findYoudenThreshold,
  mean,
  median,
  shuffleWithRng,
  sigmoid,
  solveLinearSystem,
  std,
  toNumeric,
} from './math';
import type {
  ClassificationMetrics,
  DataRow,
  ModelBenchmarkItem,
  ModelConfig,
  RegressionMetrics,
  TaskType,
  TrainedBundle,
} from './types';

interface ScalerStats {
  medians: number[];
  means: number[];
  stds: number[];
}

function fitTrainImputerAndScaler(rawMatrix: Array<Array<number | null>>): {
  stats: ScalerStats;
  imputed: number[][];
} {
  const nRows = rawMatrix.length;
  const nCols = rawMatrix[0]?.length ?? 0;
  const medians = new Array<number>(nCols).fill(0);
  const means = new Array<number>(nCols).fill(0);
  const stds = new Array<number>(nCols).fill(1);

  for (let c = 0; c < nCols; c++) {
    const vals: number[] = [];
    for (let r = 0; r < nRows; r++) {
      const v = rawMatrix[r][c];
      if (v !== null && Number.isFinite(v)) vals.push(v);
    }
    medians[c] = vals.length > 0 ? median(vals) : 0;
  }

  const imputed = rawMatrix.map((row) =>
    row.map((v, c) => (v !== null && Number.isFinite(v) ? v : medians[c]))
  );

  for (let c = 0; c < nCols; c++) {
    const colVals = imputed.map((row) => row[c]);
    means[c] = mean(colVals);
    const s = std(colVals);
    stds[c] = s > 1e-8 ? s : 1;
  }

  return { stats: { medians, means, stds }, imputed };
}

function transformWithStats(
  rawMatrix: Array<Array<number | null>>,
  stats: ScalerStats,
  standardize: boolean
): number[][] {
  return rawMatrix.map((row) =>
    row.map((v, c) => {
      const val = v !== null && Number.isFinite(v) ? v : stats.medians[c];
      return standardize ? (val - stats.means[c]) / stats.stds[c] : val;
    })
  );
}

// --- Decision Tree (CART) for classification & regression ---
interface TreeNode {
  isLeaf: boolean;
  value: number;
  featureIdx?: number;
  threshold?: number;
  left?: TreeNode;
  right?: TreeNode;
}

function buildCartTree(
  X: number[][],
  y: number[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minSamplesLeaf: number,
  mode: 'gini' | 'mse',
  featureSubsetRatio: number,
  rng: () => number
): TreeNode {
  const n = indices.length;
  let sumY = 0;
  for (let i = 0; i < n; i++) sumY += y[indices[i]];
  const leafVal = n > 0 ? sumY / n : 0;

  if (depth >= maxDepth || n < minSamplesLeaf * 2) {
    return { isLeaf: true, value: leafVal };
  }

  // Check purity
  let allSame = true;
  const firstY = y[indices[0]];
  for (let i = 1; i < n; i++) {
    if (Math.abs(y[indices[i]] - firstY) > 1e-9) {
      allSame = false;
      break;
    }
  }
  if (allSame) {
    return { isLeaf: true, value: leafVal };
  }

  const nFeatures = X[0].length;
  let candidateFeatures: number[];
  if (featureSubsetRatio < 0.999) {
    const allF = Array.from({ length: nFeatures }, (_, i) => i);
    const k = Math.max(1, Math.round(nFeatures * featureSubsetRatio));
    candidateFeatures = shuffleWithRng(allF, rng).slice(0, k);
  } else {
    candidateFeatures = Array.from({ length: nFeatures }, (_, i) => i);
  }

  let bestScore = Infinity;
  let bestFeat = -1;
  let bestThr = 0;

  for (const f of candidateFeatures) {
    const pairs = indices.map((idx) => ({ x: X[idx][f], y: y[idx] })).sort((a, b) => a.x - b.x);
    if (pairs[pairs.length - 1].x - pairs[0].x < 1e-12) continue;

    // Candidate split thresholds (up to 24 quantiles for speed & stability)
    const step = Math.max(1, Math.floor(pairs.length / 24));
    let leftCount = 0;
    let leftSum = 0;
    let leftSqSum = 0;
    let totalSqSum = 0;
    for (let i = 0; i < n; i++) {
      totalSqSum += pairs[i].y * pairs[i].y;
    }

    let pIdx = 0;
    for (let i = 0; i < pairs.length - 1; i++) {
      const py = pairs[i].y;
      leftCount++;
      leftSum += py;
      leftSqSum += py * py;
      if (pairs[i + 1].x === pairs[i].x) continue;

      pIdx++;
      if (pairs.length > 30 && pIdx % step !== 0 && i < pairs.length - minSamplesLeaf) continue;
      const rightCount = n - leftCount;
      if (leftCount < minSamplesLeaf || rightCount < minSamplesLeaf) continue;

      const rightSum = sumY - leftSum;
      let score = Infinity;
      if (mode === 'gini') {
        const pL = leftSum / leftCount;
        const pR = rightSum / rightCount;
        const giniL = 1 - pL * pL - (1 - pL) * (1 - pL);
        const giniR = 1 - pR * pR - (1 - pR) * (1 - pR);
        score = (leftCount * giniL + rightCount * giniR) / n;
      } else {
        const rightSqSum = totalSqSum - leftSqSum;
        const sseL = leftSqSum - (leftSum * leftSum) / leftCount;
        const sseR = rightSqSum - (rightSum * rightSum) / rightCount;
        score = sseL + sseR;
      }

      if (score < bestScore) {
        bestScore = score;
        bestFeat = f;
        bestThr = (pairs[i].x + pairs[i + 1].x) / 2;
      }
    }
  }

  if (bestFeat === -1) {
    return { isLeaf: true, value: leafVal };
  }

  const leftIdx: number[] = [];
  const rightIdx: number[] = [];
  for (const idx of indices) {
    if (X[idx][bestFeat] <= bestThr) leftIdx.push(idx);
    else rightIdx.push(idx);
  }
  if (leftIdx.length === 0 || rightIdx.length === 0) {
    return { isLeaf: true, value: leafVal };
  }

  return {
    isLeaf: false,
    value: leafVal,
    featureIdx: bestFeat,
    threshold: bestThr,
    left: buildCartTree(X, y, leftIdx, depth + 1, maxDepth, minSamplesLeaf, mode, featureSubsetRatio, rng),
    right: buildCartTree(X, y, rightIdx, depth + 1, maxDepth, minSamplesLeaf, mode, featureSubsetRatio, rng),
  };
}

function predictTreeOne(node: TreeNode, x: number[]): number {
  let cur = node;
  while (!cur.isLeaf && cur.featureIdx !== undefined && cur.threshold !== undefined) {
    cur = x[cur.featureIdx] <= cur.threshold ? cur.left! : cur.right!;
  }
  return cur.value;
}

// --- Model Trainers ---
type PredictorFn = (X: number[][]) => number[];

function trainLogisticRegression(X: number[][], y: number[]): PredictorFn {
  const n = X.length;
  const d = X[0].length;
  const w = new Array<number>(d).fill(0);
  let b = 0;
  const lr = 0.08;
  const l2 = 0.03;
  const epochs = 260;

  for (let ep = 0; ep < epochs; ep++) {
    const gradW = new Array<number>(d).fill(0);
    let gradB = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const err = sigmoid(z) - y[i];
      gradB += err;
      for (let j = 0; j < d; j++) gradW[j] += err * X[i][j];
    }
    b -= (lr * gradB) / n;
    for (let j = 0; j < d; j++) {
      w[j] -= lr * (gradW[j] / n + l2 * w[j]);
    }
  }

  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * row[j];
      return clampProb(sigmoid(z));
    });
}

function trainDecisionTreeCls(X: number[][], y: number[], seed: number): PredictorFn {
  const rng = createRng(seed);
  const idx = Array.from({ length: X.length }, (_, i) => i);
  const tree = buildCartTree(X, y, idx, 0, 4, 5, 'gini', 1.0, rng);
  return (Xtest: number[][]) => Xtest.map((row) => clampProb(predictTreeOne(tree, row)));
}

function trainRandomForestCls(X: number[][], y: number[], seed: number, nTrees = 36): PredictorFn {
  const rng = createRng(seed);
  const n = X.length;
  const ratio = Math.min(1, Math.max(0.25, Math.sqrt(X[0].length) / X[0].length));
  const trees: TreeNode[] = [];
  for (let t = 0; t < nTrees; t++) {
    const bootIdx: number[] = [];
    for (let i = 0; i < n; i++) bootIdx.push(Math.floor(rng() * n));
    trees.push(buildCartTree(X, y, bootIdx, 0, 5, 3, 'gini', ratio, rng));
  }
  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let sum = 0;
      for (const tree of trees) sum += predictTreeOne(tree, row);
      return clampProb(sum / trees.length);
    });
}

function trainGbdtCls(X: number[][], y: number[], seed: number, nEstimators = 55): PredictorFn {
  const rng = createRng(seed);
  const n = X.length;
  const posRate = clampProb(mean(y));
  const baseLogOdds = Math.log(posRate / (1 - posRate));
  const f = new Array<number>(n).fill(baseLogOdds);
  const lr = 0.08;
  const trees: TreeNode[] = [];
  const allIdx = Array.from({ length: n }, (_, i) => i);

  for (let m = 0; m < nEstimators; m++) {
    const residuals = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      residuals[i] = y[i] - sigmoid(f[i]);
    }
    const subIdx = shuffleWithRng(allIdx, rng).slice(0, Math.max(10, Math.floor(n * 0.85)));
    const tree = buildCartTree(X, residuals, subIdx, 0, 2, 5, 'mse', 0.8, rng);
    trees.push(tree);
    for (let i = 0; i < n; i++) {
      // Scale gradient step gently for Bernoulli log-loss stability
      f[i] += lr * 2.2 * predictTreeOne(tree, X[i]);
    }
  }

  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let score = baseLogOdds;
      for (const tree of trees) score += lr * 2.2 * predictTreeOne(tree, row);
      return clampProb(sigmoid(score));
    });
}

function trainRidgeReg(X: number[][], y: number[], alpha = 2.0): PredictorFn {
  const n = X.length;
  const d = X[0].length;
  const yMean = mean(y);
  const A: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const b = new Array<number>(d).fill(0);

  for (let i = 0; i < n; i++) {
    const yc = y[i] - yMean;
    for (let j = 0; j < d; j++) {
      b[j] += X[i][j] * yc;
      for (let k = j; k < d; k++) {
        A[j][k] += X[i][j] * X[i][k];
      }
    }
  }
  for (let j = 0; j < d; j++) {
    A[j][j] += alpha;
    for (let k = 0; k < j; k++) A[j][k] = A[k][j];
  }
  const w = solveLinearSystem(A, b);
  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let pred = yMean;
      for (let j = 0; j < d; j++) pred += w[j] * row[j];
      return pred;
    });
}

function trainRandomForestReg(X: number[][], y: number[], seed: number, nTrees = 36): PredictorFn {
  const rng = createRng(seed);
  const n = X.length;
  const ratio = Math.min(1, Math.max(0.35, Math.sqrt(X[0].length) / X[0].length));
  const trees: TreeNode[] = [];
  for (let t = 0; t < nTrees; t++) {
    const bootIdx: number[] = [];
    for (let i = 0; i < n; i++) bootIdx.push(Math.floor(rng() * n));
    trees.push(buildCartTree(X, y, bootIdx, 0, 6, 3, 'mse', ratio, rng));
  }
  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let sum = 0;
      for (const tree of trees) sum += predictTreeOne(tree, row);
      return sum / trees.length;
    });
}

function trainGbdtReg(X: number[][], y: number[], seed: number, nEstimators = 60): PredictorFn {
  const rng = createRng(seed);
  const n = X.length;
  const base = mean(y);
  const f = new Array<number>(n).fill(base);
  const lr = 0.08;
  const trees: TreeNode[] = [];
  const allIdx = Array.from({ length: n }, (_, i) => i);

  for (let m = 0; m < nEstimators; m++) {
    const residuals = y.map((yi, i) => yi - f[i]);
    const subIdx = shuffleWithRng(allIdx, rng).slice(0, Math.max(10, Math.floor(n * 0.85)));
    const tree = buildCartTree(X, residuals, subIdx, 0, 3, 4, 'mse', 0.85, rng);
    trees.push(tree);
    for (let i = 0; i < n; i++) {
      f[i] += lr * predictTreeOne(tree, X[i]);
    }
  }

  return (Xtest: number[][]) =>
    Xtest.map((row) => {
      let score = base;
      for (const tree of trees) score += lr * predictTreeOne(tree, row);
      return score;
    });
}

function computeClassificationEval(
  yTrue: number[],
  yProb: number[],
  threshold: number
): ClassificationMetrics {
  const { auc, curve } = computeRocAndAuc(yTrue, yProb);
  const prAuc = computePrAuc(yTrue, yProb);
  let brier = 0;
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;

  for (let i = 0; i < yTrue.length; i++) {
    const err = yProb[i] - yTrue[i];
    brier += err * err;
    const pred = yProb[i] >= threshold ? 1 : 0;
    if (yTrue[i] === 1 && pred === 1) tp++;
    else if (yTrue[i] === 0 && pred === 1) fp++;
    else if (yTrue[i] === 0 && pred === 0) tn++;
    else fn++;
  }
  brier /= Math.max(1, yTrue.length);

  const accuracy = (tp + tn) / Math.max(1, yTrue.length);
  const sensitivity = tp / Math.max(1, tp + fn);
  const specificity = tn / Math.max(1, tn + fp);
  const precision = tp / Math.max(1, tp + fp);
  const f1 = precision + sensitivity > 0 ? (2 * precision * sensitivity) / (precision + sensitivity) : 0;

  // Calibration curve (8 quantile bins) & ECE
  const sorted = yProb
    .map((p, i) => ({ p, y: yTrue[i] }))
    .sort((a, b) => a.p - b.p);
  const nBins = Math.min(8, Math.max(4, Math.floor(sorted.length / 8)));
  const calibrationCurve: ClassificationMetrics['calibrationCurve'] = [];
  let ece = 0;
  for (let b = 0; b < nBins; b++) {
    const start = Math.floor((b * sorted.length) / nBins);
    const end = Math.floor(((b + 1) * sorted.length) / nBins);
    if (end <= start) continue;
    let sumP = 0;
    let sumY = 0;
    for (let k = start; k < end; k++) {
      sumP += sorted[k].p;
      sumY += sorted[k].y;
    }
    const cnt = end - start;
    const mp = sumP / cnt;
    const fpRate = sumY / cnt;
    ece += (cnt / sorted.length) * Math.abs(fpRate - mp);
    calibrationCurve.push({ meanPred: mp, fracPos: fpRate, count: cnt });
  }

  // DCA net benefit curve
  const prev = mean(yTrue);
  const dcaCurve: ClassificationMetrics['dcaCurve'] = [];
  for (let t = 5; t <= 85; t += 5) {
    const pt = t / 100;
    let tpT = 0;
    let fpT = 0;
    for (let i = 0; i < yTrue.length; i++) {
      if (yProb[i] >= pt) {
        if (yTrue[i] === 1) tpT++;
        else fpT++;
      }
    }
    const n = Math.max(1, yTrue.length);
    const modelNB = tpT / n - (fpT / n) * (pt / (1 - pt));
    const allNB = prev - (1 - prev) * (pt / (1 - pt));
    dcaCurve.push({
      threshold: pt,
      modelNetBenefit: Number(modelNB.toFixed(4)),
      allNetBenefit: Number(allNB.toFixed(4)),
    });
  }

  return {
    rocAuc: auc,
    prAuc,
    brierScore: brier,
    ece,
    accuracy,
    sensitivity,
    specificity,
    f1,
    threshold,
    tp,
    fp,
    tn,
    fn,
    rocCurve: curve,
    calibrationCurve,
    dcaCurve,
  };
}

function makeStratifiedSplit(
  y: number[],
  testRatio: number,
  taskType: TaskType,
  seed: number
): { trainIdx: number[]; testIdx: number[] } {
  const rng = createRng(seed);
  if (taskType === 'classification') {
    const pos = shuffleWithRng(
      y.map((v, i) => (v >= 0.5 ? i : -1)).filter((i) => i >= 0),
      rng
    );
    const neg = shuffleWithRng(
      y.map((v, i) => (v < 0.5 ? i : -1)).filter((i) => i >= 0),
      rng
    );
    const nPosTest = Math.max(1, Math.round(pos.length * testRatio));
    const nNegTest = Math.max(1, Math.round(neg.length * testRatio));
    const testIdx = [...pos.slice(0, nPosTest), ...neg.slice(0, nNegTest)];
    const trainIdx = [...pos.slice(nPosTest), ...neg.slice(nNegTest)];
    return {
      trainIdx: shuffleWithRng(trainIdx, rng),
      testIdx: shuffleWithRng(testIdx, rng),
    };
  }
  const all = shuffleWithRng(
    Array.from({ length: y.length }, (_, i) => i),
    rng
  );
  const nTest = Math.max(2, Math.round(y.length * testRatio));
  return {
    testIdx: all.slice(0, nTest),
    trainIdx: all.slice(nTest),
  };
}

function makeCvFolds(
  yTrain: number[],
  k: number,
  taskType: TaskType,
  seed: number
): number[][] {
  const rng = createRng(seed + 101);
  const folds: number[][] = Array.from({ length: k }, () => []);
  if (taskType === 'classification') {
    const pos = shuffleWithRng(
      yTrain.map((v, i) => (v >= 0.5 ? i : -1)).filter((i) => i >= 0),
      rng
    );
    const neg = shuffleWithRng(
      yTrain.map((v, i) => (v < 0.5 ? i : -1)).filter((i) => i >= 0),
      rng
    );
    pos.forEach((idx, i) => folds[i % k].push(idx));
    neg.forEach((idx, i) => folds[i % k].push(idx));
  } else {
    const all = shuffleWithRng(
      Array.from({ length: yTrain.length }, (_, i) => i),
      rng
    );
    all.forEach((idx, i) => folds[i % k].push(idx));
  }
  return folds;
}

export function trainAndBenchmarkModels(
  rows: DataRow[],
  config: ModelConfig
): TrainedBundle {
  const featureNames = config.selectedFeatures.filter((f) => f !== config.targetCol);
  if (featureNames.length === 0) {
    throw new Error('至少需要选择 1 个数值或编码后特征列用于建模。');
  }

  // Filter rows with valid target
  const validRows: DataRow[] = [];
  const rawTargets: number[] = [];
  for (const r of rows) {
    const tv = toNumeric(r[config.targetCol]);
    if (tv !== null) {
      validRows.push(r);
      rawTargets.push(config.taskType === 'classification' ? (tv >= 0.5 ? 1 : 0) : tv);
    }
  }
  if (validRows.length < 20) {
    throw new Error('有效样本量不足 20 条，无法完成训练与交叉验证划分。');
  }

  const rawMatrix: Array<Array<number | null>> = validRows.map((r) =>
    featureNames.map((f) => toNumeric(r[f]))
  );

  // Zero-leakage split BEFORE any imputation or scaling
  const { trainIdx, testIdx } = makeStratifiedSplit(
    rawTargets,
    config.testRatio,
    config.taskType,
    config.seed
  );

  const rawTrain = trainIdx.map((i) => rawMatrix[i]);
  const yTrain = trainIdx.map((i) => rawTargets[i]);
  const rawTest = testIdx.map((i) => rawMatrix[i]);
  const yTest = testIdx.map((i) => rawTargets[i]);

  const { stats: fullTrainStats } = fitTrainImputerAndScaler(rawTrain);
  const XTrainFullScaled = transformWithStats(rawTrain, fullTrainStats, true);
  const XTestFullScaled = transformWithStats(rawTest, fullTrainStats, true);
  const XTrainFullRaw = transformWithStats(rawTrain, fullTrainStats, false);
  const XTestFullRaw = transformWithStats(rawTest, fullTrainStats, false);

  const folds = makeCvFolds(yTrain, config.cvFolds, config.taskType, config.seed);

  if (config.taskType === 'classification') {
    const modelSpecs: Array<{
      name: string;
      displayName: string;
      needsScale: boolean;
      trainer: (X: number[][], y: number[], foldSeed: number) => PredictorFn;
    }> = [
      {
        name: 'GBDT',
        displayName: 'GBDT (梯度提升树)',
        needsScale: false,
        trainer: (X, y, s) => trainGbdtCls(X, y, s),
      },
      {
        name: 'RandomForest',
        displayName: 'Random Forest (随机森林)',
        needsScale: false,
        trainer: (X, y, s) => trainRandomForestCls(X, y, s),
      },
      {
        name: 'LogisticRegression',
        displayName: 'Logistic Regression (L2正则)',
        needsScale: true,
        trainer: (X, y) => trainLogisticRegression(X, y),
      },
      {
        name: 'DecisionTree',
        displayName: 'CART Decision Tree (决策树)',
        needsScale: false,
        trainer: (X, y, s) => trainDecisionTreeCls(X, y, s),
      },
    ];

    const benchmarks: ModelBenchmarkItem[] = [];
    const testPredictorMap = new Map<string, { fn: PredictorFn; needsScale: boolean }>();

    for (let mIdx = 0; mIdx < modelSpecs.length; mIdx++) {
      const spec = modelSpecs[mIdx];
      const t0 = performance.now();
      const foldAucs: number[] = [];
      const foldBriers: number[] = [];
      const oofPreds = new Array<number>(yTrain.length).fill(0.5);

      for (let fIdx = 0; fIdx < folds.length; fIdx++) {
        const valSet = new Set(folds[fIdx]);
        const trLocalIdx: number[] = [];
        const valLocalIdx: number[] = [];
        for (let i = 0; i < yTrain.length; i++) {
          if (valSet.has(i)) valLocalIdx.push(i);
          else trLocalIdx.push(i);
        }
        const rawFoldTr = trLocalIdx.map((i) => rawTrain[i]);
        const yFoldTr = trLocalIdx.map((i) => yTrain[i]);
        const rawFoldVal = valLocalIdx.map((i) => rawTrain[i]);
        const yFoldVal = valLocalIdx.map((i) => yTrain[i]);

        const { stats: foldStats } = fitTrainImputerAndScaler(rawFoldTr);
        const XFoldTr = transformWithStats(rawFoldTr, foldStats, spec.needsScale);
        const XFoldVal = transformWithStats(rawFoldVal, foldStats, spec.needsScale);

        const predFn = spec.trainer(XFoldTr, yFoldTr, config.seed + fIdx * 17 + mIdx * 97);
        const valProbs = predFn(XFoldVal);
        for (let k = 0; k < valLocalIdx.length; k++) {
          oofPreds[valLocalIdx[k]] = valProbs[k];
        }
        const { auc } = computeRocAndAuc(yFoldVal, valProbs);
        foldAucs.push(auc);
        let brier = 0;
        for (let k = 0; k < yFoldVal.length; k++) {
          const d = valProbs[k] - yFoldVal[k];
          brier += d * d;
        }
        foldBriers.push(brier / Math.max(1, yFoldVal.length));
      }

      // Freeze Youden threshold on OOF predictions only
      const frozenThreshold = findYoudenThreshold(yTrain, oofPreds);

      // Fit full-train model and evaluate on held-out test set
      const fullXTr = spec.needsScale ? XTrainFullScaled : XTrainFullRaw;
      const fullXTe = spec.needsScale ? XTestFullScaled : XTestFullRaw;
      const fullPredFn = spec.trainer(fullXTr, yTrain, config.seed + mIdx * 97);
      const testProbs = fullPredFn(fullXTe);
      const testMetrics = computeClassificationEval(yTest, testProbs, frozenThreshold);

      testPredictorMap.set(spec.name, { fn: fullPredFn, needsScale: spec.needsScale });
      benchmarks.push({
        name: spec.name,
        displayName: spec.displayName,
        taskType: 'classification',
        isWinner: false,
        cvPrimaryMean: mean(foldAucs),
        cvPrimaryStd: std(foldAucs),
        cvPrimaryLabel: '5-Fold CV AUC',
        cvSecondaryMean: mean(foldBriers),
        cvSecondaryLabel: 'CV Brier',
        testClassification: testMetrics,
        trainTimeMs: Math.round(performance.now() - t0),
      });
    }

    // Rank strictly by CV ROC-AUC desc, tie-break by CV Brier asc
    benchmarks.sort((a, b) => {
      const diff = b.cvPrimaryMean - a.cvPrimaryMean;
      if (Math.abs(diff) > 1e-6) return diff;
      return a.cvSecondaryMean - b.cvSecondaryMean;
    });
    benchmarks[0].isWinner = true;

    const winner = benchmarks[0];
    const winnerSpec = testPredictorMap.get(winner.name)!;
    const winnerTrainMatrix = winnerSpec.needsScale ? XTrainFullScaled : XTrainFullRaw;
    const winnerTestMatrix = winnerSpec.needsScale ? XTestFullScaled : XTestFullRaw;
    const testPreds = winnerSpec.fn(winnerTestMatrix);
    const basePred = mean(winnerSpec.fn(winnerTrainMatrix));

    return {
      config,
      featureNames,
      trainIndices: trainIdx,
      testIndices: testIdx,
      trainMatrix: winnerTrainMatrix,
      trainTarget: yTrain,
      testMatrix: winnerTestMatrix,
      testTarget: yTest,
      winnerName: winner.name,
      winnerDisplayName: winner.displayName,
      benchmarks,
      predictTestProbsOrValues: winnerSpec.fn,
      basePrediction: basePred,
      testPredictions: testPreds,
    };
  }

  // Regression task
  const regSpecs: Array<{
    name: string;
    displayName: string;
    needsScale: boolean;
    trainer: (X: number[][], y: number[], foldSeed: number) => PredictorFn;
  }> = [
    {
      name: 'GBDTRegressor',
      displayName: 'GBDT Regressor (梯度提升)',
      needsScale: false,
      trainer: (X, y, s) => trainGbdtReg(X, y, s),
    },
    {
      name: 'RandomForestRegressor',
      displayName: 'Random Forest Regressor',
      needsScale: false,
      trainer: (X, y, s) => trainRandomForestReg(X, y, s),
    },
    {
      name: 'RidgeRegression',
      displayName: 'Ridge Regression (L2正则)',
      needsScale: true,
      trainer: (X, y) => trainRidgeReg(X, y),
    },
  ];

  const benchmarks: ModelBenchmarkItem[] = [];
  const testPredictorMap = new Map<string, { fn: PredictorFn; needsScale: boolean }>();

  for (let mIdx = 0; mIdx < regSpecs.length; mIdx++) {
    const spec = regSpecs[mIdx];
    const t0 = performance.now();
    const foldR2s: number[] = [];
    const foldRmses: number[] = [];

    for (let fIdx = 0; fIdx < folds.length; fIdx++) {
      const valSet = new Set(folds[fIdx]);
      const trLocalIdx: number[] = [];
      const valLocalIdx: number[] = [];
      for (let i = 0; i < yTrain.length; i++) {
        if (valSet.has(i)) valLocalIdx.push(i);
        else trLocalIdx.push(i);
      }
      const rawFoldTr = trLocalIdx.map((i) => rawTrain[i]);
      const yFoldTr = trLocalIdx.map((i) => yTrain[i]);
      const rawFoldVal = valLocalIdx.map((i) => rawTrain[i]);
      const yFoldVal = valLocalIdx.map((i) => yTrain[i]);

      const { stats: foldStats } = fitTrainImputerAndScaler(rawFoldTr);
      const XFoldTr = transformWithStats(rawFoldTr, foldStats, spec.needsScale);
      const XFoldVal = transformWithStats(rawFoldVal, foldStats, spec.needsScale);

      const predFn = spec.trainer(XFoldTr, yFoldTr, config.seed + fIdx * 17 + mIdx * 97);
      const valPreds = predFn(XFoldVal);
      const m = computeRegressionMetrics(yFoldVal, valPreds);
      foldR2s.push(m.r2);
      foldRmses.push(m.rmse);
    }

    const fullXTr = spec.needsScale ? XTrainFullScaled : XTrainFullRaw;
    const fullXTe = spec.needsScale ? XTestFullScaled : XTestFullRaw;
    const fullPredFn = spec.trainer(fullXTr, yTrain, config.seed + mIdx * 97);
    const testPreds = fullPredFn(fullXTe);
    const rm = computeRegressionMetrics(yTest, testPreds);
    const testMetrics: RegressionMetrics = {
      ...rm,
      scatterPoints: yTest.map((actual, idx) => ({
        actual,
        predicted: testPreds[idx],
      })),
    };

    testPredictorMap.set(spec.name, { fn: fullPredFn, needsScale: spec.needsScale });
    benchmarks.push({
      name: spec.name,
      displayName: spec.displayName,
      taskType: 'regression',
      isWinner: false,
      cvPrimaryMean: mean(foldR2s),
      cvPrimaryStd: std(foldR2s),
      cvPrimaryLabel: '5-Fold CV R²',
      cvSecondaryMean: mean(foldRmses),
      cvSecondaryLabel: 'CV RMSE',
      testRegression: testMetrics,
      trainTimeMs: Math.round(performance.now() - t0),
    });
  }

  benchmarks.sort((a, b) => b.cvPrimaryMean - a.cvPrimaryMean);
  benchmarks[0].isWinner = true;

  const winner = benchmarks[0];
  const winnerSpec = testPredictorMap.get(winner.name)!;
  const winnerTrainMatrix = winnerSpec.needsScale ? XTrainFullScaled : XTrainFullRaw;
  const winnerTestMatrix = winnerSpec.needsScale ? XTestFullScaled : XTestFullRaw;
  const testPreds = winnerSpec.fn(winnerTestMatrix);
  const basePred = mean(winnerSpec.fn(winnerTrainMatrix));

  return {
    config,
    featureNames,
    trainIndices: trainIdx,
    testIndices: testIdx,
    trainMatrix: winnerTrainMatrix,
    trainTarget: yTrain,
    testMatrix: winnerTestMatrix,
    testTarget: yTest,
    winnerName: winner.name,
    winnerDisplayName: winner.displayName,
    benchmarks,
    predictTestProbsOrValues: winnerSpec.fn,
    basePrediction: basePred,
    testPredictions: testPreds,
  };
}

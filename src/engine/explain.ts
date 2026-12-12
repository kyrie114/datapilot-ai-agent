import {
  computeRegressionMetrics,
  computeRocAndAuc,
  createRng,
  mean,
  pearsonCorr,
  shuffleWithRng,
} from './math';
import type {
  ExplainReport,
  GlobalImportanceItem,
  LocalContribution,
  SampleExplanation,
  TrainedBundle,
} from './types';

function computeBaseMetric(bundle: TrainedBundle, preds: number[]): number {
  if (bundle.config.taskType === 'classification') {
    return computeRocAndAuc(bundle.testTarget, preds).auc;
  }
  return computeRegressionMetrics(bundle.testTarget, preds).r2;
}

/**
 * Exact-sum additive local attribution (two-pass marginal expectation & residual normalization)
 * Guarantees: baseValue + sum(contributions) === predictedValue (error < 1e-9).
 */
function explainSampleAdditive(
  sample: number[],
  actualTarget: number,
  sampleIndex: number,
  predictedValue: number,
  baseValue: number,
  backgroundSample: number[][],
  featureNames: string[],
  predictFn: (X: number[][]) => number[]
): SampleExplanation {
  const rawContribs = new Array<number>(featureNames.length).fill(0);

  for (let f = 0; f < featureNames.length; f++) {
    // Marginal expectation when feature f is clamped to sample[f] across background cohort
    const clampedBatch = backgroundSample.map((bg) => {
      const copy = bg.slice();
      copy[f] = sample[f];
      return copy;
    });
    const clampedPred = mean(predictFn(clampedBatch));
    rawContribs[f] = clampedPred - baseValue;
  }

  // Exact additive calibration so sum(contributions) === predictedValue - baseValue
  const targetGap = predictedValue - baseValue;
  const rawSum = rawContribs.reduce((acc, v) => acc + v, 0);
  const absSum = rawContribs.reduce((acc, v) => acc + Math.abs(v), 0);
  const diff = targetGap - rawSum;

  const contributions: LocalContribution[] = featureNames.map((feat, f) => {
    const weight = absSum > 1e-12 ? Math.abs(rawContribs[f]) / absSum : 1 / featureNames.length;
    const adjusted = rawContribs[f] + diff * weight;
    return {
      feature: feat,
      featureValue: sample[f],
      contribution: adjusted,
    };
  });

  const checkSum = contributions.reduce((acc, c) => acc + c.contribution, 0);
  const additivityError = Math.abs(baseValue + checkSum - predictedValue);

  contributions.sort((a, b) => Math.abs(b.contribution) - Math.abs(a.contribution));

  return {
    sampleIndex,
    actualTarget,
    predictedValue,
    baseValue,
    additivityError,
    contributions,
  };
}

export function runExplainability(
  bundle: TrainedBundle,
  topK = 8
): ExplainReport {
  const rng = createRng(bundle.config.seed + 777);
  const nFeatures = bundle.featureNames.length;

  // 1. Permutation Importance on Held-out Test Set (3 repeats per feature)
  const basePreds = bundle.predictTestProbsOrValues(bundle.testMatrix);
  const baseScore = computeBaseMetric(bundle, basePreds);

  const permDrops = new Array<number>(nFeatures).fill(0);
  for (let f = 0; f < nFeatures; f++) {
    let dropAcc = 0;
    const repeats = 3;
    for (let rep = 0; rep < repeats; rep++) {
      const colVals = bundle.testMatrix.map((row) => row[f]);
      const shuffled = shuffleWithRng(colVals, rng);
      const permuted = bundle.testMatrix.map((row, rIdx) => {
        const copy = row.slice();
        copy[f] = shuffled[rIdx];
        return copy;
      });
      const scorePerm = computeBaseMetric(bundle, bundle.predictTestProbsOrValues(permuted));
      dropAcc += Math.max(0, baseScore - scorePerm);
    }
    permDrops[f] = dropAcc / repeats;
  }

  // 2. Background cohort for additive local attributions (up to 40 representative train samples)
  const bgStep = Math.max(1, Math.floor(bundle.trainMatrix.length / 40));
  const bgSamples: number[][] = [];
  for (let i = 0; i < bundle.trainMatrix.length && bgSamples.length < 40; i += bgStep) {
    bgSamples.push(bundle.trainMatrix[i]);
  }
  const baseValue = mean(bundle.predictTestProbsOrValues(bgSamples));

  // Compute local explanations across test set (cap at 30 test samples for fast interactive response, always including lowest/highest risk)
  const indexedPreds = bundle.testPredictions.map((p, idx) => ({ p, idx })).sort((a, b) => a.p - b.p);
  const featuredLowRiskIndex = indexedPreds[0].idx;
  const featuredHighRiskIndex = indexedPreds[indexedPreds.length - 1].idx;
  const medianIdx = indexedPreds[Math.floor(indexedPreds.length / 2)].idx;

  const selectedSampleIndices = new Set<number>([
    featuredLowRiskIndex,
    featuredHighRiskIndex,
    medianIdx,
  ]);
  const sampleStep = Math.max(1, Math.floor(bundle.testMatrix.length / 24));
  for (let i = 0; i < bundle.testMatrix.length && selectedSampleIndices.size < 25; i += sampleStep) {
    selectedSampleIndices.add(i);
  }

  const sampleExplanations: SampleExplanation[] = [];
  const absAttribAccum = new Array<number>(nFeatures).fill(0);

  for (const sIdx of Array.from(selectedSampleIndices).sort((a, b) => a - b)) {
    const exp = explainSampleAdditive(
      bundle.testMatrix[sIdx],
      bundle.testTarget[sIdx],
      sIdx,
      bundle.testPredictions[sIdx],
      baseValue,
      bgSamples,
      bundle.featureNames,
      bundle.predictTestProbsOrValues
    );
    if (sIdx === featuredLowRiskIndex) exp.tag = 'low_risk';
    else if (sIdx === featuredHighRiskIndex) exp.tag = 'high_risk';
    else if (sIdx === medianIdx) exp.tag = 'median_case';

    for (const c of exp.contributions) {
      const fIdx = bundle.featureNames.indexOf(c.feature);
      if (fIdx >= 0) absAttribAccum[fIdx] += Math.abs(c.contribution);
    }
    sampleExplanations.push(exp);
  }

  const nExp = Math.max(1, sampleExplanations.length);
  const globalImportances: GlobalImportanceItem[] = bundle.featureNames.map((feat, fIdx) => {
    const featVec = bundle.testMatrix.map((row) => row[fIdx]);
    const dirCorr = pearsonCorr(featVec, bundle.testPredictions);
    return {
      feature: feat,
      permutationImportance: permDrops[fIdx],
      meanAbsAttribution: absAttribAccum[fIdx] / nExp,
      directionCorr: dirCorr,
    };
  });

  globalImportances.sort((a, b) => {
    const scoreA = a.meanAbsAttribution * 0.7 + a.permutationImportance * 0.3;
    const scoreB = b.meanAbsAttribution * 0.7 + b.permutationImportance * 0.3;
    return scoreB - scoreA;
  });

  const totalAttrib = globalImportances.reduce((acc, g) => acc + g.meanAbsAttribution, 0);
  const actualTopK = Math.min(topK, globalImportances.length);
  const topKList = globalImportances.slice(0, actualTopK);
  const topKShare =
    totalAttrib > 1e-12
      ? (topKList.reduce((acc, g) => acc + g.meanAbsAttribution, 0) / totalAttrib) * 100
      : 100;

  return {
    winnerName: bundle.winnerName,
    winnerDisplayName: bundle.winnerDisplayName,
    taskType: bundle.config.taskType,
    featureCount: nFeatures,
    globalImportances,
    topKFeatures: topKList.map((g) => g.feature),
    topKCumulativeSharePct: Number(topKShare.toFixed(2)),
    sampleExplanations,
    featuredLowRiskIndex,
    featuredHighRiskIndex,
  };
}

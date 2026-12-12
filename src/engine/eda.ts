import {
  corrPValueApprox,
  mean,
  median,
  pearsonCorr,
  spearmanCorr,
  std,
  toNumeric,
} from './math';
import { auditDataset } from './preprocess';
import type {
  CollinearityPair,
  DataRow,
  EdaReport,
  FeatureDistribution,
  TargetFeatureAssociation,
  TaskType,
} from './types';

function inferTargetTaskType(values: number[]): TaskType {
  const uniq = new Set(values);
  if (uniq.size <= 2) return 'classification';
  return 'regression';
}

function buildNumericVector(rows: DataRow[], col: string, fallback = 0): number[] {
  const valid: number[] = [];
  for (const r of rows) {
    const v = toNumeric(r[col]);
    if (v !== null) valid.push(v);
  }
  const fill = valid.length > 0 ? median(valid) : fallback;
  return rows.map((r) => toNumeric(r[col]) ?? fill);
}

function buildDistribution(
  rows: DataRow[],
  feature: string,
  targetVec: number[],
  taskType: TaskType,
  isBinary: boolean
): FeatureDistribution {
  const vals = rows.map((r) => toNumeric(r[feature]));
  const nonNull = vals.filter((v): v is number => v !== null);
  if (nonNull.length === 0) {
    return { feature, kind: 'bar', bins: ['N/A'], counts: [rows.length] };
  }

  if (isBinary || new Set(nonNull).size <= 6) {
    const levels = Array.from(new Set(nonNull)).sort((a, b) => a - b);
    const bins = levels.map((v) => String(v));
    const counts = new Array<number>(levels.length).fill(0);
    const posCounts = new Array<number>(levels.length).fill(0);
    const negCounts = new Array<number>(levels.length).fill(0);

    for (let i = 0; i < rows.length; i++) {
      const v = vals[i];
      if (v === null) continue;
      const idx = levels.indexOf(v);
      if (idx >= 0) {
        counts[idx]++;
        if (taskType === 'classification') {
          if (targetVec[i] === 1) posCounts[idx]++;
          else negCounts[idx]++;
        }
      }
    }
    return {
      feature,
      kind: 'bar',
      bins,
      counts,
      positiveCounts: taskType === 'classification' ? posCounts : undefined,
      negativeCounts: taskType === 'classification' ? negCounts : undefined,
    };
  }

  const minV = Math.min(...nonNull);
  const maxV = Math.max(...nonNull);
  const binCount = 10;
  const span = Math.max(1e-9, maxV - minV);
  const step = span / binCount;
  const bins: string[] = [];
  const counts = new Array<number>(binCount).fill(0);
  const posCounts = new Array<number>(binCount).fill(0);
  const negCounts = new Array<number>(binCount).fill(0);

  for (let b = 0; b < binCount; b++) {
    const lo = minV + b * step;
    const hi = lo + step;
    bins.push(`${lo.toFixed(1)}-${hi.toFixed(1)}`);
  }

  for (let i = 0; i < rows.length; i++) {
    const v = vals[i];
    if (v === null) continue;
    let idx = Math.floor((v - minV) / step);
    if (idx >= binCount) idx = binCount - 1;
    if (idx < 0) idx = 0;
    counts[idx]++;
    if (taskType === 'classification') {
      if (targetVec[i] === 1) posCounts[idx]++;
      else negCounts[idx]++;
    }
  }

  return {
    feature,
    kind: 'histogram',
    bins,
    counts,
    positiveCounts: taskType === 'classification' ? posCounts : undefined,
    negativeCounts: taskType === 'classification' ? negCounts : undefined,
  };
}

export function runEda(
  rows: DataRow[],
  columns: string[],
  targetCol: string,
  explicitTaskType?: TaskType
): EdaReport {
  const audit = auditDataset(rows, columns);
  const targetNums = rows.map((r) => toNumeric(r[targetCol])).filter((v): v is number => v !== null);
  const taskType = explicitTaskType ?? inferTargetTaskType(targetNums);
  const targetVec = buildNumericVector(rows, targetCol, 0);

  const targetSummary: EdaReport['targetSummary'] =
    taskType === 'classification'
      ? (() => {
          const pos = targetVec.filter((v) => v >= 0.5).length;
          const neg = targetVec.length - pos;
          return {
            positiveCount: pos,
            negativeCount: neg,
            positiveRate: targetVec.length > 0 ? (pos / targetVec.length) * 100 : 0,
          };
        })()
      : {
          mean: mean(targetVec),
          std: std(targetVec),
          median: median(targetVec),
          min: targetVec.length > 0 ? Math.min(...targetVec) : 0,
          max: targetVec.length > 0 ? Math.max(...targetVec) : 0,
        };

  const candidateCols = audit.profiles.filter(
    (p) =>
      p.name !== targetCol &&
      (p.inferredType === 'continuous' || p.inferredType === 'binary')
  );

  const vecCache = new Map<string, number[]>();
  const associations: TargetFeatureAssociation[] = [];

  for (const prof of candidateCols) {
    const vec = buildNumericVector(rows, prof.name, 0);
    vecCache.set(prof.name, vec);
    const r =
      taskType === 'classification'
        ? spearmanCorr(vec, targetVec)
        : pearsonCorr(vec, targetVec);
    const pVal = corrPValueApprox(r, rows.length);
    associations.push({
      feature: prof.name,
      type: prof.inferredType,
      score: Math.abs(r),
      pValueApprox: pVal,
      direction: r > 0.02 ? 'positive' : r < -0.02 ? 'negative' : 'mixed',
      missingRate: prof.missingRate,
    });
  }

  associations.sort((a, b) => b.score - a.score);

  // Collinearity audit across all numeric/binary candidate features
  const collinearityPairs: CollinearityPair[] = [];
  const featNames = candidateCols.map((p) => p.name);
  for (let i = 0; i < featNames.length; i++) {
    const vi = vecCache.get(featNames[i])!;
    for (let j = i + 1; j < featNames.length; j++) {
      const vj = vecCache.get(featNames[j])!;
      const corr = spearmanCorr(vi, vj);
      const absC = Math.abs(corr);
      if (absC >= 0.6) {
        collinearityPairs.push({
          featureA: featNames[i],
          featureB: featNames[j],
          correlation: corr,
          absCorrelation: absC,
        });
      }
    }
  }
  collinearityPairs.sort((a, b) => b.absCorrelation - a.absCorrelation);

  // Focus heatmap on top 14 features + targetCol
  const topForHeatmap = associations.slice(0, 14).map((a) => a.feature);
  const heatmapFeatures = [...topForHeatmap, targetCol];
  const correlationMatrix: number[][] = heatmapFeatures.map((fa) => {
    const va = fa === targetCol ? targetVec : vecCache.get(fa) ?? buildNumericVector(rows, fa);
    return heatmapFeatures.map((fb) => {
      if (fa === fb) return 1;
      const vb = fb === targetCol ? targetVec : vecCache.get(fb) ?? buildNumericVector(rows, fb);
      const c = taskType === 'classification' ? spearmanCorr(va, vb) : pearsonCorr(va, vb);
      return Number(c.toFixed(3));
    });
  });

  // Precompute distributions for top 16 features
  const distributions: Record<string, FeatureDistribution> = {};
  for (const item of associations.slice(0, 16)) {
    distributions[item.feature] = buildDistribution(
      rows,
      item.feature,
      targetVec,
      taskType,
      item.type === 'binary'
    );
  }

  return {
    targetCol,
    taskType,
    rowCount: rows.length,
    featureCount: candidateCols.length,
    targetSummary,
    heatmapFeatures,
    correlationMatrix,
    collinearityPairs,
    rankedAssociations: associations,
    distributions,
  };
}

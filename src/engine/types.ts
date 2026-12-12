export type CellValue = string | number | boolean | null | undefined;
export type DataRow = Record<string, CellValue>;
export type TaskType = 'classification' | 'regression';
export type StageId = 'preprocess' | 'eda' | 'modeling' | 'explain';

export interface DatasetPayload {
  id: string;
  name: string;
  domain: string;
  description: string;
  defaultTarget: string;
  taskType: TaskType;
  columns: string[];
  rows: DataRow[];
}

export type InferredColumnType = 'continuous' | 'binary' | 'categorical' | 'id' | 'date' | 'constant';

export interface ColumnProfile {
  name: string;
  inferredType: InferredColumnType;
  missingCount: number;
  missingRate: number;
  uniqueCount: number;
  outlierCount: number;
  mean?: number;
  std?: number;
  median?: number;
  q25?: number;
  q75?: number;
  min?: number;
  max?: number;
  topCategories?: Array<{ value: string; count: number }>;
  sampleValues: string[];
}

export interface AuditReport {
  rowCount: number;
  columnCount: number;
  duplicateRowCount: number;
  totalMissingCells: number;
  missingRatePct: number;
  constantColumns: string[];
  idLikeColumns: string[];
  numericColumns: string[];
  binaryColumns: string[];
  categoricalColumns: string[];
  profiles: ColumnProfile[];
}

export interface PreprocessConfig {
  dropDuplicates: boolean;
  dropIdAndConstant: boolean;
  imputeMethod: 'median' | 'mean' | 'mode' | 'drop_rows';
  winsorizeIqr: boolean;
  encodeCategoricals: boolean;
  scalePreview: boolean;
  targetCol: string;
}

export interface PreprocessResult {
  config: PreprocessConfig;
  beforeAudit: AuditReport;
  afterAudit: AuditReport;
  cleanedColumns: string[];
  cleanedRows: DataRow[];
  actionsLog: string[];
  csvExport: string;
}

export interface CollinearityPair {
  featureA: string;
  featureB: string;
  correlation: number;
  absCorrelation: number;
}

export interface TargetFeatureAssociation {
  feature: string;
  type: InferredColumnType;
  score: number;
  pValueApprox: number;
  direction: 'positive' | 'negative' | 'mixed';
  missingRate: number;
}

export interface FeatureDistribution {
  feature: string;
  kind: 'histogram' | 'bar';
  bins: string[];
  counts: number[];
  positiveCounts?: number[];
  negativeCounts?: number[];
}

export interface EdaReport {
  targetCol: string;
  taskType: TaskType;
  rowCount: number;
  featureCount: number;
  targetSummary: {
    positiveCount?: number;
    negativeCount?: number;
    positiveRate?: number;
    mean?: number;
    std?: number;
    median?: number;
    min?: number;
    max?: number;
  };
  heatmapFeatures: string[];
  correlationMatrix: number[][];
  collinearityPairs: CollinearityPair[];
  rankedAssociations: TargetFeatureAssociation[];
  distributions: Record<string, FeatureDistribution>;
}

export interface ModelConfig {
  targetCol: string;
  taskType: TaskType;
  testRatio: number;
  cvFolds: number;
  seed: number;
  selectedFeatures: string[];
}

export interface ClassificationMetrics {
  rocAuc: number;
  prAuc: number;
  brierScore: number;
  ece: number;
  accuracy: number;
  sensitivity: number;
  specificity: number;
  f1: number;
  threshold: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  rocCurve: Array<{ fpr: number; tpr: number }>;
  calibrationCurve: Array<{ meanPred: number; fracPos: number; count: number }>;
  dcaCurve: Array<{ threshold: number; modelNetBenefit: number; allNetBenefit: number }>;
}

export interface RegressionMetrics {
  r2: number;
  rmse: number;
  mae: number;
  pearsonR: number;
  scatterPoints: Array<{ actual: number; predicted: number }>;
}

export interface ModelBenchmarkItem {
  name: string;
  displayName: string;
  taskType: TaskType;
  isWinner: boolean;
  cvPrimaryMean: number;
  cvPrimaryStd: number;
  cvPrimaryLabel: string;
  cvSecondaryMean: number;
  cvSecondaryLabel: string;
  testClassification?: ClassificationMetrics;
  testRegression?: RegressionMetrics;
  trainTimeMs: number;
}

export interface TrainedBundle {
  config: ModelConfig;
  featureNames: string[];
  trainIndices: number[];
  testIndices: number[];
  trainMatrix: number[][];
  trainTarget: number[];
  testMatrix: number[][];
  testTarget: number[];
  winnerName: string;
  winnerDisplayName: string;
  benchmarks: ModelBenchmarkItem[];
  predictTestProbsOrValues: (rowsMatrix: number[][]) => number[];
  basePrediction: number;
  testPredictions: number[];
}

export interface GlobalImportanceItem {
  feature: string;
  permutationImportance: number;
  meanAbsAttribution: number;
  directionCorr: number;
}

export interface LocalContribution {
  feature: string;
  featureValue: number;
  contribution: number;
}

export interface SampleExplanation {
  sampleIndex: number;
  actualTarget: number;
  predictedValue: number;
  baseValue: number;
  additivityError: number;
  contributions: LocalContribution[];
  tag?: 'low_risk' | 'high_risk' | 'median_case';
}

export interface ExplainReport {
  winnerName: string;
  winnerDisplayName: string;
  taskType: TaskType;
  featureCount: number;
  globalImportances: GlobalImportanceItem[];
  topKFeatures: string[];
  topKCumulativeSharePct: number;
  sampleExplanations: SampleExplanation[];
  featuredLowRiskIndex: number;
  featuredHighRiskIndex: number;
}

export interface ToolCallRecord {
  id: string;
  toolName: string;
  argsSummary: string;
  status: 'running' | 'done' | 'error';
  observation: string;
  durationMs: number;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  thought?: string;
  toolCalls?: ToolCallRecord[];
  targetStage?: StageId;
  mode?: 'builtin' | 'llm';
}

export interface LlmSettings {
  enabled: boolean;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

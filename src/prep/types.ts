export type TaskType = 'classification' | 'regression';
export type ArchMode = 'iterative' | 'single';
export type StrategyMode = 'robust_indicator' | 'traditional' | 'naive';

export interface WorkbenchDataset {
  id: string;
  name: string;
  group: 'dev' | 'holdout' | 'custom';
  taskType: TaskType;
  targetCol: string;
  defaultDelimiter: string;
  defaultHeaderRow: number;
  summary: string;
  rawCsv: string;
}

export type InferredRole =
  | 'id'
  | 'constant'
  | 'datetime'
  | 'composite_pair'
  | 'numeric_clean'
  | 'numeric_dirty'
  | 'categorical'
  | 'suspected_leakage';

export interface ColumnProfile {
  rawName: string;
  cleanName: string;
  inferredRole: InferredRole;
  missingCount: number;
  missingRate: number;
  nunique: number;
  uniqueRatio: number;
  skewness: number | null;
  outlierRate: number | null;
  missingTargetCorr: number | null;
  informativeMissing: boolean;
  leakageScore: number | null;
  leakageReason: string | null;
  sampleValues: string[];
}

export interface Tier1Config {
  encoding: string;
  delimiter: string;
  headerRow: number;
  extraNullTokens: string[];
  decimalCommaCols: string[];
  numericCols: string[];
  datetimeCols: string[];
  categoricalCols: string[];
  extractScientificAndPrefixUnits: boolean;
  flexibleDatetimeParse: boolean;
  normalizeCategories: boolean;
}

export interface ContractViolation {
  stage: 'raw_ingestion' | 'tier1' | 'post_pipeline';
  column: string | null;
  check: string;
  message: string;
  failingSamples: string[];
}

export interface ContractStageReport {
  stage: 'raw_ingestion' | 'tier1' | 'post_pipeline';
  passed: boolean;
  violations: ContractViolation[];
  checkedRowsTrain: number;
  checkedRowsTest: number;
}

export interface RepairStep {
  iteration: number;
  stage: string;
  passed: boolean;
  violations: ContractViolation[];
  patchesApplied: string[];
  durationMs: number;
}

export interface DroppedColumnAudit {
  column: string;
  role: string;
  reason: string;
  leakageScore: number | null;
}

export interface DriftAuditItem {
  feature: string;
  ksStat: number;
  psi: number;
}

export interface AdversarialCheckResult {
  passed: boolean;
  testedAt: string;
  mutatedTestRows: number;
  outputFeatureCount: number;
  nanCountAfterMutation: number;
  infCountAfterMutation: number;
  trainMediansUnchanged: boolean;
  droppedColsUnchanged: boolean;
  sampleNote: string;
}

export interface FittedPipelineModel {
  numericCols: string[];
  categoricalCols: string[];
  dropCols: string[];
  medians: Record<string, number>;
  iqrBounds: Record<string, { lower: number; upper: number }>;
  stdStats: Record<string, { mean: number; scale: number }>;
  yeoLambdas: Record<string, number>;
  robustStats: Record<string, { median: number; iqr: number }>;
  indicatorCols: string[];
  oheCategories: Record<string, string[]>;
  featureNamesOut: string[];
}

export interface PrepRunResult {
  success: boolean;
  datasetId: string;
  datasetName: string;
  taskType: TaskType;
  targetCol: string;
  architecture: ArchMode;
  strategy: StrategyMode;
  durationMs: number;
  repairCount: number;
  repairedFromFailure: boolean;
  failureStage: string | null;
  failureReason: string | null;
  rawCsv: string;
  tier1: Tier1Config | null;
  rawHeaders: string[];
  rawRowsPreview: string[][];
  rawRowCount: number;
  rawColCount: number;
  rawTrainRowsCount: number;
  cleanTrainRowsCount: number;
  rawTestRowsCount: number;
  cleanTestRowsCount: number;
  trainDuplicatesRemoved: number;
  trainTargetMissingRemoved: number;
  targetRateBefore: number | null;
  targetRateAfter: number | null;
  targetDriftAbs: number;
  profiles: ColumnProfile[];
  droppedColumns: DroppedColumnAudit[];
  driftMetrics: DriftAuditItem[];
  meanPsi: number;
  maxPsi: number;
  contractReports: ContractStageReport[];
  trace: RepairStep[];
  featureNamesOut: string[];
  XTrainClean: number[][];
  XTestClean: number[][];
  yTrainClean: number[];
  yTestRaw: number[];
  XTestRawRows: Record<string, unknown>[];
  fittedModel: FittedPipelineModel | null;
}

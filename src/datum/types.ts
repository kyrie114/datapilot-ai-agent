export type ArtifactTab = 'viz' | 'audit' | 'code' | 'report' | 'diff';
export type StrategyPreference = 'robust_indicator' | 'traditional';
export type SplitMode = 'ml_split' | 'full_table';
export type ExecMode = 'plan_first' | 'auto';
export type ConnMode = 'direct' | 'proxy';

export interface GuardrailsConfig {
  protectTarget: boolean;
  protectBinary: boolean;
  noTestRowDelete: boolean;
  interceptLeakage: boolean;
  skewThreshold: number;
  maxSteps: number;
}

export interface AgentConfig {
  connMode: ConnMode;
  endpoint: string;
  model: string;
  apiKey: string;
  thinking: boolean;
  execMode: ExecMode;
  splitMode: SplitMode;
  strategy: StrategyPreference;
  systemPrompt: string;
  guardrails: GuardrailsConfig;
}

export interface StagedFile {
  name: string;
  rawCsv: string;
  encodingNote: string;
  targetCol: string;
  taskType: 'classification' | 'regression';
  columns: string[];
  sheetNames?: string[];
  activeSheet?: string;
  sheetCsvMap?: Record<string, string>;
  rowCountApprox: number;
  colCountApprox: number;
}

export interface PlanStep {
  id: string;
  title: string;
  desc: string;
  checked: boolean;
  code: string;
  stepKind:
    | 'tier1_repair'
    | 'leakage_dedup'
    | 'impute_indicator'
    | 'skew_scale'
    | 'encode_categorical'
    | 'custom_python';
}

export interface DecisionRecord {
  version: string;
  stepKind: string;
  stageTitle: string;
  targetColumns: string[];
  action: string;
  rationale: string;
  metrics: string;
}

export interface TraceEntry {
  label: string;
  content: string;
  kind: 'info' | 'ok' | 'err' | 'warn' | 'code';
}

export interface ArtifactTrigger {
  title: string;
  subtitle: string;
  tab: ArtifactTab;
  focusCol?: string;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'agent';
  text: string;
  fileLabel?: string;
  isThinking?: boolean;
  isStreaming?: boolean;
  traceOpen?: boolean;
  traceSummary?: string;
  traces: TraceEntry[];
  planTitle?: string;
  planSteps?: PlanStep[];
  planExecuted?: boolean;
  artifacts: ArtifactTrigger[];
}

export type CellValue = string | number | null;

export interface SnapshotRecord {
  ver: string;
  title: string;
  code: string;
  columns: string[];
  colTypes: ('num' | 'str')[];
  rows: CellValue[][];
  splitTags: ('train' | 'test')[];
  changedCells: number;
  stepKind: string;
}

export interface HotColSummary {
  col: string;
  skew: number;
  out: number;
}

export interface RolesSummary {
  targetCols: string[];
  binaryCols: string[];
  continuousCols: string[];
  categoricalCols: string[];
  idCols: string[];
  constantCols: string[];
  leakageCols: string[];
}

export interface LeakageAuditRow {
  column: string;
  role: string;
  score: number | null;
  reason: string;
  dropped: boolean;
}

export interface MnarAuditRow {
  column: string;
  missingRate: number;
  missingTargetCorr: number | null;
  informativeMissing: boolean;
  skewness: number | null;
}

export interface DriftFeatureMetric {
  feature: string;
  ksStat: number;
  psi: number;
}

export interface DatasetInspection {
  ok: boolean;
  version: string;
  shape: { rows: number; cols: number };
  trainRows: number;
  testRows: number;
  totalMissing: number;
  trainDuplicates: number;
  targetCol: string;
  taskType: 'classification' | 'regression';
  ingestionRepaired: boolean;
  ingestionPatches: string[];
  tier1Patches: string[];
  roles: RolesSummary;
  dirtyNumericCols: string[];
  dirtyDatetimeCols: string[];
  compositePairCols: string[];
  missingCols: Array<{ col: string; missing: number; pct: number }>;
  nearConstantCols: Array<{ col: string; dominantPct: number }>;
  highlySkewedCols: Array<{
    col: string;
    skew: number;
    min: number | null;
    median: number | null;
    max: number | null;
    iqrOutliers: number;
  }>;
  highCorrPairs: Array<{ colA: string; colB: string; r: number }>;
  leakageCandidates: LeakageAuditRow[];
  mnarCols: MnarAuditRow[];
}

export interface HistStats {
  empty: boolean;
  min: number;
  q1: number;
  median: number;
  q3: number;
  iqr: number;
  max: number;
  mean: number;
  std: number;
  skew: number;
  iqrOutliers: number;
  counts: number[];
  edges: number[];
}

export interface ColumnVizData {
  ok: boolean;
  column: string;
  currentVer: string;
  before: HistStats;
  after: HistStats;
}

export interface DiffCell {
  v: CellValue;
  old: CellValue | null;
  c: boolean;
}

export interface DiffPageData {
  columns: string[];
  totalCols: number;
  shownCols: number;
  totalRows: number;
  changedRows: number;
  totalChangedCells: number;
  page: number;
  pageSize: number;
  rows: Array<{ idx: number; split: 'train' | 'test'; cells: DiffCell[] }>;
}

export interface MetaBundle {
  filename: string;
  currentIdx: number;
  splitMode: SplitMode;
  decisionCount: number;
  targetCol: string;
  taskType: 'classification' | 'regression';
  snapshots: Array<{
    ver: string;
    title: string;
    code: string;
    shape: [number, number];
    changedCells: number;
  }>;
  columns: string[];
  numericCols: string[];
  roles: RolesSummary;
  hotCols: HotColSummary[];
  changedCols: string[];
  ingestionPatches: string[];
  tier1Patches: string[];
}

export interface AuditBundle {
  targetCol: string;
  taskType: 'classification' | 'regression';
  trainRowsBefore: number;
  trainRowsNow: number;
  testRowsBefore: number;
  testRowsNow: number;
  targetDriftAbs: number;
  meanPsi: number;
  maxPsi: number;
  leakageRows: LeakageAuditRow[];
  mnarRows: MnarAuditRow[];
  driftMetrics: DriftFeatureMetric[];
}

export interface AdversarialAuditResult {
  passed: boolean;
  mutatedTestRows: number;
  nanCount: number;
  infCount: number;
  trainParamsIntact: boolean;
  note: string;
}

export interface VisualDashboardData {
  currentVer: string;
  splitMode: SplitMode;
  kpis: {
    rowsBefore: number;
    rowsNow: number;
    colsBefore: number;
    colsNow: number;
    missingBefore: number;
    missingNow: number;
    skewedBefore: number;
    skewedNow: number;
    duplicatesBefore: number;
    duplicatesNow: number;
  };
  missingByCol: Array<{
    col: string;
    missingBefore: number;
    missingNow: number;
    pctBefore: number;
    pctNow: number;
  }>;
  cardinalityByCol: Array<{
    col: string;
    uniqueCount: number;
    nonNullCount: number;
    colType: 'num' | 'str';
  }>;
  correlation: {
    labels: string[];
    pairs: Array<[number, number, number]>;
  };
  selectedNumCol: string;
  numericCols: string[];
  skewBadges: Array<{ col: string; skew: number; outliers: number }>;
  distCompare: {
    labels: string[];
    beforeCounts: number[];
    afterCounts: number[];
    beforeStats: HistStats;
    afterStats: HistStats;
  };
  outlierScatter: {
    col: string;
    normalPoints: Array<[number, number]>;
    outlierPoints: Array<[number, number]>;
    q1: number;
    median: number;
    q3: number;
    lowerFence: number;
    upperFence: number;
  };
  categoricalCols: string[];
  selectedCatCol: string;
  categoryBars: Array<{ label: string; count: number }>;
}

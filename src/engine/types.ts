export type CellValue = string | number | boolean | null | undefined;
export type DataRow = Record<string, CellValue>;
export type ViewTab = 'diagnosis' | 'table' | 'pipeline';

export interface DatasetPayload {
  id: string;
  name: string;
  domain: string;
  description: string;
  columns: string[];
  rows: DataRow[];
}

export type InferredColumnType =
  | 'continuous'
  | 'binary'
  | 'categorical'
  | 'date'
  | 'id'
  | 'constant';

export interface ColumnAudit {
  name: string;
  inferredType: InferredColumnType;
  trueMissingCount: number;
  pseudoMissingCount: number;
  totalMissingCount: number;
  missingRatePct: number;
  whitespaceOrCaseDirtyCount: number;
  unitPollutedCount: number;
  mixedDateCount: number;
  uniqueCount: number;
  outlierCount: number;
  negativeOutlierCount: number;
  headerIssue: string | null;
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

export interface QualityScoreBreakdown {
  overall: number;
  completeness: number;
  uniqueness: number;
  consistency: number;
  validity: number;
  schemaHygiene: number;
}

export type IssueSeverity = 'high' | 'medium' | 'low';

export interface DiagnosticIssue {
  id: string;
  severity: IssueSeverity;
  issueType:
    | 'header_dirty'
    | 'pseudo_null_or_case'
    | 'unit_polluted'
    | 'date_format'
    | 'duplicates'
    | 'constant_column'
    | 'missing_values'
    | 'outliers';
  title: string;
  description: string;
  affectedColumns: string[];
  affectedCount: number;
  recommendedTool: string;
  defaultArgs: Record<string, unknown>;
}

export interface AuditSummary {
  rowCount: number;
  columnCount: number;
  duplicateRowCount: number;
  duplicateRowIndices: number[];
  totalMissingCells: number;
  trueMissingCells: number;
  pseudoMissingCells: number;
  whitespaceOrCaseCells: number;
  unitPollutedCells: number;
  mixedDateCells: number;
  outlierCells: number;
  headerDirtyCount: number;
  constantColumns: string[];
  idLikeColumns: string[];
  scores: QualityScoreBreakdown;
  issues: DiagnosticIssue[];
  columns: ColumnAudit[];
}

export interface CellDiff {
  rowIndex: number;
  column: string;
  before: string;
  after: string;
  stepId: string;
}

export interface CleaningStepRecord {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  timestamp: string;
  cellsChanged: number;
  rowsRemoved: number;
  colsRemoved: number;
  colsRenamed: number;
  diffs: CellDiff[];
  pythonSnippet: string;
}

export interface HistorySnapshot {
  columns: string[];
  rows: DataRow[];
  audit: AuditSummary;
  steps: CleaningStepRecord[];
  cellDiffMap: Record<string, { before: string; after: string; stepId: string }>;
  modifiedRowIndices: number[];
}

export interface ToolCallRecord {
  id: string;
  toolName: string;
  argsSummary: string;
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
  targetView?: ViewTab;
  mode?: 'builtin' | 'llm';
}

export interface LlmSettings {
  enabled: boolean;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

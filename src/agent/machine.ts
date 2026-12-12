import { assign, createMachine } from 'xstate';
import {
  applyStepToSnapshot,
  createInitialSnapshot,
  dropRedundantColumns,
  extractNumericUnits,
  handleOutliers,
  imputeMissing,
  normalizeHeaders,
  removeDuplicates,
  standardizeDates,
  standardizeTextAndNulls,
  type CleanResult,
} from '../engine/cleaner';
import type { DataRow, HistorySnapshot } from '../engine/types';
import type { AgentEventRecord, AgentStateName } from './eventLog';

export interface PlannedOperator {
  toolName: string;
  args: Record<string, unknown>;
  requiresApproval: boolean;
  impactPreview: string;
}

export interface AgentContext {
  datasetId: string;
  datasetName: string;
  history: HistorySnapshot[];
  cursor: number;
  safeCursor: number;
  plan: PlannedOperator[];
  planIndex: number;
  pendingResult: CleanResult | null;
  streamProgress: number; // 0..100
  errorMessage: string | null;
  errorCode: string | null;
  simulateFaultNext: boolean;
  lastResumeTarget: 'planning' | 'tool_use' | 'approval_gate';
  sessionId: string;
  events: AgentEventRecord[];
  startedAtMs: number;
}

export type AgentMachineEvent =
  | { type: 'LOAD_DATASET'; id: string; name: string; columns: string[]; rows: DataRow[] }
  | { type: 'START'; operators?: PlannedOperator[]; simulateFault?: boolean }
  | { type: 'START_SINGLE'; operator: PlannedOperator; simulateFault?: boolean }
  | { type: 'PLAN_READY'; plan: PlannedOperator[] }
  | { type: 'STEP_PROCEED' }
  | { type: 'APPROVE' }
  | { type: 'SKIP_GATE' }
  | { type: 'REJECT' }
  | { type: 'STREAM_TICK'; progress: number }
  | { type: 'STREAM_DONE' }
  | { type: 'FAIL'; code: string; message: string }
  | { type: 'RETRY' }
  | { type: 'SKIP_ERROR' }
  | { type: 'ROLLBACK_SAFE' }
  | { type: 'CANCEL' }
  | { type: 'RESUME' }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'RESET' }
  | { type: 'TOGGLE_FAULT_SIM'; enabled: boolean };

const DESTRUCTIVE_TOOLS = new Set([
  'remove_duplicates',
  'drop_redundant_columns',
  'handle_outliers',
]);

export function buildPlanFromSnapshot(snap: HistorySnapshot): PlannedOperator[] {
  const issues = snap.audit.issues;
  const plan: PlannedOperator[] = [];
  const hasType = (t: string) => issues.some((i) => i.issueType === t);

  if (hasType('header_dirty')) {
    const cnt = snap.audit.headerDirtyCount;
    plan.push({
      toolName: 'normalize_headers',
      args: {},
      requiresApproval: false,
      impactPreview: `±${cnt} cols`,
    });
  }
  if (hasType('pseudo_null_or_case')) {
    const cnt = snap.audit.pseudoMissingCells + snap.audit.whitespaceOrCaseCells;
    plan.push({
      toolName: 'standardize_text_and_nulls',
      args: {},
      requiresApproval: false,
      impactPreview: `~${cnt} cells`,
    });
  }
  if (hasType('unit_polluted')) {
    plan.push({
      toolName: 'extract_numeric_units',
      args: {},
      requiresApproval: false,
      impactPreview: `~${snap.audit.unitPollutedCells} cells`,
    });
  }
  if (hasType('date_format')) {
    plan.push({
      toolName: 'standardize_dates',
      args: { deriveYear: false },
      requiresApproval: false,
      impactPreview: `~${snap.audit.mixedDateCells} cells`,
    });
  }
  if (hasType('duplicates')) {
    plan.push({
      toolName: 'remove_duplicates',
      args: {},
      requiresApproval: true,
      impactPreview: `-${snap.audit.duplicateRowCount} rows`,
    });
  }
  if (hasType('constant_column')) {
    plan.push({
      toolName: 'drop_redundant_columns',
      args: { dropConstant: true, dropId: false },
      requiresApproval: true,
      impactPreview: `-${snap.audit.constantColumns.length} cols`,
    });
  }
  if (hasType('missing_values')) {
    plan.push({
      toolName: 'impute_missing',
      args: { strategy: 'median' },
      requiresApproval: false,
      impactPreview: `~${snap.audit.totalMissingCells} cells`,
    });
  }
  if (hasType('outliers')) {
    plan.push({
      toolName: 'handle_outliers',
      args: { method: 'iqr_winsorize' },
      requiresApproval: true,
      impactPreview: `~${snap.audit.outlierCells} cells`,
    });
  }
  return plan;
}

export function runOperator(
  snap: HistorySnapshot,
  op: PlannedOperator
): CleanResult {
  const { rows, columns } = snap;
  switch (op.toolName) {
    case 'normalize_headers':
      return normalizeHeaders(rows, columns);
    case 'standardize_text_and_nulls':
      return standardizeTextAndNulls(rows, columns);
    case 'extract_numeric_units':
      return extractNumericUnits(rows, columns);
    case 'standardize_dates':
      return standardizeDates(rows, columns, Boolean(op.args.deriveYear));
    case 'remove_duplicates':
      return removeDuplicates(rows, columns);
    case 'drop_redundant_columns':
      return dropRedundantColumns(rows, columns, {
        dropConstant: op.args.dropConstant !== false,
        dropId: Boolean(op.args.dropId),
      });
    case 'impute_missing': {
      const s = String(op.args.strategy ?? 'median');
      const valid = ['median', 'mean', 'mode', 'drop_rows'].includes(s)
        ? (s as 'median' | 'mean' | 'mode' | 'drop_rows')
        : 'median';
      return imputeMissing(rows, columns, valid);
    }
    case 'handle_outliers': {
      const m = String(op.args.method ?? 'iqr_winsorize');
      const valid = ['iqr_winsorize', 'zscore_clip', 'remove_rows'].includes(m)
        ? (m as 'iqr_winsorize' | 'zscore_clip' | 'remove_rows')
        : 'iqr_winsorize';
      return handleOutliers(rows, columns, valid);
    }
    default:
      throw new Error(`UNKNOWN_TOOL:${op.toolName}`);
  }
}

export function isOperatorDestructive(op: PlannedOperator): boolean {
  if (DESTRUCTIVE_TOOLS.has(op.toolName)) return true;
  if (op.toolName === 'impute_missing' && op.args.strategy === 'drop_rows') return true;
  return false;
}

function appendEvent(
  ctx: AgentContext,
  eventType: string,
  stateFrom: AgentStateName,
  stateTo: AgentStateName,
  extra: Partial<AgentEventRecord> = {}
): AgentEventRecord[] {
  const active = ctx.history[ctx.cursor];
  const rec: AgentEventRecord = {
    seq: ctx.events.length + 1,
    ts: new Date().toISOString(),
    elapsedMs: Math.max(0, Math.round(performance.now() - ctx.startedAtMs)),
    sessionId: ctx.sessionId,
    eventType,
    stateFrom,
    stateTo,
    qualityScore: active?.audit.scores.overall,
    ...extra,
    note: extra.note ?? '',
  };
  return [...ctx.events, rec];
}

export function createInitialAgentContext(params: {
  datasetId: string;
  datasetName: string;
  columns: string[];
  rows: DataRow[];
}): AgentContext {
  const snap = createInitialSnapshot(params.rows, params.columns);
  const now = performance.now();
  const sess = `sess_${Date.now().toString(36)}`;
  return {
    datasetId: params.datasetId,
    datasetName: params.datasetName,
    history: [snap],
    cursor: 0,
    safeCursor: 0,
    plan: [],
    planIndex: 0,
    pendingResult: null,
    streamProgress: 0,
    errorMessage: null,
    errorCode: null,
    simulateFaultNext: false,
    lastResumeTarget: 'planning',
    sessionId: sess,
    startedAtMs: now,
    events: [
      {
        seq: 1,
        ts: new Date().toISOString(),
        elapsedMs: 0,
        sessionId: sess,
        eventType: 'INIT',
        stateFrom: 'idle',
        stateTo: 'idle',
        qualityScore: snap.audit.scores.overall,
        note: `Loaded ${params.datasetId} (${snap.audit.rowCount}x${snap.audit.columnCount}, score=${snap.audit.scores.overall})`,
      },
    ],
  };
}

export function createCleanAgentMachine(initialCtx: AgentContext) {
  return createMachine(
    {
      id: 'cleanpilotAgent',
      initial: 'idle',
      context: initialCtx,
      states: {
        idle: {
          on: {
            START: {
              target: 'planning',
              actions: assign(({ context, event }) => {
                const customPlan = event.operators ?? null;
                return {
                  safeCursor: context.cursor,
                  plan: customPlan ?? [],
                  planIndex: 0,
                  pendingResult: null,
                  streamProgress: 0,
                  errorMessage: null,
                  errorCode: null,
                  simulateFaultNext: event.simulateFault ?? context.simulateFaultNext,
                  events: appendEvent(context, 'START', 'idle', 'planning', {
                    note: 'Agent started planning cleaning pipeline',
                  }),
                };
              }),
            },
            START_SINGLE: {
              target: 'tool_use',
              actions: assign(({ context, event }) => ({
                safeCursor: context.cursor,
                plan: [event.operator],
                planIndex: 0,
                pendingResult: null,
                streamProgress: 0,
                errorMessage: null,
                errorCode: null,
                simulateFaultNext: event.simulateFault ?? context.simulateFaultNext,
                events: appendEvent(context, 'START_SINGLE', 'idle', 'tool_use', {
                  toolName: event.operator.toolName,
                  stepIndex: 1,
                  totalSteps: 1,
                  note: `Single operator invoked: ${event.operator.toolName}`,
                }),
              })),
            },
            UNDO: {
              guard: ({ context }) => context.cursor > 0,
              actions: assign(({ context }) => {
                const nextCursor = context.cursor - 1;
                return {
                  cursor: nextCursor,
                  events: appendEvent(context, 'UNDO', 'idle', 'idle', {
                    qualityScore: context.history[nextCursor].audit.scores.overall,
                    note: `Reverted to snapshot #${nextCursor}`,
                  }),
                };
              }),
            },
            REDO: {
              guard: ({ context }) => context.cursor < context.history.length - 1,
              actions: assign(({ context }) => {
                const nextCursor = context.cursor + 1;
                return {
                  cursor: nextCursor,
                  events: appendEvent(context, 'REDO', 'idle', 'idle', {
                    qualityScore: context.history[nextCursor].audit.scores.overall,
                    note: `Redone to snapshot #${nextCursor}`,
                  }),
                };
              }),
            },
            RESET: {
              guard: ({ context }) => context.cursor > 0,
              actions: assign(({ context }) => ({
                cursor: 0,
                events: appendEvent(context, 'RESET', 'idle', 'idle', {
                  qualityScore: context.history[0].audit.scores.overall,
                  note: 'Reset to raw snapshot #0',
                }),
              })),
            },
            LOAD_DATASET: {
              actions: assign(({ event }) =>
                createInitialAgentContext({
                  datasetId: event.id,
                  datasetName: event.name,
                  columns: event.columns,
                  rows: event.rows,
                })
              ),
            },
            TOGGLE_FAULT_SIM: {
              actions: assign(({ event }) => ({ simulateFaultNext: event.enabled })),
            },
            FAIL: {
              target: 'error',
              actions: assign(({ context, event }) => ({
                errorCode: event.code,
                errorMessage: event.message,
                events: appendEvent(context, 'FAIL', 'idle', 'error', {
                  errorCode: event.code,
                  recoverable: true,
                  note: event.message,
                }),
              })),
            },
          },
        },

        planning: {
          on: {
            PLAN_READY: [
              {
                guard: ({ event }) => event.plan.length === 0,
                target: 'success',
                actions: assign(({ context }) => ({
                  plan: [],
                  planIndex: 0,
                  events: appendEvent(context, 'PLAN_EMPTY', 'planning', 'success', {
                    note: 'No issues detected; dataset already clean',
                  }),
                })),
              },
              {
                target: 'tool_use',
                actions: assign(({ context, event }) => ({
                  plan: event.plan,
                  planIndex: 0,
                  events: appendEvent(context, 'PLAN_READY', 'planning', 'tool_use', {
                    totalSteps: event.plan.length,
                    note: `Planned ${event.plan.length} operators: ${event.plan.map((p: PlannedOperator) => p.toolName).join(' -> ')}`,
                  }),
                })),
              },
            ],
            FAIL: {
              target: 'error',
              actions: assign(({ context, event }) => ({
                errorCode: event.code,
                errorMessage: event.message,
                events: appendEvent(context, 'FAIL', 'planning', 'error', {
                  errorCode: event.code,
                  recoverable: true,
                  note: event.message,
                }),
              })),
            },
            CANCEL: {
              target: 'cancelled',
              actions: assign(({ context }) => ({
                lastResumeTarget: 'planning',
                events: appendEvent(context, 'CANCEL', 'planning', 'cancelled', {
                  note: 'Cancelled during planning',
                }),
              })),
            },
          },
        },

        tool_use: {
          on: {
            STEP_PROCEED: [
              {
                guard: ({ context }) => context.simulateFaultNext,
                target: 'error',
                actions: assign(({ context }) => {
                  const op = context.plan[context.planIndex];
                  return {
                    simulateFaultNext: false,
                    errorCode: 'OPERATOR_FAULT',
                    errorMessage: `Operator ${op?.toolName ?? 'unknown'} aborted safely due to validation fault`,
                    events: appendEvent(context, 'OPERATOR_FAULT', 'tool_use', 'error', {
                      toolName: op?.toolName,
                      stepIndex: context.planIndex + 1,
                      totalSteps: context.plan.length,
                      errorCode: 'OPERATOR_FAULT',
                      recoverable: true,
                      note: `Simulated recoverable fault on ${op?.toolName ?? 'unknown'}`,
                    }),
                  };
                }),
              },
              {
                guard: ({ context }) => {
                  const op = context.plan[context.planIndex];
                  return Boolean(op && (op.requiresApproval || isOperatorDestructive(op)));
                },
                target: 'approval_gate',
                actions: assign(({ context }) => {
                  const op = context.plan[context.planIndex];
                  const active = context.history[context.cursor];
                  const previewRes = runOperator(active, op);
                  return {
                    pendingResult: previewRes,
                    events: appendEvent(context, 'GATE_PAUSE', 'tool_use', 'approval_gate', {
                      toolName: op.toolName,
                      stepIndex: context.planIndex + 1,
                      totalSteps: context.plan.length,
                      rowsDelta: -previewRes.record.rowsRemoved,
                      colsDelta: -previewRes.record.colsRemoved,
                      cellsChanged: previewRes.record.cellsChanged,
                      note: `Awaiting approval before ${op.toolName} (${previewRes.record.summary})`,
                    }),
                  };
                }),
              },
              {
                target: 'streaming',
                actions: assign(({ context }) => {
                  const op = context.plan[context.planIndex];
                  const active = context.history[context.cursor];
                  const res = runOperator(active, op);
                  const nextSnap = applyStepToSnapshot(active, res);
                  const nextHist = [...context.history.slice(0, context.cursor + 1), nextSnap];
                  return {
                    history: nextHist,
                    cursor: nextHist.length - 1,
                    pendingResult: res,
                    streamProgress: 20,
                    events: appendEvent(context, 'TOOL_COMMIT', 'tool_use', 'streaming', {
                      toolName: op.toolName,
                      stepIndex: context.planIndex + 1,
                      totalSteps: context.plan.length,
                      cellsChanged: res.record.cellsChanged,
                      rowsDelta: -res.record.rowsRemoved,
                      colsDelta: -res.record.colsRemoved,
                      qualityScore: nextSnap.audit.scores.overall,
                      note: `Executed ${op.toolName}; streaming ${res.record.cellsChanged} diffs`,
                    }),
                  };
                }),
              },
            ],
            FAIL: {
              target: 'error',
              actions: assign(({ context, event }) => ({
                errorCode: event.code,
                errorMessage: event.message,
                events: appendEvent(context, 'FAIL', 'tool_use', 'error', {
                  errorCode: event.code,
                  recoverable: true,
                  note: event.message,
                }),
              })),
            },
            CANCEL: {
              target: 'cancelled',
              actions: assign(({ context }) => ({
                lastResumeTarget: 'tool_use',
                events: appendEvent(context, 'CANCEL', 'tool_use', 'cancelled', {
                  stepIndex: context.planIndex + 1,
                  totalSteps: context.plan.length,
                  note: 'User cancelled during tool execution',
                }),
              })),
            },
          },
        },

        approval_gate: {
          on: {
            APPROVE: {
              target: 'streaming',
              actions: assign(({ context }) => {
                const op = context.plan[context.planIndex];
                const active = context.history[context.cursor];
                const res = context.pendingResult ?? runOperator(active, op);
                const nextSnap = applyStepToSnapshot(active, res);
                const nextHist = [...context.history.slice(0, context.cursor + 1), nextSnap];
                return {
                  history: nextHist,
                  cursor: nextHist.length - 1,
                  pendingResult: res,
                  streamProgress: 25,
                  events: appendEvent(context, 'APPROVE', 'approval_gate', 'streaming', {
                    toolName: op.toolName,
                    stepIndex: context.planIndex + 1,
                    totalSteps: context.plan.length,
                    cellsChanged: res.record.cellsChanged,
                    rowsDelta: -res.record.rowsRemoved,
                    colsDelta: -res.record.colsRemoved,
                    qualityScore: nextSnap.audit.scores.overall,
                    note: `Human approved ${op.toolName}`,
                  }),
                };
              }),
            },
            SKIP_GATE: [
              {
                guard: ({ context }) => context.planIndex + 1 < context.plan.length,
                target: 'tool_use',
                actions: assign(({ context }) => {
                  const op = context.plan[context.planIndex];
                  return {
                    planIndex: context.planIndex + 1,
                    pendingResult: null,
                    events: appendEvent(context, 'SKIP_GATE', 'approval_gate', 'tool_use', {
                      toolName: op.toolName,
                      stepIndex: context.planIndex + 1,
                      totalSteps: context.plan.length,
                      note: `User intervened & skipped ${op.toolName}`,
                    }),
                  };
                }),
              },
              {
                target: 'success',
                actions: assign(({ context }) => ({
                  pendingResult: null,
                  events: appendEvent(context, 'SKIP_GATE', 'approval_gate', 'success', {
                    note: 'Skipped final gated step; pipeline complete',
                  }),
                })),
              },
            ],
            REJECT: {
              target: 'cancelled',
              actions: assign(({ context }) => {
                const op = context.plan[context.planIndex];
                return {
                  pendingResult: null,
                  lastResumeTarget: 'approval_gate',
                  events: appendEvent(context, 'REJECT', 'approval_gate', 'cancelled', {
                    toolName: op?.toolName,
                    note: `User rejected gate at ${op?.toolName ?? 'step'}`,
                  }),
                };
              }),
            },
            CANCEL: {
              target: 'cancelled',
              actions: assign(({ context }) => ({
                pendingResult: null,
                lastResumeTarget: 'approval_gate',
                events: appendEvent(context, 'CANCEL', 'approval_gate', 'cancelled', {
                  note: 'Cancelled at approval gate',
                }),
              })),
            },
          },
        },

        streaming: {
          on: {
            STREAM_TICK: {
              actions: assign(({ event }) => ({ streamProgress: event.progress })),
            },
            STREAM_DONE: [
              {
                guard: ({ context }) => context.planIndex + 1 < context.plan.length,
                target: 'tool_use',
                actions: assign(({ context }) => ({
                  planIndex: context.planIndex + 1,
                  pendingResult: null,
                  streamProgress: 0,
                  events: appendEvent(context, 'STREAM_NEXT', 'streaming', 'tool_use', {
                    stepIndex: context.planIndex + 2,
                    totalSteps: context.plan.length,
                    note: `Proceeding to step ${context.planIndex + 2}/${context.plan.length}`,
                  }),
                })),
              },
              {
                target: 'success',
                actions: assign(({ context }) => {
                  const snap = context.history[context.cursor];
                  return {
                    pendingResult: null,
                    streamProgress: 100,
                    events: appendEvent(context, 'PIPELINE_COMPLETE', 'streaming', 'success', {
                      qualityScore: snap.audit.scores.overall,
                      note: `Completed ${context.plan.length} steps; quality score ${snap.audit.scores.overall}/100`,
                    }),
                  };
                }),
              },
            ],
            CANCEL: {
              target: 'cancelled',
              actions: assign(({ context }) => ({
                lastResumeTarget: 'tool_use',
                events: appendEvent(context, 'CANCEL', 'streaming', 'cancelled', {
                  note: 'Cancelled while streaming results',
                }),
              })),
            },
          },
        },

        error: {
          on: {
            RETRY: {
              target: 'tool_use',
              actions: assign(({ context }) => ({
                errorMessage: null,
                errorCode: null,
                simulateFaultNext: false,
                events: appendEvent(context, 'RETRY', 'error', 'tool_use', {
                  toolName: context.plan[context.planIndex]?.toolName,
                  note: 'Retrying failed operator after clearing fault flag',
                }),
              })),
            },
            SKIP_ERROR: [
              {
                guard: ({ context }) => context.planIndex + 1 < context.plan.length,
                target: 'tool_use',
                actions: assign(({ context }) => ({
                  planIndex: context.planIndex + 1,
                  errorMessage: null,
                  errorCode: null,
                  events: appendEvent(context, 'SKIP_ERROR', 'error', 'tool_use', {
                    note: 'Skipped faulted operator and moved to next step',
                  }),
                })),
              },
              {
                target: 'idle',
                actions: assign(({ context }) => ({
                  errorMessage: null,
                  errorCode: null,
                  events: appendEvent(context, 'SKIP_ERROR', 'error', 'idle', {
                    note: 'Skipped faulted step and returned to idle',
                  }),
                })),
              },
            ],
            ROLLBACK_SAFE: {
              target: 'idle',
              actions: assign(({ context }) => ({
                cursor: context.safeCursor,
                errorMessage: null,
                errorCode: null,
                plan: [],
                planIndex: 0,
                events: appendEvent(context, 'ROLLBACK_SAFE', 'error', 'idle', {
                  qualityScore: context.history[context.safeCursor].audit.scores.overall,
                  note: `Rolled back to safe checkpoint #${context.safeCursor}`,
                }),
              })),
            },
            RESET: {
              target: 'idle',
              actions: assign(({ context }) => ({
                cursor: 0,
                errorMessage: null,
                errorCode: null,
                plan: [],
                planIndex: 0,
                events: appendEvent(context, 'RESET', 'error', 'idle', {
                  note: 'Reset from error to raw snapshot #0',
                }),
              })),
            },
          },
        },

        success: {
          on: {
            START: {
              target: 'planning',
              actions: assign(({ context, event }) => ({
                safeCursor: context.cursor,
                plan: event.operators ?? [],
                planIndex: 0,
                pendingResult: null,
                streamProgress: 0,
                simulateFaultNext: event.simulateFault ?? context.simulateFaultNext,
                events: appendEvent(context, 'START', 'success', 'planning', {
                  note: 'Started new cleaning pass from success state',
                }),
              })),
            },
            START_SINGLE: {
              target: 'tool_use',
              actions: assign(({ context, event }) => ({
                safeCursor: context.cursor,
                plan: [event.operator],
                planIndex: 0,
                pendingResult: null,
                streamProgress: 0,
                events: appendEvent(context, 'START_SINGLE', 'success', 'tool_use', {
                  toolName: event.operator.toolName,
                  note: `Single operator from success: ${event.operator.toolName}`,
                }),
              })),
            },
            UNDO: {
              target: 'idle',
              guard: ({ context }) => context.cursor > 0,
              actions: assign(({ context }) => ({
                cursor: context.cursor - 1,
                events: appendEvent(context, 'UNDO', 'success', 'idle', {
                  qualityScore: context.history[context.cursor - 1].audit.scores.overall,
                  note: 'Undid step from success state',
                }),
              })),
            },
            RESET: {
              target: 'idle',
              actions: assign(({ context }) => ({
                cursor: 0,
                plan: [],
                planIndex: 0,
                events: appendEvent(context, 'RESET', 'success', 'idle', {
                  qualityScore: context.history[0].audit.scores.overall,
                  note: 'Reset to initial dataset',
                }),
              })),
            },
            LOAD_DATASET: {
              target: 'idle',
              actions: assign(({ event }) =>
                createInitialAgentContext({
                  datasetId: event.id,
                  datasetName: event.name,
                  columns: event.columns,
                  rows: event.rows,
                })
              ),
            },
            TOGGLE_FAULT_SIM: {
              actions: assign(({ event }) => ({ simulateFaultNext: event.enabled })),
            },
            FAIL: {
              target: 'error',
              actions: assign(({ context, event }) => ({
                errorCode: event.code,
                errorMessage: event.message,
                events: appendEvent(context, 'FAIL', 'success', 'error', {
                  errorCode: event.code,
                  recoverable: true,
                  note: event.message,
                }),
              })),
            },
          },
        },

        cancelled: {
          on: {
            RESUME: [
              {
                guard: ({ context }) => context.plan.length > 0 && context.planIndex < context.plan.length,
                target: 'tool_use',
                actions: assign(({ context }) => ({
                  events: appendEvent(context, 'RESUME', 'cancelled', 'tool_use', {
                    stepIndex: context.planIndex + 1,
                    totalSteps: context.plan.length,
                    note: 'Resumed cancelled pipeline',
                  }),
                })),
              },
              {
                target: 'idle',
                actions: assign(({ context }) => ({
                  events: appendEvent(context, 'RESUME', 'cancelled', 'idle', {
                    note: 'Nothing left to resume; returned to idle',
                  }),
                })),
              },
            ],
            ROLLBACK_SAFE: {
              target: 'idle',
              actions: assign(({ context }) => ({
                cursor: context.safeCursor,
                plan: [],
                planIndex: 0,
                events: appendEvent(context, 'ROLLBACK_SAFE', 'cancelled', 'idle', {
                  note: `Rolled back cancelled run to #${context.safeCursor}`,
                }),
              })),
            },
            RESET: {
              target: 'idle',
              actions: assign(({ context }) => ({
                cursor: 0,
                plan: [],
                planIndex: 0,
                events: appendEvent(context, 'RESET', 'cancelled', 'idle', {
                  note: 'Reset cancelled run to raw snapshot #0',
                }),
              })),
            },
            START: {
              target: 'planning',
              actions: assign(({ context, event }) => ({
                safeCursor: context.cursor,
                plan: event.operators ?? [],
                planIndex: 0,
                events: appendEvent(context, 'START', 'cancelled', 'planning', {
                  note: 'Restarted pipeline from cancelled state',
                }),
              })),
            },
          },
        },
      },
    }
  );
}

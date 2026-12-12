export type AgentStateName =
  | 'idle'
  | 'planning'
  | 'tool_use'
  | 'approval_gate'
  | 'streaming'
  | 'error'
  | 'success'
  | 'cancelled';

export interface AgentEventRecord {
  seq: number;
  ts: string;
  elapsedMs: number;
  sessionId: string;
  eventType: string;
  stateFrom: AgentStateName;
  stateTo: AgentStateName;
  toolName?: string;
  stepIndex?: number;
  totalSteps?: number;
  rowsDelta?: number;
  colsDelta?: number;
  cellsChanged?: number;
  qualityScore?: number;
  errorCode?: string;
  recoverable?: boolean;
  note: string;
}

export function createSessionId(prefix = 'sess'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export class AgentEventStream {
  public readonly sessionId: string;
  private readonly t0: number;
  private records: AgentEventRecord[] = [];

  constructor(sessionId?: string) {
    this.sessionId = sessionId ?? createSessionId();
    this.t0 = performance.now();
  }

  public push(entry: Omit<AgentEventRecord, 'seq' | 'ts' | 'elapsedMs' | 'sessionId'>): AgentEventRecord {
    const rec: AgentEventRecord = {
      seq: this.records.length + 1,
      ts: new Date().toISOString(),
      elapsedMs: Math.round(performance.now() - this.t0),
      sessionId: this.sessionId,
      ...entry,
    };
    this.records.push(rec);
    return rec;
  }

  public getAll(): AgentEventRecord[] {
    return this.records.slice();
  }

  public toJson(): string {
    return JSON.stringify(this.records, null, 2);
  }
}

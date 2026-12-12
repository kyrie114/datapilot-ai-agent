import { Download } from 'lucide-react';
import type { AgentStateName } from '../agent/eventLog';
import type { AgentContext } from '../agent/machine';

const ALL_STATES: AgentStateName[] = [
  'idle',
  'planning',
  'tool_use',
  'approval_gate',
  'streaming',
  'error',
  'success',
  'cancelled',
];

export function InspectorDrawer(props: {
  stateName: AgentStateName;
  context: AgentContext;
  onExportEvents: () => void;
}) {
  const { stateName, context, onExportEvents } = props;
  const recent = context.events.slice(-8).reverse();

  return (
    <section className="inspector-drawer" aria-label="状态机与原始事件流检查器">
      <div className="card-toolbar">
        <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.82rem' }}>
          XState: cleanpilotAgent [{context.sessionId}]
        </span>
        <button
          type="button"
          className="icon-btn"
          onClick={onExportEvents}
          aria-label="下载原始事件流 JSON"
        >
          <Download size={14} />
        </button>
      </div>

      <div className="state-chip-grid" role="list" aria-label="状态节点列表">
        {ALL_STATES.map((s) => (
          <span
            key={s}
            role="listitem"
            className={`state-node-chip ${s === stateName ? 'current' : ''}`}
          >
            {s}
          </span>
        ))}
      </div>

      <div className="table-scroll" style={{ maxHeight: 200 }}>
        <table className="clean-table tabular-nums">
          <thead>
            <tr>
              <th>#</th>
              <th>ms</th>
              <th>event</th>
              <th>transition</th>
              <th>note</th>
            </tr>
          </thead>
          <tbody>
            {recent.map((ev) => (
              <tr key={ev.seq}>
                <td>{ev.seq}</td>
                <td>{ev.elapsedMs}</td>
                <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 600 }}>{ev.eventType}</td>
                <td style={{ fontFamily: 'var(--font-mono)' }}>
                  {ev.stateFrom} → {ev.stateTo}
                </td>
                <td>{ev.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

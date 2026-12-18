import { useState } from 'react';
import type { ArtifactTab, ChatTurn, PlanStep } from '../../datum/types';
import { DatumGridMark } from './Sidebar';

function escapeHtml(str: string): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderMarkdownLite(md: string): string {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out: string[] = [];
  let inUl = false;
  let inTable = false;

  const inlineFmt = (s: string) =>
    escapeHtml(s)
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  const closeBlocks = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      closeBlocks();
      continue;
    }
    if (line.startsWith('|') && line.endsWith('|')) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      const cells = line
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!inTable) {
        inTable = true;
        out.push('<table><thead><tr>' + cells.map((c) => `<th>${inlineFmt(c)}</th>`).join('') + '</tr></thead><tbody>');
      } else {
        out.push('<tr>' + cells.map((c) => `<td>${inlineFmt(c)}</td>`).join('') + '</tr>');
      }
      continue;
    }
    if (inTable) {
      out.push('</tbody></table>');
      inTable = false;
    }

    if (line.startsWith('### ')) {
      closeBlocks();
      out.push(`<h3>${inlineFmt(line.slice(4))}</h3>`);
    } else if (line.startsWith('## ')) {
      closeBlocks();
      out.push(`<h2>${inlineFmt(line.slice(3))}</h2>`);
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      if (!inUl) {
        out.push('<ul>');
        inUl = true;
      }
      out.push(`<li>${inlineFmt(line.slice(2))}</li>`);
    } else {
      closeBlocks();
      out.push(`<p>${inlineFmt(line)}</p>`);
    }
  }
  closeBlocks();
  return out.join('');
}

interface PlanCardProps {
  title: string;
  steps: PlanStep[];
  executed?: boolean;
  onExecute: (selected: PlanStep[]) => void;
}

function PlanCard({ title, steps, executed, onExecute }: PlanCardProps) {
  const [checkedIds, setCheckedIds] = useState<Set<string>>(
    () => new Set(steps.filter((s) => s.checked !== false).map((s) => s.id))
  );

  const toggle = (id: string) => {
    if (executed) return;
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="plan-matrix">
      <div className="plan-matrix-header">
        <span className="plan-title">{title}</span>
        <span className="mono plan-count">
          {checkedIds.size}/{steps.length} SELECTED
        </span>
      </div>
      <div className="plan-list">
        {steps.map((st, idx) => (
          <label key={st.id} className={`plan-item ${checkedIds.has(st.id) ? 'checked' : ''}`}>
            <input
              type="checkbox"
              disabled={executed}
              checked={checkedIds.has(st.id)}
              onChange={() => toggle(st.id)}
            />
            <span className="plan-idx mono">{String(idx + 1).padStart(2, '0')}</span>
            <div className="plan-item-body">
              <div className="plan-item-title">{st.title}</div>
              <div className="plan-item-desc">{st.desc}</div>
            </div>
          </label>
        ))}
      </div>
      <div className="plan-actions">
        <button
          type="button"
          className="btn-signal"
          disabled={executed || checkedIds.size === 0}
          onClick={() => {
            const selected = steps.filter((s) => checkedIds.has(s.id));
            onExecute(selected);
          }}
        >
          {executed ? '已按序执行完成' : '确认并执行所选步骤 →'}
        </button>
      </div>
    </div>
  );
}

interface ChatThreadProps {
  turns: ChatTurn[];
  onExecutePlan: (turnId: string, selected: PlanStep[]) => void;
  onOpenArtifact: (tab: ArtifactTab, focusCol?: string) => void;
}

export function ChatThread({ turns, onExecutePlan, onOpenArtifact }: ChatThreadProps) {
  return (
    <div className="execution-stream">
      {turns.map((turn, tIdx) =>
        turn.role === 'user' ? (
          <div key={turn.id} className="directive-block">
            <div className="directive-meta">
              <span className="directive-tag mono">DIRECTIVE #{String(Math.floor(tIdx / 2) + 1).padStart(2, '0')}</span>
              {turn.fileLabel && (
                <span className="directive-file mono">{turn.fileLabel}</span>
              )}
            </div>
            <div className="directive-text">{turn.text}</div>
          </div>
        ) : (
          <div key={turn.id} className="dossier-block">
            <div className="dossier-header">
              <span className="dossier-brand">
                <DatumGridMark size={15} />
                <span className="mono">DATUM // ENGINE</span>
              </span>
              {turn.isThinking && turn.traces.length === 0 && !turn.text && (
                <span className="calibration-bar" aria-label="正在分析">
                  <span className="calibration-bar-fill" />
                </span>
              )}
            </div>

            {turn.traces.length > 0 && (
              <details className="trace-box" open={Boolean(turn.traceOpen)}>
                <summary className="trace-summary">
                  <span className="trace-summary-left">
                    <span className={`trace-indicator ${turn.traceSummary ? 'done' : ''}`} />
                    <span>{turn.traceSummary || '正在剖析数据结构…'}</span>
                  </span>
                  <span className="mono trace-step-count">{turn.traces.length} OPS</span>
                </summary>
                <div className="trace-body">
                  {turn.traces.map((tr, i) => (
                    <div key={i} className="trace-step">
                      <div className={`trace-step-label mono ${tr.kind === 'ok' ? 'ok' : tr.kind === 'err' ? 'err' : tr.kind === 'warn' ? 'warn' : ''}`}>
                        {tr.label}
                      </div>
                      {tr.kind === 'code' || tr.kind === 'err' ? (
                        <pre className={`trace-code ${tr.kind === 'err' ? 'err' : ''}`}>{tr.content}</pre>
                      ) : (
                        <div className="trace-step-text">{tr.content}</div>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}

            {turn.text && (
              <div
                className={`dossier-prose ${turn.isStreaming ? 'streaming' : ''}`}
                dangerouslySetInnerHTML={{ __html: renderMarkdownLite(turn.text) }}
              />
            )}

            {turn.planSteps && turn.planSteps.length > 0 && (
              <PlanCard
                title={turn.planTitle || '动态预处理方案矩阵'}
                steps={turn.planSteps}
                executed={turn.planExecuted}
                onExecute={(sel) => onExecutePlan(turn.id, sel)}
              />
            )}

            {turn.artifacts.length > 0 && (
              <div className="artifact-plates">
                {turn.artifacts.map((art, i) => (
                  <button
                    key={i}
                    type="button"
                    className="art-plate"
                    onClick={() => onOpenArtifact(art.tab, art.focusCol)}
                  >
                    <span className="art-plate-idx mono">{String(i + 1).padStart(2, '0')}</span>
                    <div className="art-plate-text">
                      <span className="art-plate-title">{art.title}</span>
                      <span className="art-plate-sub">{art.subtitle}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      )}
    </div>
  );
}

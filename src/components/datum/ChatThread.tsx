import { useState } from 'react';
import type { ArtifactTab, ChatTurn, PlanStep } from '../../datum/types';
import { DatumPrismMark } from './Sidebar';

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
    <div className="plan-card">
      <div className="plan-title">{title}</div>
      <div className="plan-list">
        {steps.map((st) => (
          <label key={st.id} className="plan-item">
            <input
              type="checkbox"
              disabled={executed}
              checked={checkedIds.has(st.id)}
              onChange={() => toggle(st.id)}
            />
            <div>
              <div>{st.title}</div>
              <div className="plan-item-desc">{st.desc}</div>
            </div>
          </label>
        ))}
      </div>
      <div className="plan-actions">
        <button
          type="button"
          className="btn-accent"
          disabled={executed}
          onClick={() => {
            const selected = steps.filter((s) => checkedIds.has(s.id));
            onExecute(selected);
          }}
        >
          {executed ? '已执行' : '确认执行'}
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
    <div className="chat-thread">
      {turns.map((turn) =>
        turn.role === 'user' ? (
          <div key={turn.id} className="msg-user">
            {turn.fileLabel && (
              <div className="msg-user-file">
                <span>{turn.fileLabel}</span>
              </div>
            )}
            <div className="msg-user-bubble">{turn.text}</div>
          </div>
        ) : (
          <div key={turn.id} className="msg-agent">
            {turn.isThinking && turn.traces.length === 0 && !turn.text && (
              <div className="typing-dots" aria-label="加载中">
                <span className="typing-dot" />
                <span className="typing-dot" />
                <span className="typing-dot" />
              </div>
            )}

            {(!turn.isThinking || turn.traces.length > 0 || Boolean(turn.text)) && (
              <div className="agent-header">
                <span className="agent-avatar">
                  <DatumPrismMark size={14} />
                </span>
                <span>Datum</span>
              </div>
            )}

            {turn.traces.length > 0 && (
              <details className="trace-box" open={Boolean(turn.traceOpen)}>
                <summary className="trace-summary">
                  <span className="trace-summary-left">
                    <span className={`trace-spinner ${turn.traceSummary ? 'done' : ''}`} />
                    <span>{turn.traceSummary || '正在分析…'}</span>
                  </span>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                    {turn.traces.length} 步
                  </span>
                </summary>
                <div className="trace-body">
                  {turn.traces.map((tr, i) => (
                    <div key={i} className="trace-step">
                      <div className={`trace-step-label ${tr.kind === 'ok' ? 'ok' : tr.kind === 'err' ? 'err' : tr.kind === 'warn' ? 'warn' : ''}`}>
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
                className={`agent-prose ${turn.isStreaming ? 'streaming' : ''}`}
                dangerouslySetInnerHTML={{ __html: renderMarkdownLite(turn.text) }}
              />
            )}

            {turn.planSteps && turn.planSteps.length > 0 && (
              <PlanCard
                title={turn.planTitle || '建议预处理方案'}
                steps={turn.planSteps}
                executed={turn.planExecuted}
                onExecute={(sel) => onExecutePlan(turn.id, sel)}
              />
            )}

            {turn.artifacts.length > 0 && (
              <div className="artifact-cards">
                {turn.artifacts.map((art, i) => (
                  <button
                    key={i}
                    type="button"
                    className="art-chip"
                    onClick={() => onOpenArtifact(art.tab, art.focusCol)}
                  >
                    <div>
                      <span className="art-chip-title">{art.title}</span>
                      <span className="art-chip-sub">{art.subtitle}</span>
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

import {
  AlertTriangle,
  Check,
  Circle,
  Columns3,
  Cpu,
  PauseOctagon,
  Play,
  RotateCcw,
  Rows3,
  ShieldAlert,
  SkipForward,
  Sparkles,
  Square,
  Undo2,
  Waves,
  X,
} from 'lucide-react';
import type { AgentStateName } from '../agent/eventLog';
import type { AgentContext } from '../agent/machine';

export type VisualLanguage = 'a' | 'b';

interface ControlSurfaceProps {
  language: VisualLanguage;
  stateName: AgentStateName;
  context: AgentContext;
  onStart: () => void;
  onApprove: () => void;
  onSkipGate: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onSkipError: () => void;
  onRollback: () => void;
  onResume: () => void;
  onReset: () => void;
}

const STATE_ARIA_TEXT: Record<AgentStateName, string> = {
  idle: '智能体空闲就绪',
  planning: '智能体正在规划清洗步骤',
  tool_use: '智能体正在执行清洗算子',
  approval_gate: '等待人工审批高影响变更',
  streaming: '正在流式写入变更对比与代码',
  error: '发生可恢复异常，请选择重试、跳过或回退',
  success: '数据清洗流水线已完成',
  cancelled: '清洗任务已暂停或取消',
};

function renderImpactTokens(ctx: AgentContext) {
  const rec = ctx.pendingResult?.record;
  const op = ctx.plan[ctx.planIndex];
  if (!rec) return null;
  const rowsRemoved = rec.rowsRemoved;
  const colsRemoved = rec.colsRemoved;
  const cellsChanged = rec.cellsChanged;
  const activeSnap = ctx.history[ctx.cursor];
  const targetCols =
    op?.toolName === 'drop_redundant_columns'
      ? activeSnap?.audit.constantColumns.join(', ')
      : op?.toolName === 'handle_outliers'
      ? activeSnap?.audit.columns
          .filter((c) => c.outlierCount > 0)
          .slice(0, 2)
          .map((c) => c.name)
          .join(', ')
      : '';

  return (
    <span className="impact-preview-band tabular-nums" aria-label={`预计影响: 删行 ${rowsRemoved}, 删列 ${colsRemoved}, 修改单元格 ${cellsChanged}`}>
      {rowsRemoved > 0 && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Rows3 size={15} />-{rowsRemoved}
        </span>
      )}
      {colsRemoved > 0 && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Columns3 size={15} />-{colsRemoved}
        </span>
      )}
      {cellsChanged > 0 && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Sparkles size={15} />~{cellsChanged}
        </span>
      )}
      {targetCols && (
        <span style={{ fontWeight: 500, fontSize: '0.78rem', opacity: 0.85 }}>
          [{targetCols}]
        </span>
      )}
      {rowsRemoved === 0 && colsRemoved === 0 && cellsChanged === 0 && (
        <span>0</span>
      )}
    </span>
  );
}

export function AgentControlSurface(props: ControlSurfaceProps) {
  const {
    language,
    stateName,
    context,
    onStart,
    onApprove,
    onSkipGate,
    onCancel,
    onRetry,
    onSkipError,
    onRollback,
    onResume,
    onReset,
  } = props;

  const currentSnap = context.history[context.cursor];
  const initialScore = context.history[0]?.audit.scores.overall ?? 0;
  const curScore = currentSnap?.audit.scores.overall ?? 0;
  const totalSteps = Math.max(1, context.plan.length || 8);
  const currentStepNum = Math.min(totalSteps, context.planIndex + 1);
  const sweepPct = Math.round((currentStepNum / totalSteps) * 100);

  if (language === 'a') {
    // ========================================================================
    // LANGUAGE A: Spatial Density + Motion ("Kinetic Rail")
    // ========================================================================
    return (
      <section className="kinetic-stage" aria-label="智能体运行状态与主控轨道">
        <span className="sr-only" aria-live="polite">
          {STATE_ARIA_TEXT[stateName]}
        </span>
        <div className="kinetic-rail" data-state={stateName} role="region" aria-label={STATE_ARIA_TEXT[stateName]}>
          {/* Left: Spatial Motion Indicator */}
          {stateName === 'idle' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span
                  style={{
                    width: 12,
                    height: 12,
                    borderRadius: '50%',
                    border: '2.5px solid var(--ink-primary)',
                    display: 'inline-block',
                  }}
                />
                <span className="tabular-nums" style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                  {curScore}/100
                </span>
              </div>
              <button
                type="button"
                className="act-btn primary"
                onClick={onStart}
                aria-label="启动智能清洗流程"
              >
                <Play size={16} fill="currentColor" />
              </button>
            </>
          )}

          {stateName === 'planning' && (
            <>
              <div className="domino-track" aria-hidden="true">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <span
                    key={idx}
                    className="domino-pip pulsing"
                    style={{ animationDelay: `${idx * 95}ms` }}
                  />
                ))}
              </div>
              <button
                type="button"
                className="act-btn"
                onClick={onCancel}
                aria-label="停止并取消规划"
              >
                <Square size={14} fill="currentColor" />
              </button>
            </>
          )}

          {stateName === 'tool_use' && (
            <>
              <div className="domino-track">
                {context.plan.map((op, idx) => {
                  const cls =
                    idx < context.planIndex
                      ? 'done'
                      : idx === context.planIndex
                      ? 'active'
                      : '';
                  return <span key={op.toolName} className={`domino-pip ${cls}`} />;
                })}
              </div>
              <div className="kinematic-sweep" aria-hidden="true">
                <div className="kinematic-sweep-fill" style={{ width: `${sweepPct}%` }} />
              </div>
              <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                {currentStepNum}/{totalSteps}
              </span>
              <button
                type="button"
                className="act-btn"
                onClick={onCancel}
                aria-label="取消当前清洗执行"
              >
                <Square size={14} fill="currentColor" />
              </button>
            </>
          )}

          {stateName === 'approval_gate' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <ShieldAlert size={20} color="var(--hue-gate)" strokeWidth={2.2} />
                {renderImpactTokens(context)}
              </div>
              <div className="paddle-group">
                <button
                  type="button"
                  className="act-btn approve"
                  onClick={onApprove}
                  aria-label="批准并执行此高影响清洗操作"
                >
                  <Check size={17} strokeWidth={2.5} />
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={onSkipGate}
                  aria-label="跳过此高影响步骤并继续后续清洗"
                >
                  <SkipForward size={16} />
                </button>
                <button
                  type="button"
                  className="act-btn danger"
                  onClick={onCancel}
                  aria-label="拒绝并中止清洗流程"
                >
                  <X size={17} strokeWidth={2.5} />
                </button>
              </div>
            </>
          )}

          {stateName === 'streaming' && (
            <>
              <div className="waveform-bars" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5].map((b) => (
                  <span
                    key={b}
                    className="wave-bar"
                    style={{ animationDelay: `${b * 100}ms` }}
                  />
                ))}
              </div>
              <div className="kinematic-sweep" aria-hidden="true">
                <div
                  className="kinematic-sweep-fill"
                  style={{ width: `${context.streamProgress}%`, background: 'var(--hue-stream)' }}
                />
              </div>
              <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                {context.streamProgress}%
              </span>
              <button
                type="button"
                className="act-btn"
                onClick={onCancel}
                aria-label="停止流式输出"
              >
                <Square size={14} fill="currentColor" />
              </button>
            </>
          )}

          {stateName === 'error' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--hue-error)' }}>
                <AlertTriangle size={20} strokeWidth={2.2} />
                <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  {context.errorCode ?? 'E:FAULT'}
                </span>
              </div>
              <div className="paddle-group">
                <button
                  type="button"
                  className="act-btn primary"
                  onClick={onRetry}
                  aria-label="重试失败的步骤"
                >
                  <RotateCcw size={16} />
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={onSkipError}
                  aria-label="跳过出错步骤"
                >
                  <SkipForward size={16} />
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={onRollback}
                  aria-label="回退到上一个安全检查点"
                >
                  <Undo2 size={16} />
                </button>
              </div>
            </>
          )}

          {stateName === 'success' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--hue-success)' }}>
                <span
                  style={{
                    width: 24,
                    height: 24,
                    borderRadius: '50%',
                    background: 'var(--hue-success)',
                    color: '#fff',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <Check size={14} strokeWidth={2.8} />
                </span>
                <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  {initialScore} → {curScore}
                </span>
              </div>
              <div className="paddle-group">
                <button
                  type="button"
                  className="act-btn"
                  onClick={onReset}
                  aria-label="还原到原始未清洗数据"
                >
                  <RotateCcw size={15} />
                </button>
                <button
                  type="button"
                  className="act-btn primary"
                  onClick={onStart}
                  aria-label="重新运行清洗检查"
                >
                  <Play size={15} fill="currentColor" />
                </button>
              </div>
            </>
          )}

          {stateName === 'cancelled' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--hue-cancelled)' }}>
                <PauseOctagon size={20} />
                <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
                  {currentStepNum}/{totalSteps}
                </span>
              </div>
              <div className="paddle-group">
                <button
                  type="button"
                  className="act-btn primary"
                  onClick={onResume}
                  aria-label="从中断处继续执行"
                >
                  <Play size={15} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className="act-btn"
                  onClick={onRollback}
                  aria-label="回退到安全检查点"
                >
                  <Undo2 size={15} />
                </button>
              </div>
            </>
          )}
        </div>
      </section>
    );
  }

  // ==========================================================================
  // LANGUAGE B: Semantic Color + Fixed Position ("Chromatic Matrix")
  // Zero layout expansion. 3 permanently locked bays.
  // ==========================================================================
  const isGateLit = stateName === 'approval_gate';
  const isErrored = stateName === 'error';
  const isCancelled = stateName === 'cancelled';
  const isRunning = stateName === 'planning' || stateName === 'tool_use' || stateName === 'streaming';

  return (
    <section className="chromatic-matrix" aria-label="智能体固定工位语义色控制矩阵">
      <span className="sr-only" aria-live="polite">
        {STATE_ARIA_TEXT[stateName]}
      </span>

      {/* Bay 1: Left Locked Phase Annunciator */}
      <div className="matrix-bay phase" data-state={stateName} aria-label={STATE_ARIA_TEXT[stateName]}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div className="matrix-glyph-badge">
            {stateName === 'idle' && <Circle size={15} />}
            {stateName === 'planning' && <Sparkles size={16} />}
            {stateName === 'tool_use' && <Cpu size={16} />}
            {stateName === 'approval_gate' && <ShieldAlert size={16} />}
            {stateName === 'streaming' && <Waves size={16} />}
            {stateName === 'error' && <AlertTriangle size={16} />}
            {stateName === 'success' && <Check size={17} strokeWidth={2.6} />}
            {stateName === 'cancelled' && <PauseOctagon size={16} />}
          </div>
          <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.92rem' }}>
            {stateName === 'tool_use' && `${currentStepNum}/${totalSteps}`}
            {stateName === 'streaming' && `${context.streamProgress}%`}
            {stateName === 'success' && `${initialScore} → ${curScore}`}
            {(stateName === 'idle' || stateName === 'planning' || stateName === 'approval_gate' || stateName === 'error' || stateName === 'cancelled') && `${curScore}/100`}
          </span>
        </div>

        {(stateName === 'idle' || stateName === 'success') && (
          <button
            type="button"
            className="act-btn primary"
            onClick={onStart}
            aria-label="启动智能清洗流程"
          >
            <Play size={15} fill="currentColor" />
          </button>
        )}
        {isRunning && (
          <button
            type="button"
            className="act-btn"
            onClick={onCancel}
            aria-label="中断当前任务"
          >
            <Square size={14} fill="currentColor" />
          </button>
        )}
      </div>

      {/* Bay 2: Center Locked Approval / Interlock Bay */}
      <div
        className={`matrix-bay gate ${isGateLit ? 'lit' : ''}`}
        aria-label={isGateLit ? '高影响变更审批关卡已激活' : '审批互锁工位（待命）'}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <ShieldAlert size={18} color={isGateLit ? 'var(--hue-gate)' : 'var(--ink-muted)'} />
          {isGateLit ? renderImpactTokens(context) : <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}>—</span>}
        </div>
        <div className="paddle-group">
          <button
            type="button"
            className={`act-btn ${isGateLit ? 'approve' : ''}`}
            disabled={!isGateLit}
            onClick={onApprove}
            aria-label="批准执行高影响变更"
          >
            <Check size={16} strokeWidth={2.5} />
          </button>
          <button
            type="button"
            className="act-btn"
            disabled={!isGateLit}
            onClick={onSkipGate}
            aria-label="跳过当前审批步骤"
          >
            <SkipForward size={15} />
          </button>
          <button
            type="button"
            className={`act-btn ${isGateLit ? 'danger' : ''}`}
            disabled={!isGateLit}
            onClick={onCancel}
            aria-label="拒绝并取消"
          >
            <X size={16} strokeWidth={2.5} />
          </button>
        </div>
      </div>

      {/* Bay 3: Right Locked Fault / Recovery Bay */}
      <div
        className={`matrix-bay fault ${isErrored ? 'errored' : isCancelled ? 'cancelled' : ''}`}
        aria-label={isErrored ? '故障恢复工位已激活' : isCancelled ? '已取消恢复工位' : '异常与回退工位（正常待命）'}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {isErrored ? (
            <>
              <AlertTriangle size={18} />
              <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: '0.8rem' }}>
                {context.errorCode ?? 'E:FAULT'}
              </span>
            </>
          ) : isCancelled ? (
            <PauseOctagon size={18} />
          ) : (
            <RotateCcw size={16} color="var(--ink-muted)" />
          )}
        </div>

        <div className="paddle-group">
          {isErrored && (
            <>
              <button
                type="button"
                className="act-btn primary"
                onClick={onRetry}
                aria-label="重试当前步骤"
              >
                <RotateCcw size={15} />
              </button>
              <button
                type="button"
                className="act-btn"
                onClick={onSkipError}
                aria-label="跳过错误步骤"
              >
                <SkipForward size={15} />
              </button>
            </>
          )}
          {isCancelled && (
            <button
              type="button"
              className="act-btn primary"
              onClick={onResume}
              aria-label="恢复继续执行"
            >
              <Play size={15} fill="currentColor" />
            </button>
          )}
          <button
            type="button"
            className="act-btn"
            disabled={!isErrored && !isCancelled && context.cursor === 0}
            onClick={isErrored || isCancelled ? onRollback : onReset}
            aria-label={isErrored || isCancelled ? '回退至安全检查点' : '还原至原始数据'}
          >
            <Undo2 size={15} />
          </button>
        </div>
      </div>
    </section>
  );
}

import { Play } from 'lucide-react';
import type { ArchMode, StrategyMode, TaskType, WorkbenchDataset } from '../prep/types';

interface ControlStripProps {
  dataset: WorkbenchDataset;
  architecture: ArchMode;
  strategy: StrategyMode;
  targetCol: string;
  taskType: TaskType;
  availableHeaders: string[];
  onChangeArchitecture: (arch: ArchMode) => void;
  onChangeStrategy: (strat: StrategyMode) => void;
  onChangeTargetCol: (col: string) => void;
  onChangeTaskType: (task: TaskType) => void;
  onRun: () => void;
}

export function ControlStrip({
  dataset,
  architecture,
  strategy,
  targetCol,
  taskType,
  availableHeaders,
  onChangeArchitecture,
  onChangeStrategy,
  onChangeTargetCol,
  onChangeTaskType,
  onRun,
}: ControlStripProps) {
  return (
    <>
      <section className="control-strip" aria-label="智能体架构与策略控制栏">
        <div className="control-group">
          <span className="control-label">智能体执行架构 (实验一对照)</span>
          <div className="segmented" role="group" aria-label="架构选择">
            <button
              type="button"
              className={`seg-btn ${architecture === 'iterative' ? 'active' : ''}`}
              onClick={() => onChangeArchitecture('iterative')}
            >
              自修复闭环 (推荐)
            </button>
            <button
              type="button"
              className={`seg-btn ${architecture === 'single' ? 'active' : ''}`}
              onClick={() => onChangeArchitecture('single')}
            >
              单轮规划 (对比)
            </button>
          </div>
        </div>

        <div className="control-group">
          <span className="control-label">Tier-2 统计变换策略 (实验二对照)</span>
          <div className="segmented" role="group" aria-label="策略选择">
            <button
              type="button"
              className={`seg-btn ${strategy === 'robust_indicator' ? 'active' : ''}`}
              onClick={() => onChangeStrategy('robust_indicator')}
            >
              缺失指示 + 稳健变换 (推荐)
            </button>
            <button
              type="button"
              className={`seg-btn ${strategy === 'traditional' ? 'active' : ''}`}
              onClick={() => onChangeStrategy('traditional')}
            >
              传统 1.5×IQR + 标准缩放
            </button>
            <button
              type="button"
              className={`seg-btn ${strategy === 'naive' ? 'active' : ''}`}
              onClick={() => onChangeStrategy('naive')}
            >
              朴素基线
            </button>
          </div>
        </div>

        <div className="control-group">
          <span className="control-label">目标列 y 与任务</span>
          <div style={{ display: 'flex', gap: 6 }}>
            {availableHeaders.length > 0 ? (
              <select
                aria-label="目标列选择"
                className="select-input mono"
                value={targetCol}
                onChange={(e) => onChangeTargetCol(e.target.value)}
                style={{ maxWidth: 165 }}
              >
                {availableHeaders.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            ) : (
              <input
                aria-label="目标列名"
                className="text-input mono"
                value={targetCol}
                onChange={(e) => onChangeTargetCol(e.target.value)}
                style={{ width: 150 }}
              />
            )}
            <select
              aria-label="任务类型"
              className="select-input"
              value={taskType}
              onChange={(e) => onChangeTaskType(e.target.value as TaskType)}
            >
              <option value="classification">分类</option>
              <option value="regression">回归</option>
            </select>
          </div>
        </div>

        <button type="button" className="btn btn-primary" onClick={onRun}>
          <Play size={14} fill="currentColor" />
          运行预处理
        </button>
      </section>

      <div className="dataset-banner">
        <div>
          <span className={`badge ${dataset.group === 'holdout' ? 'badge-warn' : dataset.group === 'custom' ? 'badge-brand' : 'badge-neutral'}`} style={{ marginRight: 8 }}>
            {dataset.group === 'holdout' ? 'Holdout 未见脏表' : dataset.group === 'custom' ? '本地上传' : 'Dev 基准'}
          </span>
          <span>{dataset.summary}</span>
        </div>
        <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--ink-muted)' }}>
          target={targetCol} · split=75/25 (seed=42)
        </span>
      </div>
    </>
  );
}

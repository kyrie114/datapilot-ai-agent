import { useRef, useState } from 'react';
import { hasLlmConfigured } from '../../datum/llmClient';
import type { AgentConfig, StagedFile } from '../../datum/types';

interface ComposerCardProps {
  value: string;
  placeholder: string;
  rows: number;
  stagedFile: StagedFile | null;
  config: AgentConfig;
  isRunning: boolean;
  onChange: (v: string) => void;
  onSend: () => void;
  onStop: () => void;
  onTriggerUpload: () => void;
  onDropFile: (file: File) => void;
  onRemoveStaged: () => void;
  onSwitchSheet: (sheetName: string) => void;
  onChangeStagedTarget: (target: string) => void;
  onChangeStagedTask: (task: 'classification' | 'regression') => void;
  onOpenSettings: () => void;
}

export function ComposerCard({
  value,
  placeholder,
  rows,
  stagedFile,
  config,
  isRunning,
  onChange,
  onSend,
  onStop,
  onTriggerUpload,
  onDropFile,
  onRemoveStaged,
  onSwitchSheet,
  onChangeStagedTarget,
  onChangeStagedTask,
  onOpenSettings,
}: ComposerCardProps) {
  const [dragover, setDragover] = useState(false);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const llmReady = hasLlmConfigured(config);
  const modeLabel = llmReady
    ? config.connMode === 'proxy'
      ? 'PROXY LLM'
      : (config.model || 'DEEPSEEK').toUpperCase()
    : 'LOCAL ENGINE';

  return (
    <div
      className={`composer-card ${dragover ? 'dragover' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragover(true);
      }}
      onDragLeave={() => setDragover(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragover(false);
        const f = e.dataTransfer?.files?.[0];
        if (f) onDropFile(f);
      }}
    >
      {stagedFile && (
        <div className="staged-wrap">
          <div className="file-chip">
            <span className="file-chip-name mono">{stagedFile.name}</span>
            <span className="file-chip-meta mono">
              {stagedFile.rowCountApprox}×{stagedFile.colCountApprox}
            </span>
            {stagedFile.sheetNames && stagedFile.sheetNames.length > 1 && (
              <select
                aria-label="选择工作表"
                className="chip-select"
                value={stagedFile.activeSheet}
                onChange={(e) => onSwitchSheet(e.target.value)}
              >
                {stagedFile.sheetNames.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
            {stagedFile.columns.length > 0 && (
              <select
                aria-label="选择目标列"
                className="chip-select"
                value={stagedFile.targetCol}
                onChange={(e) => onChangeStagedTarget(e.target.value)}
              >
                <option value="">y=无目标列(整表清洗)</option>
                {stagedFile.columns.map((c) => (
                  <option key={c} value={c}>
                    y={c}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="选择任务类型"
              className="chip-select"
              value={stagedFile.taskType}
              onChange={(e) => onChangeStagedTask(e.target.value as 'classification' | 'regression')}
            >
              <option value="classification">分类</option>
              <option value="regression">回归</option>
            </select>
            <button type="button" className="file-chip-remove" onClick={onRemoveStaged} aria-label="移除文件">
              ×
            </button>
          </div>
        </div>
      )}

      <textarea
        ref={taRef}
        aria-label="输入清洗指令"
        className="composer-textarea"
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          if (taRef.current) {
            taRef.current.style.height = 'auto';
            taRef.current.style.height = `${Math.min(180, taRef.current.scrollHeight)}px`;
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (isRunning) onStop();
            else onSend();
          }
        }}
      />

      <div className="composer-bar">
        <div className="composer-left">
          <button type="button" className="btn-attach" onClick={onTriggerUpload}>
            <span className="mono">+</span>
            <span>
              载入数据<span className="attach-ext"> (.csv / .xlsx)</span>
            </span>
          </button>
        </div>

        <div className="composer-right">
          <button type="button" className="mode-indicator-btn mono" onClick={onOpenSettings} title="模型与策略设置">
            <span className={`dot ${llmReady ? 'ready' : ''}`} />
            <span>{modeLabel}</span>
          </button>
          <button
            type="button"
            className={`btn-send ${isRunning ? 'stop-mode' : ''}`}
            onClick={() => (isRunning ? onStop() : onSend())}
            aria-label={isRunning ? '停止生成' : '执行指令'}
          >
            {isRunning ? (
              <>
                <span className="mono">STOP</span>
              </>
            ) : (
              <>
                <span>执行</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="square">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

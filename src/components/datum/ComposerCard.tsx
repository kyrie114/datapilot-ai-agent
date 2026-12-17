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
      ? '代理模型'
      : config.model || 'DeepSeek'
    : '本地智能体';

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
            <span>{stagedFile.name}</span>
            <span className="file-chip-meta">
              {stagedFile.rowCountApprox}×{stagedFile.colCountApprox}
            </span>
            {stagedFile.sheetNames && stagedFile.sheetNames.length > 1 && (
              <select
                aria-label="选择工作表"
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
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </svg>
            <span>上传数据</span>
          </button>
        </div>

        <div className="composer-right">
          <button type="button" className="mode-indicator-btn" onClick={onOpenSettings} title="模型与策略设置">
            <span className={`dot ${llmReady ? 'ready' : ''}`} />
            <span>{modeLabel}</span>
          </button>
          <button
            type="button"
            className={`btn-send ${isRunning ? 'stop-mode' : ''}`}
            onClick={() => (isRunning ? onStop() : onSend())}
            aria-label={isRunning ? '停止' : '发送'}
          >
            {isRunning ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <rect x="5" y="5" width="14" height="14" rx="2" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

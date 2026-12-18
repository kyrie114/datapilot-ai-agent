import { useEffect, useState } from 'react';
import type { AgentConfig } from '../../datum/types';

interface SettingsModalProps {
  open: boolean;
  config: AgentConfig;
  onClose: () => void;
  onSave: (next: AgentConfig) => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({ open, config, onClose, onSave, onToast }: SettingsModalProps) {
  const [draft, setDraft] = useState<AgentConfig>(() => JSON.parse(JSON.stringify(config)));
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(JSON.parse(JSON.stringify(config)));
      setMounted(true);
      setClosing(false);
      return;
    }
    if (mounted) {
      setClosing(true);
      const timer = window.setTimeout(() => {
        setMounted(false);
        setClosing(false);
      }, 150);
      return () => window.clearTimeout(timer);
    }
  }, [open, mounted, config]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!mounted) return null;

  const handleExportCfg = () => {
    const clean = { ...draft, apiKey: '' };
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'datum_pipeline_policy.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast('已导出预处理策略配置 JSON');
  };

  return (
    <div
      className={`modal-backdrop ${closing ? 'closing' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`modal-card ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settingsTitle"
      >
        <div className="modal-header">
          <h2 className="modal-title" id="settingsTitle">
            预处理策略配置
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭配置">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="modal-scroll-body">
          <div className="modal-panel">
            <div className="field-group">
              <label>数据隔离模式</label>
              <div className="mode-switch-row">
                <button
                  type="button"
                  className={`mode-choice ${(draft.splitMode ?? 'ml_split') === 'ml_split' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, splitMode: 'ml_split' })}
                >
                  <div className="mode-choice-title">监督学习防泄露切分 (75/25)</div>
                  <div className="mode-choice-sub">先分层划分，所有统计拟合严格限定于训练集</div>
                </button>
                <button
                  type="button"
                  className={`mode-choice ${draft.splitMode === 'full_table' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, splitMode: 'full_table' })}
                >
                  <div className="mode-choice-title">全量表预处理模式</div>
                  <div className="mode-choice-sub">面向无监督或通用治理任务，全量输出标准化表格</div>
                </button>
              </div>
            </div>

            <div className="field-group">
              <label>统计变换策略</label>
              <div className="mode-switch-row">
                <button
                  type="button"
                  className={`mode-choice ${draft.strategy === 'robust_indicator' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, strategy: 'robust_indicator' })}
                >
                  <div className="mode-choice-title">缺失指示 + 稳健幂变换</div>
                  <div className="mode-choice-sub">保留 __is_missing 信号，偏态特征应用 Yeo-Johnson + RobustScaler</div>
                </button>
                <button
                  type="button"
                  className={`mode-choice ${draft.strategy === 'traditional' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, strategy: 'traditional' })}
                >
                  <div className="mode-choice-title">1.5×IQR 截尾 + Z-Score 标准化</div>
                  <div className="mode-choice-sub">中位数插补 + 四分位距边界截尾 + StandardScaler</div>
                </button>
              </div>
            </div>

            <div className="field-group">
              <label>特征工程护栏</label>
              <div className="tool-toggle-list">
                <div className="tool-toggle-item">
                  <div>
                    <div className="tool-toggle-name">保护目标变量 (y)</div>
                    <div className="tool-toggle-desc">禁止删除或缩放监督学习预测标签</div>
                  </div>
                  <label className="switch-label">
                    <input
                      type="checkbox"
                      checked={draft.guardrails.protectTarget}
                      onChange={(e) =>
                        setDraft({ ...draft, guardrails: { ...draft.guardrails, protectTarget: e.target.checked } })
                      }
                    />
                    <span className="switch-track" />
                  </label>
                </div>
                <div className="tool-toggle-item">
                  <div>
                    <div className="tool-toggle-name">保护 0/1 二值特征</div>
                    <div className="tool-toggle-desc">避免二值指示特征被连续尺度缩放破坏语义</div>
                  </div>
                  <label className="switch-label">
                    <input
                      type="checkbox"
                      checked={draft.guardrails.protectBinary}
                      onChange={(e) =>
                        setDraft({ ...draft, guardrails: { ...draft.guardrails, protectBinary: e.target.checked } })
                      }
                    />
                    <span className="switch-track" />
                  </label>
                </div>
                <div className="tool-toggle-item">
                  <div>
                    <div className="tool-toggle-name">自动剔除常量列 / 标识符 / 疑似泄露特征</div>
                    <div className="tool-toggle-desc">识别零方差字段、唯一标识符及目标强泄露列</div>
                  </div>
                  <label className="switch-label">
                    <input
                      type="checkbox"
                      checked={draft.guardrails.interceptLeakage}
                      onChange={(e) =>
                        setDraft({ ...draft, guardrails: { ...draft.guardrails, interceptLeakage: e.target.checked } })
                      }
                    />
                    <span className="switch-track" />
                  </label>
                </div>
              </div>
            </div>

            <div className="field-group" style={{ maxWidth: 220 }}>
              <label htmlFor="cfgSkewThreshold">偏态判定阈值 (|γ₁|)</label>
              <input
                id="cfgSkewThreshold"
                type="number"
                min={0.5}
                max={10}
                step={0.1}
                value={draft.guardrails.skewThreshold}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    guardrails: { ...draft.guardrails, skewThreshold: Number(e.target.value) || 1.5 },
                  })
                }
              />
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-quiet" onClick={handleExportCfg}>
            导出策略 JSON
          </button>
          <div className="modal-footer-right">
            <button type="button" className="btn-quiet" onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn-signal"
              onClick={() => {
                onSave(draft);
                onClose();
              }}
            >
              保存配置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

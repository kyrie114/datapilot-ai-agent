import { useEffect, useState } from 'react';
import { testApiConnection } from '../../datum/llmClient';
import type { AgentConfig } from '../../datum/types';

interface SettingsModalProps {
  open: boolean;
  config: AgentConfig;
  onClose: () => void;
  onSave: (next: AgentConfig) => void;
  onToast: (msg: string) => void;
}

export function SettingsModal({ open, config, onClose, onSave, onToast }: SettingsModalProps) {
  const [tab, setTab] = useState<'model' | 'policy'>('model');
  const [draft, setDraft] = useState<AgentConfig>(() => JSON.parse(JSON.stringify(config)));
  const [testMsg, setTestMsg] = useState('');
  const [corsHint, setCorsHint] = useState(false);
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

  const handleTest = async () => {
    setTestMsg('测试中…');
    setCorsHint(false);
    const res = await testApiConnection(draft);
    setTestMsg(res.msg);
    setCorsHint(Boolean(res.corsHint));
  };

  const handleExportCfg = () => {
    const clean = { ...draft, apiKey: '' };
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'datum_agent_config.json';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast('已导出脱敏配置 JSON');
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
          <div className="modal-title-group">
            <span className="mono modal-kicker">SYSTEM CONFIGURATION</span>
            <h2 className="modal-title" id="settingsTitle">
              参数与策略设置
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭设置">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'model'}
            className={`modal-tab ${tab === 'model' ? 'active' : ''}`}
            onClick={() => setTab('model')}
          >
            01 · 推理引擎
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'policy'}
            className={`modal-tab ${tab === 'policy' ? 'active' : ''}`}
            onClick={() => setTab('policy')}
          >
            02 · 预处理策略与护栏
          </button>
        </div>

        <div className="modal-scroll-body">
          {tab === 'model' && (
            <div key="model" className="modal-panel">
              <div className="mode-switch-row">
                <button
                  type="button"
                  className={`mode-choice ${draft.connMode === 'direct' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, connMode: 'direct' })}
                >
                  <div className="mode-choice-title">直连 API</div>
                  <div className="mode-choice-sub">使用个人 API Key（留空自动启用零 Key 本地引擎）</div>
                </button>
                <button
                  type="button"
                  className={`mode-choice ${draft.connMode === 'proxy' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, connMode: 'proxy' })}
                >
                  <div className="mode-choice-title">代理转发</div>
                  <div className="mode-choice-sub">连接自定义 OpenAI 兼容服务端代理</div>
                </button>
              </div>

              <div className="field-group">
                <label htmlFor="cfgEndpoint">接口地址</label>
                <input
                  id="cfgEndpoint"
                  type="text"
                  value={draft.endpoint}
                  onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                  placeholder="https://api.deepseek.com/chat/completions"
                />
                <div className="preset-row">
                  <button
                    type="button"
                    className="preset-btn"
                    onClick={() => setDraft({ ...draft, endpoint: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat' })}
                  >
                    DeepSeek
                  </button>
                  <button
                    type="button"
                    className="preset-btn"
                    onClick={() => setDraft({ ...draft, endpoint: 'https://api.siliconflow.cn/v1/chat/completions', model: 'deepseek-ai/DeepSeek-V3' })}
                  >
                    硅基流动
                  </button>
                  <button
                    type="button"
                    className="preset-btn"
                    onClick={() => setDraft({ ...draft, endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'deepseek/deepseek-chat' })}
                  >
                    OpenRouter
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="cfgModel">模型标识</label>
                <input
                  id="cfgModel"
                  type="text"
                  value={draft.model}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
                <div className="preset-row">
                  <button type="button" className="preset-btn" onClick={() => setDraft({ ...draft, model: 'deepseek-chat' })}>
                    deepseek-chat
                  </button>
                  <button type="button" className="preset-btn" onClick={() => setDraft({ ...draft, model: 'deepseek-reasoner' })}>
                    deepseek-reasoner
                  </button>
                </div>
              </div>

              {draft.connMode === 'direct' && (
                <div className="field-group">
                  <label htmlFor="cfgApiKey">API Key</label>
                  <input
                    id="cfgApiKey"
                    type="password"
                    value={draft.apiKey}
                    onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                    placeholder="sk-... (留空即启用免 Key 本地规则智能体)"
                  />
                </div>
              )}

              <div className="tool-toggle-item">
                <div>
                  <div className="tool-toggle-name">流式推理思考链</div>
                  <div className="tool-toggle-desc">实时展示模型诊断推导过程</div>
                </div>
                <label className="switch-label">
                  <input
                    type="checkbox"
                    checked={draft.thinking}
                    onChange={(e) => setDraft({ ...draft, thinking: e.target.checked })}
                  />
                  <span className="switch-track" />
                </label>
              </div>

              <div className="test-conn-row">
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>{testMsg}</span>
                <button type="button" className="btn-quiet" onClick={() => void handleTest()}>
                  测试连接
                </button>
              </div>

              {corsHint && (
                <div className="info-callout">
                  当前浏览器跨域受限，请更换支持 CORS 的接口或代理地址。
                </div>
              )}
            </div>
          )}

          {tab === 'policy' && (
            <div key="policy" className="modal-panel">
              <div className="field-group">
                <label>数据切分边界（防泄露 vs 整表）</label>
                <div className="mode-switch-row">
                  <button
                    type="button"
                    className={`mode-choice ${(draft.splitMode ?? 'ml_split') === 'ml_split' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, splitMode: 'ml_split' })}
                  >
                    <div className="mode-choice-title">防泄露 ML 切分 (75/25)</div>
                    <div className="mode-choice-sub">先切分，仅在 Train 拟合后应用于 Test</div>
                  </button>
                  <button
                    type="button"
                    className={`mode-choice ${draft.splitMode === 'full_table' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, splitMode: 'full_table' })}
                  >
                    <div className="mode-choice-title">整表直接清洗 (单表)</div>
                    <div className="mode-choice-sub">全表直接清洗并导出 cleaned_dataset.csv</div>
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label>计划执行方式</label>
                <div className="mode-switch-row">
                  <button
                    type="button"
                    className={`mode-choice ${draft.execMode === 'plan_first' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, execMode: 'plan_first' })}
                  >
                    <div className="mode-choice-title">Plan-First 确认</div>
                    <div className="mode-choice-sub">先生成方案矩阵并等待用户勾选确认</div>
                  </button>
                  <button
                    type="button"
                    className={`mode-choice ${draft.execMode === 'auto' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, execMode: 'auto' })}
                  >
                    <div className="mode-choice-title">全自动执行</div>
                    <div className="mode-choice-sub">自动诊断、修复、拟合变换并输出快照</div>
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label>Tier-2 统计学策略</label>
                <div className="mode-switch-row">
                  <button
                    type="button"
                    className={`mode-choice ${draft.strategy === 'robust_indicator' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, strategy: 'robust_indicator' })}
                  >
                    <div className="mode-choice-title">缺失指示 + 稳健变换</div>
                    <div className="mode-choice-sub">__is_missing + Yeo-Johnson + RobustScaler</div>
                  </button>
                  <button
                    type="button"
                    className={`mode-choice ${draft.strategy === 'traditional' ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, strategy: 'traditional' })}
                  >
                    <div className="mode-choice-title">1.5×IQR 封顶 + 标准化</div>
                    <div className="mode-choice-sub">传统中位数填补 + IQR Capping + StandardScaler</div>
                  </button>
                </div>
              </div>

              <div className="field-group">
                <label htmlFor="cfgSystemPrompt">系统提示词</label>
                <textarea
                  id="cfgSystemPrompt"
                  className="config-textarea"
                  value={draft.systemPrompt}
                  onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                />
              </div>

              <div className="tool-toggle-list">
                <div className="tool-toggle-item">
                  <div>
                    <div className="tool-toggle-name">保护目标列 (y)</div>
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
                    <div className="tool-toggle-name">自动拦截事后泄露 / 连续 ID / 常量列</div>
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

              <div className="guardrail-num-row">
                <div className="field-group">
                  <label htmlFor="cfgSkewThreshold">偏态阈值</label>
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
                <div className="field-group">
                  <label htmlFor="cfgMaxSteps">最大步数</label>
                  <input
                    id="cfgMaxSteps"
                    type="number"
                    min={2}
                    max={10}
                    step={1}
                    value={draft.guardrails.maxSteps}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        guardrails: { ...draft.guardrails, maxSteps: Number(e.target.value) || 6 },
                      })
                    }
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn-quiet" onClick={handleExportCfg}>
            导出配置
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
                onToast('设置已保存');
              }}
            >
              保存设置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

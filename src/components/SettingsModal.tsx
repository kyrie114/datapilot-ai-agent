import { useState } from 'react';
import { X } from 'lucide-react';
import type { LlmSettings } from '../engine/types';

interface SettingsModalProps {
  settings: LlmSettings;
  onSave: (next: LlmSettings) => void;
  onClose: () => void;
}

const PRESETS: Array<{ label: string; baseUrl: string; model: string }> = [
  { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  {
    label: '通义千问 (DashScope)',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
  { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
];

export function SettingsModal({ settings, onSave, onClose }: SettingsModalProps) {
  const [draft, setDraft] = useState<LlmSettings>(settings);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="大模型增强配置">
      <div className="modal-panel">
        <div className="panel-title-row" style={{ marginBottom: 0 }}>
          <h3>大模型 API 增强配置（可选）</h3>
          <button type="button" className="btn-secondary" onClick={onClose} aria-label="关闭弹窗">
            <X size={15} />
          </button>
        </div>
        <p style={{ margin: 0, fontSize: 'var(--text-sm)', color: 'var(--text-secondary)' }}>
          默认内置免 Key 规则与全流程计算引擎即可完成全部统计与建模。如需接入外部大模型做多轮自然语言推理与报告润色，密钥仅存储在您的本地浏览器（localStorage），不会上传任何托管服务器。
        </p>

        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />
          启用外部 OpenAI 兼容 API（Function Calling + 结论润色）
        </label>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="prompt-btn"
              onClick={() =>
                setDraft({
                  ...draft,
                  providerName: p.label,
                  baseUrl: p.baseUrl,
                  model: p.model,
                })
              }
            >
              {p.label}
            </button>
          ))}
        </div>

        <label className="field-group">
          <span>API Base URL</span>
          <input
            className="field-input"
            value={draft.baseUrl}
            onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
          />
        </label>

        <label className="field-group">
          <span>模型名称</span>
          <input
            className="field-input"
            value={draft.model}
            onChange={(e) => setDraft({ ...draft, model: e.target.value })}
            placeholder="deepseek-chat"
          />
        </label>

        <label className="field-group">
          <span>API Key（仅存本地）</span>
          <input
            className="field-input"
            type="password"
            value={draft.apiKey}
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
            placeholder="sk-..."
          />
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button type="button" className="btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn-primary"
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
  );
}

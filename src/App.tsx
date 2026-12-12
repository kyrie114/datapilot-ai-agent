import { useRef, useState } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  Activity,
  Bot,
  Code2,
  Redo2,
  Send,
  Settings,
  Sparkles,
  Table2,
  Undo2,
  Upload,
} from 'lucide-react';
import { runCleanAgentTurn } from './agent/orchestrator';
import { DiagnosisView, PipelineCodeView, TableDiffView } from './components/CleanViews';
import { SettingsModal } from './components/SettingsModal';
import { DEMO_DATASETS, getDemoDatasetById } from './data/datasets';
import { createInitialSnapshot } from './engine/cleaner';
import {
  exportRowsToCsv,
  exportRowsToXlsxBuffer,
  generateCleaningReportMd,
} from './engine/codegen';
import type {
  AgentMessage,
  DataRow,
  HistorySnapshot,
  LlmSettings,
  ViewTab,
} from './engine/types';

const VIEWS: Array<{ id: ViewTab; label: string }> = [
  { id: 'diagnosis', label: '质量诊断' },
  { id: 'table', label: '数据与变更对比' },
  { id: 'pipeline', label: '流水线与代码' },
];

const QUICK_PROMPTS = [
  '诊断当前数据有哪些质量问题',
  '一键智能清洗当前数据集',
  '规范表头并提取带单位的数值',
  '统一日期格式并去掉重复行',
  '用中位数填补缺失并做 IQR 截尾',
  '撤销上一步操作',
];

const STORAGE_KEY = 'cleanpilot_llm_settings_v1';

function loadLlmSettings(): LlmSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as LlmSettings;
  } catch {
    // ignore storage errors
  }
  return {
    enabled: false,
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
  };
}

function renderFormattedText(text: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          style={{
            background: 'rgba(11, 18, 32, 0.06)',
            padding: '1px 5px',
            borderRadius: 4,
            fontSize: '0.8rem',
            fontFamily: 'var(--font-mono)',
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return part;
  });
}

export default function App() {
  const initialDs = DEMO_DATASETS[0];
  const [datasetId, setDatasetId] = useState<string>(initialDs.id);
  const [datasetName, setDatasetName] = useState<string>(initialDs.name);
  const [history, setHistory] = useState<HistorySnapshot[]>(() => [
    createInitialSnapshot(initialDs.rows, initialDs.columns),
  ]);
  const [cursor, setCursor] = useState<number>(0);

  const [view, setView] = useState<ViewTab>('diagnosis');
  const [mobilePane, setMobilePane] = useState<'main' | 'chat'>('main');
  const [llmSettings, setLlmSettings] = useState<LlmSettings>(() => loadLlmSettings());
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [chatInput, setChatInput] = useState<string>('');
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [messages, setMessages] = useState<AgentMessage[]>(() => {
    const snap = createInitialSnapshot(initialDs.rows, initialDs.columns);
    return [
      {
        id: 'welcome',
        role: 'assistant',
        timestamp: '就绪',
        mode: 'builtin',
        content: `已载入 **${initialDs.name}**（综合质量分 **${snap.audit.scores.overall}/100**，检测到 **${snap.audit.issues.length}** 类质量问题）。您可以点击右上角「一键智能清洗」，或直接输入自然语言指令让我分步处理。`,
      },
    ];
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const initialSnapshot = history[0];
  const currentSnapshot = history[cursor];

  const switchDataset = (id: string, name: string, cols: string[], rows: DataRow[]) => {
    const snap = createInitialSnapshot(rows, cols);
    setDatasetId(id);
    setDatasetName(name);
    setHistory([snap]);
    setCursor(0);
    setView('diagnosis');
    setMessages((prev) => [
      ...prev,
      {
        id: `ds-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        mode: 'builtin',
        content: `已切换数据集 **${name}**（${snap.audit.rowCount}×${snap.audit.columnCount}，初始质量分 **${snap.audit.scores.overall}/100**，待处理问题 ${snap.audit.issues.length} 项）。`,
      },
    ]);
  };

  const handleSelectDataset = (id: string) => {
    if (id === '__upload__') {
      fileInputRef.current?.click();
      return;
    }
    const ds = getDemoDatasetById(id);
    switchDataset(ds.id, ds.name, ds.columns, ds.rows);
  };

  const handleFileUpload = async (file: File) => {
    const lower = file.name.toLowerCase();
    let cols: string[] = [];
    let rows: DataRow[] = [];

    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const text = await file.text();
      const res = Papa.parse<DataRow>(text, {
        header: true,
        skipEmptyLines: true,
        dynamicTyping: false,
      });
      cols = res.meta.fields ?? [];
      rows = res.data;
    } else {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const jsonRows = XLSX.utils.sheet_to_json<DataRow>(ws, { defval: null });
      rows = jsonRows;
      cols = jsonRows.length > 0 ? Object.keys(jsonRows[0]) : [];
    }

    if (cols.length < 2 || rows.length < 2) {
      alert('有效数据不足（至少需要 2 行 × 2 列），请检查上传文件。');
      return;
    }
    switchDataset(`upload-${Date.now()}`, `${file.name} (本地上传)`, cols, rows);
  };

  const runDirectCommand = async (query: string) => {
    if (isBusy) return;
    setIsBusy(true);
    const userMsg: AgentMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: query,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };
    setMessages((prev) => [...prev, userMsg]);

    try {
      const result = await runCleanAgentTurn({
        userQuery: query,
        history,
        cursor,
        datasetName,
        llmSettings,
      });
      setHistory(result.nextHistory);
      setCursor(result.nextCursor);
      if (result.targetView) setView(result.targetView);

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: result.replyText,
          thought: result.thought,
          toolCalls: result.toolCalls,
          targetView: result.targetView,
          mode: result.mode,
          timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        },
      ]);
    } finally {
      setIsBusy(false);
    }
  };

  const handleIssueFix = async (toolName: string, args: Record<string, unknown>) => {
    const labelMap: Record<string, string> = {
      normalize_headers: '规范字段表头',
      standardize_text_and_nulls: '统一伪缺失与文本空格大小写',
      extract_numeric_units: '剥离单位与千分位提取数值',
      standardize_dates: '统一日期为 ISO 格式',
      remove_duplicates: '剔除完全重复记录',
      drop_redundant_columns: '移除零方差常数列',
      impute_missing: `用${args.strategy === 'mean' ? '均值' : '中位数'}填补缺失值`,
      handle_outliers: '对连续特征异常值做 IQR 截尾',
    };
    await runDirectCommand(labelMap[toolName] ?? '一键智能清洗当前数据集');
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div>
      <header className="topbar">
        <div className="brand-group">
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
            <rect width="26" height="26" rx="7" fill="#0B1220" />
            <path d="M7 9.5H19M7 13.5H14.5M7 17.5H12" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
            <circle cx="18" cy="17" r="2.6" fill="#2563EB" />
          </svg>
          <h1 className="brand-title">CleanPilot AI</h1>
        </div>

        <nav className="segmented-nav" aria-label="主视图切换">
          {VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              className={`nav-tab ${view === v.id ? 'active' : ''}`}
              onClick={() => setView(v.id)}
            >
              {v.id === 'diagnosis' && <Activity size={14} />}
              {v.id === 'table' && <Table2 size={14} />}
              {v.id === 'pipeline' && <Code2 size={14} />}
              {v.label}
            </button>
          ))}
        </nav>

        <div className="topbar-actions">
          <select
            aria-label="选择数据集"
            className="select-modern"
            value={datasetId.startsWith('upload-') ? '__custom__' : datasetId}
            onChange={(e) => handleSelectDataset(e.target.value)}
          >
            {DEMO_DATASETS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            {datasetId.startsWith('upload-') && <option value="__custom__">{datasetName}</option>}
            <option value="__upload__">+ 上传本地 CSV / Excel...</option>
          </select>

          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.xlsx,.xls,.txt"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFileUpload(f);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            className="btn-ghost"
            onClick={() => fileInputRef.current?.click()}
            title="上传 CSV 或 Excel"
          >
            <Upload size={14} /> 上传
          </button>

          <button
            type="button"
            className="btn-icon"
            disabled={cursor <= 0}
            onClick={() => setCursor((c) => Math.max(0, c - 1))}
            title="撤销上一步"
            aria-label="撤销"
          >
            <Undo2 size={15} />
          </button>

          <button
            type="button"
            className="btn-icon"
            disabled={cursor >= history.length - 1}
            onClick={() => setCursor((c) => Math.min(history.length - 1, c + 1))}
            title="重做"
            aria-label="重做"
          >
            <Redo2 size={15} />
          </button>

          <button
            type="button"
            className="btn-ghost"
            onClick={() => setShowSettings(true)}
            title="大模型 API 配置"
          >
            <Settings size={14} /> {llmSettings.enabled ? 'LLM 已启' : '免 Key'}
          </button>

          <button
            type="button"
            className="btn-primary"
            disabled={isBusy}
            onClick={() => void runDirectCommand('一键智能清洗当前数据集')}
          >
            <Sparkles size={14} /> 一键智能清洗
          </button>
        </div>
      </header>

      <div className="mobile-switcher">
        <button
          type="button"
          className={`nav-tab ${mobilePane === 'main' ? 'active' : ''}`}
          onClick={() => setMobilePane('main')}
        >
          清洗工作台
        </button>
        <button
          type="button"
          className={`nav-tab ${mobilePane === 'chat' ? 'active' : ''}`}
          onClick={() => setMobilePane('chat')}
        >
          智能体对话 ({messages.length})
        </button>
      </div>

      <main className="workspace-grid">
        <aside className={`copilot-pane ${mobilePane !== 'chat' ? 'hidden-mobile' : ''}`}>
          <div className="copilot-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={18} color="var(--text-ink)" />
              <h2>数据清洗智能体</h2>
            </div>
            <span className="copilot-mode">
              {llmSettings.enabled && llmSettings.apiKey ? llmSettings.model : '免 Key 规则引擎'}
            </span>
          </div>

          <div className="prompt-strip">
            {QUICK_PROMPTS.map((qp) => (
              <button
                key={qp}
                type="button"
                className="prompt-pill"
                disabled={isBusy}
                onClick={() => void runDirectCommand(qp)}
              >
                {qp}
              </button>
            ))}
          </div>

          <div className="chat-stream">
            {messages.map((m) => (
              <div key={m.id} className={`bubble ${m.role}`}>
                <div style={{ whiteSpace: 'pre-wrap' }}>
                  {m.role === 'assistant' ? renderFormattedText(m.content) : m.content}
                </div>
                {m.thought && (
                  <div className="trace-section">
                    <div>
                      <strong>推理规划：</strong>
                      {m.thought}
                    </div>
                    {m.toolCalls?.map((tc) => (
                      <div key={tc.id} className="trace-row">
                        <div className="trace-tool">
                          {tc.toolName} ({tc.durationMs} ms)
                        </div>
                        <div>{tc.observation}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          <form
            className="chat-composer"
            onSubmit={(e) => {
              e.preventDefault();
              const txt = chatInput.trim();
              if (!txt) return;
              setChatInput('');
              void runDirectCommand(txt);
            }}
          >
            <input
              className="chat-input"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="输入清洗指令，如：把带单位的数值转成数字..."
              disabled={isBusy}
            />
            <button type="submit" className="btn-primary" disabled={isBusy} aria-label="发送指令">
              <Send size={14} />
            </button>
          </form>
        </aside>

        <section className={`main-canvas ${mobilePane !== 'main' ? 'hidden-mobile' : ''}`}>
          {view === 'diagnosis' && (
            <DiagnosisView
              datasetName={datasetName}
              initialSnapshot={initialSnapshot}
              currentSnapshot={currentSnapshot}
              onRunIssueFix={(tool, args) => void handleIssueFix(tool, args)}
              onRunSmartClean={() => void runDirectCommand('一键智能清洗当前数据集')}
            />
          )}

          {view === 'table' && <TableDiffView snapshot={currentSnapshot} />}

          {view === 'pipeline' && (
            <PipelineCodeView
              datasetName={datasetName}
              snapshot={currentSnapshot}
              canUndo={cursor > 0}
              onUndo={() => setCursor((c) => Math.max(0, c - 1))}
              onReset={() => setCursor(0)}
              onExportCsv={() =>
                downloadBlob(
                  new Blob([exportRowsToCsv(currentSnapshot.columns, currentSnapshot.rows)], {
                    type: 'text/csv;charset=utf-8',
                  }),
                  `${datasetId}_cleaned.csv`
                )
              }
              onExportXlsx={() =>
                downloadBlob(
                  new Blob([exportRowsToXlsxBuffer(currentSnapshot.columns, currentSnapshot.rows)], {
                    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                  }),
                  `${datasetId}_cleaned.xlsx`
                )
              }
              onExportMd={() =>
                downloadBlob(
                  new Blob(
                    [
                      generateCleaningReportMd(
                        datasetName,
                        initialSnapshot.audit,
                        currentSnapshot.audit,
                        currentSnapshot.steps
                      ),
                    ],
                    { type: 'text/markdown;charset=utf-8' }
                  ),
                  `${datasetId}_cleaning_audit.md`
                )
              }
            />
          )}
        </section>
      </main>

      {showSettings && (
        <SettingsModal
          settings={llmSettings}
          onSave={(next) => {
            setLlmSettings(next);
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
            } catch {
              // ignore
            }
          }}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}

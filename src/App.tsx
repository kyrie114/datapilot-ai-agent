import { useMemo, useRef, useState } from 'react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  Bot,
  FileText,
  Send,
  Settings,
  Sparkles,
  Upload,
} from 'lucide-react';
import { executeToolAction, runAgentTurn, type WorkspaceSnapshot } from './agent/orchestrator';
import { SettingsModal } from './components/SettingsModal';
import {
  EdaStageView,
  ExplainStageView,
  ModelingStageView,
  PreprocessStageView,
} from './components/StageViews';
import { DEMO_DATASETS, getDemoDatasetById } from './data/datasets';
import { auditDataset } from './engine/preprocess';
import { buildMarkdownReport } from './engine/report';
import type {
  AgentMessage,
  DataRow,
  EdaReport,
  ExplainReport,
  LlmSettings,
  ModelConfig,
  PreprocessConfig,
  PreprocessResult,
  StageId,
  TaskType,
  TrainedBundle,
} from './engine/types';

const STAGES: Array<{ id: StageId; label: string }> = [
  { id: 'preprocess', label: '1. 预处理' },
  { id: 'eda', label: '2. EDA探索' },
  { id: 'modeling', label: '3. 自动建模' },
  { id: 'explain', label: '4. 评估与解释' },
];

const QUICK_PROMPTS = [
  '一键完成 AKI 全流程分析',
  '执行数据清洗与异常值截尾',
  '分析特征共线性并展示 EDA',
  '精简 Top-8 特征重训并解释高风险样本',
  '切换到房价数据集并建模预测',
];

const STORAGE_KEY = 'datapilot_llm_settings_v1';

function loadLlmSettings(): LlmSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as LlmSettings;
  } catch {
    // ignore storage error
  }
  return {
    enabled: false,
    providerName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
  };
}

function renderFormattedInline(text: string) {
  const tokens = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((tok, idx) => {
    if (tok.startsWith('**') && tok.endsWith('**')) {
      return <strong key={idx}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith('`') && tok.endsWith('`')) {
      return (
        <code
          key={idx}
          style={{
            background: 'rgba(15, 41, 66, 0.07)',
            padding: '1px 5px',
            borderRadius: 4,
            fontSize: '0.82rem',
          }}
        >
          {tok.slice(1, -1)}
        </code>
      );
    }
    return tok;
  });
}

function defaultPreprocessConfig(targetCol: string): PreprocessConfig {
  return {
    dropDuplicates: true,
    dropIdAndConstant: true,
    imputeMethod: 'median',
    winsorizeIqr: false,
    encodeCategoricals: true,
    scalePreview: true,
    targetCol,
  };
}

function buildInitialModelConfig(
  rows: DataRow[],
  columns: string[],
  targetCol: string,
  taskType: TaskType
): ModelConfig {
  const audit = auditDataset(rows, columns);
  const features = audit.profiles
    .filter(
      (p) =>
        p.name !== targetCol &&
        (p.inferredType === 'continuous' || p.inferredType === 'binary')
    )
    .map((p) => p.name);
  return {
    targetCol,
    taskType,
    testRatio: 0.3,
    cvFolds: 5,
    seed: 42,
    selectedFeatures: features,
  };
}

export default function App() {
  const initialDs = DEMO_DATASETS[0];
  const [datasetId, setDatasetId] = useState<string>(initialDs.id);
  const [datasetName, setDatasetName] = useState<string>(initialDs.name);
  const [columns, setColumns] = useState<string[]>(initialDs.columns);
  const [rows, setRows] = useState<DataRow[]>(initialDs.rows);
  const [targetCol, setTargetCol] = useState<string>(initialDs.defaultTarget);
  const [taskType, setTaskType] = useState<TaskType>(initialDs.taskType);

  const [stage, setStage] = useState<StageId>('preprocess');
  const [mobilePane, setMobilePane] = useState<'stage' | 'chat'>('stage');
  const [preprocessConfig, setPreprocessConfig] = useState<PreprocessConfig>(() =>
    defaultPreprocessConfig(initialDs.defaultTarget)
  );
  const [preprocessResult, setPreprocessResult] = useState<PreprocessResult | undefined>(undefined);
  const [edaReport, setEdaReport] = useState<EdaReport | undefined>(undefined);
  const [selectedEdaFeature, setSelectedEdaFeature] = useState<string>('');
  const [modelConfig, setModelConfig] = useState<ModelConfig>(() =>
    buildInitialModelConfig(initialDs.rows, initialDs.columns, initialDs.defaultTarget, initialDs.taskType)
  );
  const [trainedBundle, setTrainedBundle] = useState<TrainedBundle | undefined>(undefined);
  const [explainReport, setExplainReport] = useState<ExplainReport | undefined>(undefined);
  const [selectedSampleIndex, setSelectedSampleIndex] = useState<number>(0);

  const [llmSettings, setLlmSettings] = useState<LlmSettings>(() => loadLlmSettings());
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [chatInput, setChatInput] = useState<string>('');
  const [isBusy, setIsBusy] = useState<boolean>(false);
  const [messages, setMessages] = useState<AgentMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      timestamp: '就绪',
      mode: 'builtin',
      content:
        '您好，我是 **DataPilot AI** 全流程数据分析智能体。当前已加载「儿童急性肾损伤队列 (AKI Clinical, 256×47)」，您可以点击上方快捷指令一键执行端到端分析，或上传自己的 CSV / Excel 数据集。',
    },
  ]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const rawAudit = useMemo(() => auditDataset(rows, columns), [rows, columns]);

  const availableNumericFeatures = useMemo(() => {
    const workingAudit = preprocessResult ? preprocessResult.afterAudit : rawAudit;
    return workingAudit.profiles
      .filter(
        (p) =>
          p.name !== targetCol &&
          (p.inferredType === 'continuous' || p.inferredType === 'binary')
      )
      .map((p) => p.name);
  }, [preprocessResult, rawAudit, targetCol]);

  const currentSnapshot = (): WorkspaceSnapshot => ({
    datasetId,
    datasetName,
    columns,
    rows,
    targetCol,
    taskType,
    preprocessConfig,
    preprocessResult,
    edaReport,
    modelConfig,
    trainedBundle,
    explainReport,
  });

  const applyDatasetPayload = (payload: {
    id: string;
    name: string;
    columns: string[];
    rows: DataRow[];
    defaultTarget: string;
    taskType: TaskType;
  }): WorkspaceSnapshot => {
    const nextPre = defaultPreprocessConfig(payload.defaultTarget);
    const nextMod = buildInitialModelConfig(
      payload.rows,
      payload.columns,
      payload.defaultTarget,
      payload.taskType
    );
    setDatasetId(payload.id);
    setDatasetName(payload.name);
    setColumns(payload.columns);
    setRows(payload.rows);
    setTargetCol(payload.defaultTarget);
    setTaskType(payload.taskType);
    setPreprocessConfig(nextPre);
    setPreprocessResult(undefined);
    setEdaReport(undefined);
    setTrainedBundle(undefined);
    setExplainReport(undefined);
    setModelConfig(nextMod);
    setStage('preprocess');

    return {
      datasetId: payload.id,
      datasetName: payload.name,
      columns: payload.columns,
      rows: payload.rows,
      targetCol: payload.defaultTarget,
      taskType: payload.taskType,
      preprocessConfig: nextPre,
      modelConfig: nextMod,
    };
  };

  const handleSelectBuiltinDataset = (id: string) => {
    if (id === '__upload__') {
      fileInputRef.current?.click();
      return;
    }
    const ds = getDemoDatasetById(id);
    applyDatasetPayload(ds);
    setMessages((prev) => [
      ...prev,
      {
        id: `sys-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        mode: 'builtin',
        content: `已切换至内置数据集 **${ds.name}**（${ds.rows.length} 行 × ${ds.columns.length} 列，目标列 \`${ds.defaultTarget}\`）。`,
      },
    ]);
  };

  const handleFileUpload = async (file: File) => {
    const lower = file.name.toLowerCase();
    let parsedCols: string[] = [];
    let parsedRows: DataRow[] = [];

    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      const text = await file.text();
      const res = Papa.parse<DataRow>(text, { header: true, skipEmptyLines: true, dynamicTyping: true });
      parsedCols = res.meta.fields ?? [];
      parsedRows = res.data;
    } else {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheet = wb.Sheets[wb.SheetNames[0]];
      const jsonRows = XLSX.utils.sheet_to_json<DataRow>(sheet, { defval: null });
      parsedRows = jsonRows;
      parsedCols = jsonRows.length > 0 ? Object.keys(jsonRows[0]) : [];
    }

    if (parsedCols.length < 2 || parsedRows.length < 10) {
      alert('文件有效数据过少（需至少 10 行 × 2 列），请检查文件格式。');
      return;
    }

    const guessedTarget = parsedCols.includes('y')
      ? 'y'
      : parsedCols.includes('target')
      ? 'target'
      : parsedCols[parsedCols.length - 1];
    const uniqTarget = new Set(parsedRows.map((r) => r[guessedTarget]).filter((v) => v !== null && v !== ''));
    const guessedTask: TaskType = uniqTarget.size <= 2 ? 'classification' : 'regression';

    applyDatasetPayload({
      id: `upload-${Date.now()}`,
      name: `${file.name} (自定义上传)`,
      columns: parsedCols,
      rows: parsedRows,
      defaultTarget: guessedTarget,
      taskType: guessedTask,
    });
    setMessages((prev) => [
      ...prev,
      {
        id: `up-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
        mode: 'builtin',
        content: `已成功解析自定义文件 **${file.name}**（${parsedRows.length} 行 × ${parsedCols.length} 列，自动推断目标列 \`${guessedTarget}\`，任务类型：${guessedTask === 'classification' ? '二分类' : '回归'}）。`,
      },
    ]);
  };

  const applyPatch = (patch: Partial<WorkspaceSnapshot> & { selectedSampleIndex?: number; selectedEdaFeature?: string }) => {
    if (patch.preprocessConfig) setPreprocessConfig(patch.preprocessConfig);
    if (patch.preprocessResult) setPreprocessResult(patch.preprocessResult);
    if (patch.edaReport) setEdaReport(patch.edaReport);
    if (patch.modelConfig) setModelConfig(patch.modelConfig);
    if (patch.trainedBundle) setTrainedBundle(patch.trainedBundle);
    if (patch.explainReport) setExplainReport(patch.explainReport);
    if (patch.selectedSampleIndex !== undefined) setSelectedSampleIndex(patch.selectedSampleIndex);
    if (patch.selectedEdaFeature) setSelectedEdaFeature(patch.selectedEdaFeature);
  };

  const runDirectTool = (toolName: string, args: Record<string, unknown> = {}) => {
    const res = executeToolAction(toolName, args, currentSnapshot());
    applyPatch(res.patch);
    if (res.stage) setStage(res.stage);
  };

  const handleSendChat = async (textOverride?: string) => {
    const text = (textOverride ?? chatInput).trim();
    if (!text || isBusy) return;
    setChatInput('');
    setIsBusy(true);

    const userMsg: AgentMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    };
    setMessages((prev) => [...prev, userMsg]);

    try {
      const turn = await runAgentTurn({
        userQuery: text,
        snapshot: currentSnapshot(),
        llmSettings,
        onDatasetSwitch: (targetId) => applyDatasetPayload(getDemoDatasetById(targetId)),
      });
      applyPatch(turn.updatedState);
      if (turn.nextStage) setStage(turn.nextStage);
      if (turn.updatedState.exportedMarkdown) {
        downloadTextFile(`${datasetId}_analysis_report.md`, turn.updatedState.exportedMarkdown);
      }

      const botMsg: AgentMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: turn.replyText,
        thought: turn.thought,
        toolCalls: turn.toolCalls,
        targetStage: turn.nextStage,
        mode: turn.mode,
        timestamp: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      };
      setMessages((prev) => [...prev, botMsg]);
    } finally {
      setIsBusy(false);
    }
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportReport = () => {
    const md = buildMarkdownReport({
      datasetName,
      preprocess: preprocessResult,
      eda: edaReport,
      bundle: trainedBundle,
      explain: explainReport,
    });
    downloadTextFile(`${datasetId}_datapilot_report.md`, md);
  };

  return (
    <div>
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark">DP</div>
          <h1 className="brand-title">DataPilot AI</h1>
        </div>

        <nav className="segmented-stepper" aria-label="分析阶段导航">
          {STAGES.map((st) => {
            const isDone =
              (st.id === 'preprocess' && Boolean(preprocessResult)) ||
              (st.id === 'eda' && Boolean(edaReport)) ||
              (st.id === 'modeling' && Boolean(trainedBundle)) ||
              (st.id === 'explain' && Boolean(explainReport));
            return (
              <button
                key={st.id}
                type="button"
                className={`step-btn ${stage === st.id ? 'active' : ''}`}
                onClick={() => setStage(st.id)}
              >
                <span className={`step-dot ${isDone ? 'done' : ''}`} />
                {st.label}
              </button>
            );
          })}
        </nav>

        <div className="topbar-controls">
          <select
            aria-label="选择数据集"
            className="select-control"
            value={datasetId.startsWith('upload-') ? '__custom__' : datasetId}
            onChange={(e) => handleSelectBuiltinDataset(e.target.value)}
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
              const file = e.target.files?.[0];
              if (file) void handleFileUpload(file);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            className="btn-secondary"
            onClick={() => fileInputRef.current?.click()}
            title="上传 CSV 或 Excel 数据集"
          >
            <Upload size={14} /> 上传数据
          </button>

          <button
            type="button"
            className="btn-secondary"
            onClick={() => setShowSettings(true)}
            title="配置外部大模型 API"
          >
            <Settings size={14} /> {llmSettings.enabled ? 'LLM已启用' : '免Key引擎'}
          </button>

          <button type="button" className="btn-primary" onClick={handleExportReport}>
            <FileText size={14} /> 导出报告
          </button>
        </div>
      </header>

      <div className="mobile-pane-switch">
        <button
          type="button"
          className={`step-btn ${mobilePane === 'stage' ? 'active' : ''}`}
          onClick={() => setMobilePane('stage')}
        >
          分析工作台
        </button>
        <button
          type="button"
          className={`step-btn ${mobilePane === 'chat' ? 'active' : ''}`}
          onClick={() => setMobilePane('chat')}
        >
          智能体对话 ({messages.length})
        </button>
      </div>

      <main className="workspace-shell">
        <aside className={`agent-pane ${mobilePane !== 'chat' ? 'pane-hidden-mobile' : ''}`}>
          <div className="agent-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Bot size={18} color="var(--brand-navy)" />
              <h2>数据分析智能体</h2>
            </div>
            <span className="mode-label">
              {llmSettings.enabled && llmSettings.apiKey ? llmSettings.model : '本地免Key推理'}
            </span>
          </div>

          <div className="quick-prompts">
            {QUICK_PROMPTS.map((qp) => (
              <button
                key={qp}
                type="button"
                className="prompt-btn"
                disabled={isBusy}
                onClick={() => void handleSendChat(qp)}
              >
                <Sparkles size={11} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                {qp}
              </button>
            ))}
          </div>

          <div className="chat-scroll">
            {messages.map((m) => (
              <div key={m.id} className={`msg-card ${m.role}`}>
                <div style={{ whiteSpace: 'pre-wrap' }}>
                  {m.role === 'assistant' ? renderFormattedInline(m.content) : m.content}
                </div>
                {m.thought && (
                  <div className="trace-box">
                    <div>
                      <strong>推理规划：</strong>
                      {m.thought}
                    </div>
                    {m.toolCalls?.map((tc) => (
                      <div key={tc.id} className="trace-item">
                        <div className="trace-tool-name">
                          Tool: {tc.toolName} ({tc.durationMs} ms)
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
            className="chat-input-bar"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendChat();
            }}
          >
            <input
              className="chat-input"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="输入分析指令，如：一键完成全流程分析..."
              disabled={isBusy}
            />
            <button type="submit" className="btn-primary" disabled={isBusy} aria-label="发送指令">
              <Send size={14} />
            </button>
          </form>
        </aside>

        <section className={`main-stage ${mobilePane !== 'stage' ? 'pane-hidden-mobile' : ''}`}>
          {stage === 'preprocess' && (
            <PreprocessStageView
              datasetName={datasetName}
              rawAudit={rawAudit}
              config={preprocessConfig}
              result={preprocessResult}
              onConfigChange={setPreprocessConfig}
              onRunPreprocess={() => runDirectTool('audit_and_preprocess', {})}
              onDownloadCsv={() => {
                if (preprocessResult) {
                  downloadTextFile(`${datasetId}_cleaned.csv`, preprocessResult.csvExport);
                }
              }}
            />
          )}

          {stage === 'eda' && (
            <EdaStageView
              eda={edaReport}
              selectedFeature={selectedEdaFeature}
              onSelectFeature={setSelectedEdaFeature}
              onRunEda={() => runDirectTool('run_eda', {})}
            />
          )}

          {stage === 'modeling' && (
            <ModelingStageView
              availableFeatures={availableNumericFeatures}
              modelConfig={modelConfig}
              bundle={trainedBundle}
              onConfigChange={setModelConfig}
              onRunModeling={(topK) =>
                runDirectTool('train_and_compare_models', topK ? { useTopK: topK } : {})
              }
            />
          )}

          {stage === 'explain' && (
            <ExplainStageView
              bundle={trainedBundle}
              explain={explainReport}
              selectedSampleIndex={selectedSampleIndex}
              onSelectSample={setSelectedSampleIndex}
              onRunExplain={() => runDirectTool('evaluate_and_explain', { caseFocus: 'high_risk' })}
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

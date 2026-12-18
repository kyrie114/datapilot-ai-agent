import { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { ArtifactPane } from './components/datum/ArtifactPane';
import { ChatThread } from './components/datum/ChatThread';
import { ComposerCard } from './components/datum/ComposerCard';
import { SettingsModal } from './components/datum/SettingsModal';
import { Sidebar } from './components/datum/Sidebar';
import workbenchDatasetsRaw from './data/workbench_datasets.json';
import {
  DEFAULT_SYSTEM_PROMPT,
  hasLlmConfigured,
  runLlmAgentLoop,
  runLocalDiagnosticTurn,
} from './datum/llmClient';
import { DatumSnapshotEngine } from './datum/snapshotEngine';
import type {
  AgentConfig,
  ArtifactTab,
  ChatTurn,
  MetaBundle,
  PlanStep,
  StagedFile,
} from './datum/types';
import { parseRawCsv, parseUploadedFileToRawCsv } from './prep/ingestion';

interface WorkbenchDatasetSpec {
  id: string;
  name: string;
  group: string;
  taskType: 'classification' | 'regression';
  targetCol: string;
  defaultDelimiter: string;
  defaultHeaderRow: number;
  summary: string;
  rawCsv: string;
}

const WORKBENCH_DATASETS = workbenchDatasetsRaw as WorkbenchDatasetSpec[];
const CFG_STORAGE_KEY = 'datum_agent_cfg_v3';

function defaultConfig(): AgentConfig {
  return {
    connMode: 'direct',
    endpoint: 'https://api.deepseek.com/v1/chat/completions',
    model: 'deepseek-chat',
    apiKey: '',
    thinking: false,
    execMode: 'plan_first',
    splitMode: 'ml_split',
    strategy: 'robust_indicator',
    systemPrompt: DEFAULT_SYSTEM_PROMPT,
    guardrails: {
      protectTarget: true,
      protectBinary: true,
      noTestRowDelete: true,
      interceptLeakage: true,
      skewThreshold: 1.5,
      maxSteps: 6,
    },
  };
}

function loadStoredConfig(): AgentConfig {
  const base = defaultConfig();
  try {
    const raw = localStorage.getItem(CFG_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<AgentConfig>;
    return {
      ...base,
      ...parsed,
      guardrails: {
        ...base.guardrails,
        ...(parsed.guardrails || {}),
      },
    };
  } catch {
    return base;
  }
}

function guessTargetAndTask(
  headers: string[],
  rawCsv: string,
  userPrompt?: string,
): {
  targetCol: string;
  taskType: 'classification' | 'regression';
} {
  let parsed = parseRawCsv(rawCsv, ',', 0);
  if (parsed.headers.length <= 1 && rawCsv.includes(';')) {
    parsed = parseRawCsv(rawCsv, ';', 0);
  }
  const effectiveHeaders = parsed.headers.length > headers.length ? parsed.headers : headers;
  const preferredNames = [
    'target',
    'label',
    'y',
    'outcome',
    'critical_outcome',
    'churn',
    'churned',
    'depression',
    'sleep_disorder',
    'disorder',
    'diagnosis',
    'aki',
    'survived',
    'fraud',
    'default',
    'equipment_fail',
    'price',
    'salary',
    'class',
    'risk',
  ];
  const lowerHeaders = effectiveHeaders.map((h) => h.trim().toLowerCase());
  let targetCol = '';

  const promptText = (userPrompt || '').trim();
  if (promptText && /(目标|预测|标签|target|label|y\s*=)/i.test(promptText)) {
    const promptLower = promptText.toLowerCase();
    for (let i = 0; i < effectiveHeaders.length; i++) {
      const col = effectiveHeaders[i];
      if (col && promptLower.includes(col.toLowerCase())) {
        targetCol = col;
        break;
      }
    }
  }

  if (!targetCol) {
    for (const cand of preferredNames) {
      const idx = lowerHeaders.findIndex((h) => h === cand || h.endsWith(`_${cand}`));
      if (idx !== -1) {
        targetCol = effectiveHeaders[idx];
        break;
      }
    }
  }

  if (!targetCol) {
    return { targetCol: '', taskType: 'classification' };
  }

  const tIdx = parsed.headers.indexOf(targetCol);
  if (tIdx === -1) return { targetCol, taskType: 'classification' };
  const uniq = new Set<string>();
  let hasNonNumeric = false;
  for (let i = 0; i < Math.min(parsed.rows.length, 200); i++) {
    const val = (parsed.rows[i][tIdx] ?? '').trim();
    if (!val) continue;
    uniq.add(val);
    if (Number.isNaN(Number(val.replace(/,/g, '')))) {
      hasNonNumeric = true;
    }
  }
  const taskType: 'classification' | 'regression' =
    hasNonNumeric || (uniq.size > 0 && uniq.size <= 10) ? 'classification' : 'regression';
  return { targetCol, taskType };
}

function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function App() {
  const engineRef = useRef<DatumSnapshotEngine>(new DatumSnapshotEngine());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [config, setConfig] = useState<AgentConfig>(() => loadStoredConfig());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 900 : false,
  );
  const [stagedFile, setStagedFile] = useState<StagedFile | null>(null);
  const [welcomeInput, setWelcomeInput] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [meta, setMeta] = useState<MetaBundle | null>(null);
  const [artifactOpen, setArtifactOpen] = useState(false);
  const [artifactTab, setArtifactTab] = useState<ArtifactTab>('viz');
  const [vizCol, setVizCol] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [toastShow, setToastShow] = useState(false);

  const inChat = turns.length > 0;

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setToastShow(true);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastShow(false), 2400);
  };

  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth <= 900) setSidebarCollapsed(true);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const syncMetaFromEngine = () => {
    const nextMeta = engineRef.current.getMetaBundle();
    setMeta(nextMeta);
    if (nextMeta && (!vizCol || !nextMeta.numericCols.includes(vizCol))) {
      setVizCol(nextMeta.hotCols[0]?.col || nextMeta.numericCols[0] || '');
    }
  };

  const handleSaveConfig = (next: AgentConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors in restricted storage
    }
    setSettingsOpen(false);
    showToast('设置已保存');
  };

  const handleFileUpload = async (file: File) => {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        if (!wb.SheetNames.length) {
          showToast('Excel 文件不包含任何工作表');
          return;
        }
        const sheetCsvMap: Record<string, string> = {};
        for (const sheetName of wb.SheetNames) {
          sheetCsvMap[sheetName] = XLSX.utils.sheet_to_csv(wb.Sheets[sheetName]);
        }
        const firstSheet = wb.SheetNames[0];
        const rawCsv = sheetCsvMap[firstSheet];
        const parsed = parseRawCsv(rawCsv, ',', 0);
        const { targetCol, taskType } = guessTargetAndTask(parsed.headers, rawCsv);
        setStagedFile({
          name: file.name,
          rawCsv,
          encodingNote: wb.SheetNames.length > 1 ? `Excel · ${wb.SheetNames.length} Sheets` : 'Excel',
          targetCol,
          taskType,
          columns: parsed.headers,
          sheetNames: wb.SheetNames,
          activeSheet: firstSheet,
          sheetCsvMap,
          rowCountApprox: parsed.rows.length,
          colCountApprox: parsed.headers.length,
        });
        showToast(`已暂存 ${file.name} (${parsed.rows.length}×${parsed.headers.length})`);
      } else {
        const res = await parseUploadedFileToRawCsv(file);
        const parsed = parseRawCsv(res.rawCsv, ',', 0);
        const { targetCol, taskType } = guessTargetAndTask(res.columns, res.rawCsv);
        setStagedFile({
          name: file.name,
          rawCsv: res.rawCsv,
          encodingNote: res.encodingNote,
          targetCol,
          taskType,
          columns: res.columns,
          rowCountApprox: parsed.rows.length,
          colCountApprox: res.columns.length,
        });
        showToast(`已暂存 ${file.name} (${res.encodingNote})`);
      }
    } catch (err) {
      showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSwitchSheet = (sheetName: string) => {
    if (!stagedFile?.sheetCsvMap?.[sheetName]) return;
    const nextCsv = stagedFile.sheetCsvMap[sheetName];
    const parsed = parseRawCsv(nextCsv, ',', 0);
    const { targetCol, taskType } = guessTargetAndTask(parsed.headers, nextCsv);
    setStagedFile({
      ...stagedFile,
      rawCsv: nextCsv,
      activeSheet: sheetName,
      columns: parsed.headers,
      targetCol,
      taskType,
      rowCountApprox: parsed.rows.length,
      colCountApprox: parsed.headers.length,
    });
  };

  const sendMessage = async (rawPrompt: string, explicitStaged?: StagedFile) => {
    if (isRunning) return;
    const pendingFile = explicitStaged ?? stagedFile;
    const text = rawPrompt.trim();
    if (!text && !pendingFile) return;

    const userText =
      text ||
      `请自动分析「${pendingFile?.name}」的数据结构并生成预处理方案。`;

    if (pendingFile) {
      const inferred =
        text && !pendingFile.targetCol
          ? guessTargetAndTask(pendingFile.columns, pendingFile.rawCsv, text)
          : { targetCol: pendingFile.targetCol, taskType: pendingFile.taskType };
      const finalTargetCol = inferred.targetCol || pendingFile.targetCol;
      const finalTaskType = inferred.targetCol ? inferred.taskType : pendingFile.taskType;
      const effectiveMode = !finalTargetCol.trim() ? 'full_table' : (config.splitMode ?? 'ml_split');
      const loadRes = engineRef.current.loadFromRawCsv(
        pendingFile.name,
        pendingFile.rawCsv,
        finalTargetCol,
        finalTaskType,
        effectiveMode,
      );
      if (!loadRes.ok) {
        showToast(loadRes.error || '数据装载失败');
        return;
      }
      setStagedFile(null);
      syncMetaFromEngine();
      if (loadRes.ingestionRepaired) {
        showToast(
          effectiveMode === 'full_table'
            ? '已自动修复分号/脏表头格式并装载整表数据'
            : '已自动完成分号/脏表头格式修复并按 75/25 锁定 Train/Test 分片'
        );
      }
    }

    const userTurn: ChatTurn = {
      id: nextId('u'),
      role: 'user',
      text: userText,
      fileLabel: pendingFile
        ? `${pendingFile.name} · ${pendingFile.rowCountApprox}×${pendingFile.colCountApprox}`
        : undefined,
      traces: [],
      artifacts: [],
    };

    const agentTurnId = nextId('a');
    const agentTurn: ChatTurn = {
      id: agentTurnId,
      role: 'agent',
      text: '',
      isThinking: true,
      isStreaming: false,
      traceOpen: true,
      traceSummary: '正在执行防泄露画像分析…',
      traces: [],
      artifacts: [],
    };

    const historyBefore = [...turns, userTurn]
      .filter((t) => t.role === 'user' || (t.role === 'agent' && t.text.trim()))
      .map((t) => ({
        role: (t.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: t.text,
      }));

    setTurns((prev) => [...prev, userTurn, agentTurn]);
    setWelcomeInput('');
    setChatInput('');
    setIsRunning(true);

    const controller = new AbortController();
    abortRef.current = controller;

    const patchAgentTurn = (updater: (t: ChatTurn) => ChatTurn) => {
      setTurns((prev) => prev.map((t) => (t.id === agentTurnId ? updater(t) : t)));
    };

    const callbacks = {
      onTrace: (entry: ChatTurn['traces'][number]) => {
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          traces: [...t.traces, entry],
        }));
      },
      onReasoningChunk: (chunk: string) => {
        patchAgentTurn((t) => {
          const traces = [...t.traces];
          const last = traces[traces.length - 1];
          if (last && last.label === '深度思考') {
            traces[traces.length - 1] = { ...last, content: last.content + chunk };
          } else {
            traces.push({ label: '深度思考', content: chunk, kind: 'info' });
          }
          return { ...t, isThinking: false, traces };
        });
      },
      onProse: (md: string, streaming: boolean) => {
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          isStreaming: streaming,
          text: md,
        }));
      },
      onFinishTrace: (summary: string) => {
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          isStreaming: false,
          traceSummary: summary,
          traceOpen: false,
        }));
      },
      onProposePlan: (title: string, steps: PlanStep[]) => {
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          planTitle: title,
          planSteps: steps,
          planExecuted: false,
        }));
      },
      onAddArtifact: (art: ChatTurn['artifacts'][number]) => {
        patchAgentTurn((t) => ({
          ...t,
          artifacts: t.artifacts.some((a) => a.tab === art.tab) ? t.artifacts : [...t.artifacts, art],
        }));
      },
      onSyncMeta: () => {
        syncMetaFromEngine();
      },
    };

    try {
      if (hasLlmConfigured(config)) {
        await runLlmAgentLoop(
          engineRef.current,
          config,
          historyBefore,
          userText,
          controller.signal,
          callbacks,
        );
      } else {
        await runLocalDiagnosticTurn(
          engineRef.current,
          config,
          userText,
          controller.signal,
          callbacks,
        );
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          isStreaming: false,
          traceSummary: '执行中断',
          traces: [...t.traces, { label: '错误', content: msg, kind: 'err' }],
          text: t.text || `执行过程中发生异常：${msg}`,
        }));
      } else {
        patchAgentTurn((t) => ({
          ...t,
          isThinking: false,
          isStreaming: false,
          traceSummary: '已由用户停止',
          text: t.text || '已停止本次生成。',
        }));
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
      syncMetaFromEngine();
    }
  };

  const handleQuickSample = (datasetId: string) => {
    const ds = WORKBENCH_DATASETS.find((d) => d.id === datasetId);
    if (!ds) return;
    const parsed = parseRawCsv(ds.rawCsv, ds.defaultDelimiter, ds.defaultHeaderRow);
    const staged: StagedFile = {
      name: `${ds.id}.csv`,
      rawCsv: ds.rawCsv,
      encodingNote: ds.group === 'holdout' ? 'Holdout · 含脏格式' : 'Sample CSV',
      targetCol: ds.targetCol,
      taskType: ds.taskType,
      columns: parsed.headers,
      rowCountApprox: parsed.rows.length,
      colCountApprox: parsed.headers.length,
    };
    const prompt =
      ds.group === 'holdout'
        ? `加载未知格式脏表「${ds.name}」，请自动探测分隔符、表头与混合格式，完成体检并拟定预处理方案。`
        : `加载测试数据集「${ds.name}」，扫描字段角色、缺失模式与泄露风险并生成动态预处理方案。`;
    void sendMessage(prompt, staged);
  };

  const handleExecutePlan = async (turnId: string, selectedSteps: PlanStep[]) => {
    if (isRunning || selectedSteps.length === 0) return;

    setIsRunning(true);
    setTurns((prev) =>
      prev.map((t) => (t.id === turnId ? { ...t, planExecuted: true } : t)),
    );

    const execTurnId = nextId('a');
    const initialTurn: ChatTurn = {
      id: execTurnId,
      role: 'agent',
      traceOpen: true,
      traceSummary: `正在按序执行 ${selectedSteps.length} 个预处理步骤…`,
      traces: [],
      text: '',
      artifacts: [],
    };
    setTurns((prev) => [...prev, initialTurn]);

    const traces: ChatTurn['traces'] = [];
    const results: string[] = [];
    let lastVer = meta?.snapshots[meta.currentIdx]?.ver || 'v0';
    const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    try {
      for (const step of selectedSteps) {
        traces.push({ label: `执行 · ${step.title}`, content: step.code, kind: 'code' });
        setTurns((prev) =>
          prev.map((t) =>
            t.id === execTurnId
              ? { ...t, traceSummary: `正在执行：${step.title}…`, traces: [...traces] }
              : t,
          ),
        );
        await pause(140);

        const res = engineRef.current.executePlanStep(step, config.guardrails, config.strategy);
        if (res.ok && res.version) {
          lastVer = res.version;
          const msg = `${step.title} → ${res.version}（改动 ${res.changedCells ?? 0} 个单元格${res.detail ? `；${res.detail}` : ''}）`;
          traces.push({ label: `完成 · ${res.version}`, content: msg, kind: 'ok' });
          results.push(`- **${res.version} · ${step.title}**：${res.detail || `更新 ${res.changedCells ?? 0} 个单元格`}`);
        } else {
          traces.push({
            label: `拦截 · ${step.title}`,
            content: res.errorMsg || '护栏拦截',
            kind: 'err',
          });
          results.push(`- **拦截 · ${step.title}**：${res.errorMsg || '未执行'}`);
        }

        syncMetaFromEngine();
        setTurns((prev) =>
          prev.map((t) => (t.id === execTurnId ? { ...t, traces: [...traces] } : t)),
        );
        await pause(110);
      }

      const curMeta = engineRef.current.getMetaBundle();
      const hotCol = curMeta?.hotCols[0]?.col || curMeta?.numericCols[0] || '';
      if (hotCol) setVizCol(hotCol);

      setTurns((prev) =>
        prev.map((t) =>
          t.id === execTurnId
            ? {
                ...t,
                traceOpen: false,
                traceSummary: `已执行 ${selectedSteps.length} 个计划步骤 · 当前版本 ${lastVer}`,
                traces: [...traces],
                text: [
                  `已完成所选预处理步骤，当前激活快照版本为 **${lastVer}**（${curMeta?.splitMode === 'full_table' ? '整表直接清洗模式' : '全程严格遵守 `fit(Train) -> transform(Test)` 防泄露边界'}）：`,
                  '',
                  ...results,
                  '',
                  '可点击下方工作区胶囊查看 `v0 → ' + lastVer + '` 分布形态对比、**report.txt 决策解释报告**、独立 Python 导出脚本与双轨数据下载（`cleaned.csv + report.txt`）。',
                ].join('\n'),
                artifacts: [
                  { title: '分布对照', subtitle: '查看偏度与箱线变化', tab: 'viz', focusCol: hotCol },
                  { title: '决策报告 (report.txt)', subtitle: '逐列解释每一步为什么这样处理', tab: 'report' },
                  { title: '防泄露审计', subtitle: 'KS/PSI 与对抗检验', tab: 'audit' },
                  { title: '独立流水线', subtitle: '导出 scikit-learn 脚本', tab: 'code' },
                  { title: '双轨导出与 Diff', subtitle: 'cleaned.csv + report.txt', tab: 'diff' },
                ],
              }
            : t,
        ),
      );
      showToast(`已生成版本 ${lastVer}`);
    } finally {
      setIsRunning(false);
    }
  };

  const handleSelectSnapshot = (ver: string) => {
    const res = engineRef.current.rollbackSnapshot(ver);
    if (!res.ok) {
      showToast(res.error || '版本切换失败');
      return;
    }
    syncMetaFromEngine();
    showToast(`已切换至快照 ${ver}（${res.title || ''}）`);
  };

  const handleOpenArtifact = (tab: ArtifactTab, focusCol?: string) => {
    if (focusCol) setVizCol(focusCol);
    setArtifactTab(tab);
    setArtifactOpen(true);
  };

  const handleNewChat = () => {
    if (isRunning) {
      abortRef.current?.abort();
    }
    engineRef.current.reset();
    setTurns([]);
    setMeta(null);
    setStagedFile(null);
    setArtifactOpen(false);
    setVizCol('');
    setWelcomeInput('');
    setChatInput('');
    showToast('已开始新会话');
  };

  const activeSnap = meta ? meta.snapshots[meta.currentIdx] : null;

  return (
    <div className="app-shell">
      <a href="#main-stage" className="skip-link">
        跳至主工作区
      </a>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.xlsx,.xls"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFileUpload(f);
          e.target.value = '';
        }}
      />

      <Sidebar
        collapsed={sidebarCollapsed}
        meta={meta}
        onCollapse={() => setSidebarCollapsed(true)}
        onNewChat={handleNewChat}
        onSelectSnapshot={handleSelectSnapshot}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main id="main-stage" className="main-stage">
        <header className={`topbar ${inChat ? 'bordered' : ''}`}>
          <div className="topbar-left">
            {sidebarCollapsed && (
              <button
                type="button"
                className="icon-btn"
                title="展开侧边栏"
                aria-label="展开侧边栏"
                onClick={() => setSidebarCollapsed(false)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <rect x="3" y="4" width="18" height="16" rx="2.5" />
                  <path d="M9 4v16" />
                </svg>
              </button>
            )}
            {meta && (
              <div className="session-pill">
                <span className="mono session-file">{meta.filename}</span>
                <span className="dim mono session-meta">
                  {activeSnap?.ver || 'v0'} · {meta.splitMode === 'full_table' ? '整表' : `y=${meta.targetCol || '无'}`} · {activeSnap ? `${activeSnap.shape[0]}×${activeSnap.shape[1]}` : ''}
                </span>
              </div>
            )}
          </div>

          <div className="topbar-right">
            {meta && (
              <button
                type="button"
                className={`btn-workspace ${artifactOpen ? 'active' : ''}`}
                onClick={() => setArtifactOpen((prev) => !prev)}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2.5" />
                  <path d="M15 3v18" />
                </svg>
                <span>{artifactOpen ? '收起检验区' : '检验区'}</span>
              </button>
            )}
          </div>
        </header>

        <div className="workspace-split">
          <div className="chat-column">
            {!inChat ? (
              <div className="welcome-center">
                <div className="welcome-inner">
                  <div className="welcome-head">
                    <h1 className="welcome-title">Datum</h1>
                    <p className="welcome-sub">上传 CSV / Excel，自动防泄露清洗并导出 report.txt</p>
                  </div>

                  <ComposerCard
                    value={welcomeInput}
                    placeholder="拖入 CSV / Excel，或输入清洗要求…"
                    rows={3}
                    stagedFile={stagedFile}
                    config={config}
                    isRunning={isRunning}
                    onChange={setWelcomeInput}
                    onSend={() => void sendMessage(welcomeInput)}
                    onStop={() => abortRef.current?.abort()}
                    onTriggerUpload={() => fileInputRef.current?.click()}
                    onDropFile={(f) => void handleFileUpload(f)}
                    onRemoveStaged={() => setStagedFile(null)}
                    onSwitchSheet={handleSwitchSheet}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />

                  <div className="sample-pills" aria-label="示例数据集">
                    <button
                      type="button"
                      className="sample-pill"
                      onClick={() => handleQuickSample('holdout_01_er_semicolon')}
                    >
                      <span>急诊分号表</span>
                      <span className="sample-dim mono">295×11</span>
                    </button>
                    <button
                      type="button"
                      className="sample-pill"
                      onClick={() => handleQuickSample('clinical_aki_dirty')}
                    >
                      <span>高维泄露表</span>
                      <span className="sample-dim mono">271×51</span>
                    </button>
                    <button
                      type="button"
                      className="sample-pill"
                      onClick={() => handleQuickSample('house_price_dirty')}
                    >
                      <span>回归缺失表</span>
                      <span className="sample-dim mono">325×16</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="chat-stage">
                <div ref={chatScrollRef} className="chat-scroll">
                  <ChatThread
                    turns={turns}
                    onExecutePlan={handleExecutePlan}
                    onOpenArtifact={handleOpenArtifact}
                  />
                </div>

                <div className="chat-composer-dock">
                  <ComposerCard
                    value={chatInput}
                    placeholder="继续对话：例如“只对重度右偏列做稳健缩放”、“运行防泄露对抗检验”或输入自定义策略…"
                    rows={2}
                    stagedFile={stagedFile}
                    config={config}
                    isRunning={isRunning}
                    onChange={setChatInput}
                    onSend={() => void sendMessage(chatInput)}
                    onStop={() => abortRef.current?.abort()}
                    onTriggerUpload={() => fileInputRef.current?.click()}
                    onDropFile={(f) => void handleFileUpload(f)}
                    onRemoveStaged={() => setStagedFile(null)}
                    onSwitchSheet={handleSwitchSheet}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                </div>
              </div>
            )}
          </div>

          <ArtifactPane
            open={artifactOpen}
            activeTab={artifactTab}
            engine={engineRef.current}
            meta={meta}
            strategy={config.strategy}
            vizCol={vizCol}
            onChangeTab={setArtifactTab}
            onChangeVizCol={setVizCol}
            onClose={() => setArtifactOpen(false)}
            onToast={showToast}
          />
        </div>
      </main>

      <SettingsModal
        open={settingsOpen}
        config={config}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveConfig}
        onToast={showToast}
      />

      <div className={`toast ${toastShow ? 'show' : ''}`}>{toastMsg}</div>
    </div>
  );
}

export default App;

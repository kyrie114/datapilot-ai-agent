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

function guessTargetAndTask(headers: string[], rawCsv: string): {
  targetCol: string;
  taskType: 'classification' | 'regression';
} {
  const preferredNames = [
    'target',
    'label',
    'y',
    'outcome',
    'critical_outcome',
    'churned',
    'equipment_fail',
    'price',
    'aki',
  ];
  const lowerHeaders = headers.map((h) => h.trim().toLowerCase());
  let targetCol = headers[headers.length - 1] || '';
  for (const cand of preferredNames) {
    const idx = lowerHeaders.findIndex((h) => h === cand || h.endsWith(`_${cand}`));
    if (idx !== -1) {
      targetCol = headers[idx];
      break;
    }
  }
  const parsed = parseRawCsv(rawCsv, ',', 0);
  const tIdx = parsed.headers.indexOf(targetCol);
  if (tIdx === -1) return { targetCol, taskType: 'classification' };
  const uniq = new Set<string>();
  for (let i = 0; i < Math.min(parsed.rows.length, 150); i++) {
    const val = (parsed.rows[i][tIdx] ?? '').trim();
    if (val !== '') uniq.add(val);
  }
  const taskType: 'classification' | 'regression' =
    uniq.size > 0 && uniq.size <= 10 ? 'classification' : 'regression';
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
  const [cardDragOver, setCardDragOver] = useState(false);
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
      `请分析「${pendingFile?.name}」并生成预处理方案（${pendingFile?.targetCol ? `目标列 y=${pendingFile.targetCol}` : '整表直接清洗'}）。`;

    if (pendingFile) {
      const effectiveMode = !pendingFile.targetCol.trim() ? 'full_table' : (config.splitMode ?? 'ml_split');
      const loadRes = engineRef.current.loadFromRawCsv(
        pendingFile.name,
        pendingFile.rawCsv,
        pendingFile.targetCol,
        pendingFile.taskType,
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
        ? `${pendingFile.name} · ${pendingFile.targetCol ? `y=${pendingFile.targetCol}` : '整表清洗'} · ${pendingFile.rowCountApprox}×${pendingFile.colCountApprox}`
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

      <main className="main-stage">
        <header className={`topbar ${inChat ? 'bordered' : ''}`}>
          <div className="topbar-left">
            {sidebarCollapsed && (
              <button
                type="button"
                className="icon-btn"
                title="展开侧边栏"
                onClick={() => setSidebarCollapsed(false)}
              >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <rect x="3" y="4" width="18" height="16" rx="2.5" />
                  <path d="M9 4v16" />
                </svg>
              </button>
            )}
            <div className="session-pill">
              {meta ? (
                <>
                  <span>{meta.filename}</span>
                  <span className="dim">
                    {activeSnap?.ver || 'v0'} · {meta.splitMode === 'full_table' ? '整表模式' : `y=${meta.targetCol || '无'}`} · {activeSnap ? `${activeSnap.shape[0]}×${activeSnap.shape[1]}` : ''}
                  </span>
                </>
              ) : (
                <span className="dim">面向任意领域的表格预处理工作台</span>
              )}
            </div>
          </div>

          <div className="topbar-right">
            {!meta && (
              <span className="topline-edition mono">通用引擎 / 2026 · 双轨交付 ✓</span>
            )}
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
                <span>{artifactOpen ? '收起工作区' : '打开工作区'}</span>
              </button>
            )}
          </div>
        </header>

        <div className="workspace-split">
          <div className="chat-column">
            {!inChat ? (
              <div className="welcome-stage">
                <div className="welcome-container">
                  <div className="hero">
                    <div className="hero-copy">
                      <div className="eyebrow">
                        <span className="orange-line" aria-hidden="true" />
                        <span>LESS GUESSWORK. CLEANER DATA.</span>
                      </div>
                      <h1 className="welcome-title">
                        任意表格，
                        <br />
                        <span className="hero-emphasis">有迹可循。</span>
                        <span className="hero-asterisk" aria-hidden="true">✳</span>
                      </h1>
                      <p className="hero-description">
                        从任意 CSV / Excel 的第一眼，到双轨可复现的每一列。
                        <br />
                        自动适配未知字段与复合格式，严格防泄露，每一步清洗都能看到依据。
                      </p>

                      <div className="hero-composer-wrap">
                        <ComposerCard
                          value={welcomeInput}
                          placeholder="拖拽或上传任意 CSV / Excel，或描述清洗需求（例：检查泄露列、拆分复合数值、整表清洗并导出 report.txt）…"
                          rows={2}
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
                          onChangeStagedTarget={(targetCol) =>
                            setStagedFile((prev) => (prev ? { ...prev, targetCol } : prev))
                          }
                          onChangeStagedTask={(taskType) =>
                            setStagedFile((prev) => (prev ? { ...prev, taskType } : prev))
                          }
                          onOpenSettings={() => setSettingsOpen(true)}
                        />
                      </div>

                      <div className="hero-topics" aria-label="能力概览">
                        <span>自动类型剖析</span>
                        <span>防泄露 75/25</span>
                        <span>复合字段拆解</span>
                        <span>CSV + report.txt</span>
                      </div>
                    </div>

                    <div
                      className={`download-card ${cardDragOver ? 'dragover' : ''}`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setCardDragOver(true);
                      }}
                      onDragLeave={() => setCardDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setCardDragOver(false);
                        const f = e.dataTransfer?.files?.[0];
                        if (f) void handleFileUpload(f);
                      }}
                    >
                      <div className="download-card-top">
                        <span className="label-caps">先把数据带进来</span>
                        <span className="version-pill">通用引擎 v2</span>
                      </div>

                      <div className="file-visual">
                        <div className="file-sheet" aria-hidden="true">
                          <span className="file-corner" />
                          <div className="file-type">
                            DATA<span>.csv</span>
                          </div>
                          <div className="file-lines">
                            <i />
                            <i />
                            <i />
                          </div>
                          <span className="file-spark">✳</span>
                        </div>
                        <span className="file-caption">支持多 Sheet Excel · UTF-8 / GB18030 · 任意列名</span>
                      </div>

                      <h2>上传任意本地数据集</h2>
                      <p>
                        不绑定任何特定数据格式。自动探测分隔符、复合数值对（如 a/b）、混合日期与字符串标签。
                      </p>

                      <button
                        type="button"
                        className="button button--orange download-primary"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <span>上传本地 CSV / Excel</span>
                        <span className="button-extension">.csv / .xlsx</span>
                      </button>

                      <div className="download-meta">
                        <span>免 Key 直接可用</span>
                        <button type="button" className="text-link-inline" onClick={() => setSettingsOpen(true)}>
                          切换整表 / 75:25 模式
                        </button>
                      </div>

                      <div className="quick-try-block">
                        <div className="quick-try-label">或点选异构脏表快速验证泛化能力</div>
                        <div className="quick-pills">
                          <button
                            type="button"
                            className="quick-pill"
                            onClick={() => handleQuickSample('holdout_01_er_semicolon')}
                          >
                            分号与前置脏表头 (295×11)
                          </button>
                          <button
                            type="button"
                            className="quick-pill"
                            onClick={() => handleQuickSample('clinical_aki_dirty')}
                          >
                            高维含事后泄露表 (271×51)
                          </button>
                          <button
                            type="button"
                            className="quick-pill"
                            onClick={() => handleQuickSample('house_price_dirty')}
                          >
                            回归偏态缺失表 (325×16)
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="intro-strip">
                    <p>
                      <span className="strip-icon" aria-hidden="true">⊞</span>
                      <strong>适配任意数据集</strong>
                      <span>零硬编码字段名，自动拆解复合列与编码字符标签</span>
                    </p>
                    <p>
                      <span className="strip-icon" aria-hidden="true">◎</span>
                      <strong>严格防泄露 / 整表双模</strong>
                      <span>75:25 先切分后拟合，或一键整表标准化输出</span>
                    </p>
                    <p>
                      <span className="strip-icon" aria-hidden="true">⌘</span>
                      <strong>带走数据集与决策依据</strong>
                      <span>双轨导出 cleaned.csv + report.txt + 可独立运行脚本</span>
                    </p>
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
                    onChangeStagedTarget={(targetCol) =>
                      setStagedFile((prev) => (prev ? { ...prev, targetCol } : prev))
                    }
                    onChangeStagedTask={(taskType) =>
                      setStagedFile((prev) => (prev ? { ...prev, taskType } : prev))
                    }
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

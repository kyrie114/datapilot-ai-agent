import { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { ComposerCard } from './components/datum/ComposerCard';
import { SettingsModal } from './components/datum/SettingsModal';
import { Sidebar } from './components/datum/Sidebar';
import { VisualStudio, type StudioTab } from './components/datum/VisualStudio';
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

export function App() {
  const engineRef = useRef<DatumSnapshotEngine>(new DatumSnapshotEngine());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [config, setConfig] = useState<AgentConfig>(() => loadStoredConfig());
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 900 : false,
  );
  const [stagedFile, setStagedFile] = useState<StagedFile | null>(null);
  const [welcomeInput, setWelcomeInput] = useState('');
  const [commandInput, setCommandInput] = useState('');
  const [lastCommandNote, setLastCommandNote] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  const [meta, setMeta] = useState<MetaBundle | null>(null);
  const [studioTab, setStudioTab] = useState<StudioTab>('viz');
  const [selectedNumCol, setSelectedNumCol] = useState('');
  const [selectedCatCol, setSelectedCatCol] = useState('');
  const [planSteps, setPlanSteps] = useState<PlanStep[]>([]);
  const [checkedStepIds, setCheckedStepIds] = useState<Set<string>>(() => new Set());
  const [executedStepMap, setExecutedStepMap] = useState<
    Record<string, { ver: string; changedCells: number; error?: string }>
  >({});
  const [activeStepId, setActiveStepId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [toastShow, setToastShow] = useState(false);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setToastShow(true);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastShow(false), 2400);
  };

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
    const dash = engineRef.current.getVisualDashboard(
      selectedNumCol,
      selectedCatCol,
      config.guardrails.skewThreshold,
    );
    if (dash) {
      if (!selectedNumCol || !dash.numericCols.includes(selectedNumCol)) {
        setSelectedNumCol(dash.selectedNumCol);
      }
      if (!selectedCatCol || !dash.categoricalCols.includes(selectedCatCol)) {
        setSelectedCatCol(dash.selectedCatCol);
      }
    }
  };

  const openDatasetInStudio = (pendingFile: StagedFile, rawPrompt?: string) => {
    const text = (rawPrompt || '').trim();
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
      return false;
    }

    const profile = engineRef.current.inspectDataset(config.guardrails.skewThreshold);
    const suggested = engineRef.current.buildSuggestedPlan(profile, config.strategy, config.guardrails);
    setPlanSteps(suggested);
    setCheckedStepIds(new Set(suggested.filter((s) => s.checked !== false).map((s) => s.id)));
    setExecutedStepMap({});
    setActiveStepId(null);
    setLastCommandNote('');
    setStudioTab('viz');
    setStagedFile(null);
    setWelcomeInput('');

    const dash = engineRef.current.getVisualDashboard('', '', config.guardrails.skewThreshold);
    setSelectedNumCol(dash?.selectedNumCol || '');
    setSelectedCatCol(dash?.selectedCatCol || '');
    setMeta(engineRef.current.getMetaBundle());

    if (loadRes.ingestionRepaired) {
      showToast('已自动修复分隔符/脏表头格式并装载数据');
    }
    return true;
  };

  const handleSaveConfig = (next: AgentConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
    setSettingsOpen(false);
    if (engineRef.current.hasDataset()) {
      const profile = engineRef.current.inspectDataset(next.guardrails.skewThreshold);
      const updated = engineRef.current.buildSuggestedPlan(profile, next.strategy, next.guardrails);
      setPlanSteps((prev) => {
        // Keep executed step state cleanly while updating unchecked upcoming plans
        if (Object.keys(executedStepMap).length === 0) {
          setCheckedStepIds(new Set(updated.filter((s) => s.checked !== false).map((s) => s.id)));
          return updated;
        }
        return prev;
      });
      syncMetaFromEngine();
    }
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
        showToast(`已载入 ${file.name} (${parsed.rows.length}×${parsed.headers.length})`);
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
        showToast(`已载入 ${file.name} (${res.encodingNote})`);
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

  const handleWelcomeSend = async () => {
    if (isRunning) return;
    if (stagedFile) {
      const ok = openDatasetInStudio(stagedFile, welcomeInput);
      if (ok && welcomeInput.trim()) {
        await runCustomCommand(welcomeInput.trim());
      }
      return;
    }
    if (welcomeInput.trim()) {
      showToast('请先上传 CSV / Excel 或点选下方示例数据集');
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
    openDatasetInStudio(staged);
  };

  const executeSingleStep = (step: PlanStep) => {
    const res = engineRef.current.executePlanStep(step, config.guardrails, config.strategy);
    setExecutedStepMap((prev) => ({
      ...prev,
      [step.id]: {
        ver: res.version || 'v?',
        changedCells: res.changedCells ?? 0,
        error: res.ok ? undefined : res.errorMsg,
      },
    }));
    syncMetaFromEngine();
    return res;
  };

  const handleRunAllSteps = async () => {
    if (isRunning) return;
    const toRun = planSteps.filter((s) => checkedStepIds.has(s.id) && !executedStepMap[s.id]);
    if (toRun.length === 0) return;
    setIsRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    try {
      let lastVer = 'v0';
      for (const step of toRun) {
        if (controller.signal.aborted) break;
        setActiveStepId(step.id);
        await pause(180);
        const res = executeSingleStep(step);
        if (res.version) lastVer = res.version;
        await pause(280);
      }
      setLastCommandNote(`已顺序执行 ${toRun.length} 步，当前快照 ${lastVer}`);
      showToast(`全部完成 · ${lastVer}`);
    } finally {
      setActiveStepId(null);
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleRunNextStep = () => {
    if (isRunning) return;
    const nextStep = planSteps.find((s) => checkedStepIds.has(s.id) && !executedStepMap[s.id]);
    if (!nextStep) return;
    const res = executeSingleStep(nextStep);
    setLastCommandNote(
      res.ok
        ? `已执行「${nextStep.title}」→ ${res.version}（变更 ${res.changedCells ?? 0} 处）`
        : `护栏拦截：${res.errorMsg || '未执行'}`,
    );
  };

  const handleResetV0 = () => {
    if (isRunning) return;
    const res = engineRef.current.rollbackSnapshot('v0');
    if (res.ok) {
      setExecutedStepMap({});
      setActiveStepId(null);
      setLastCommandNote('已重置至原始快照 v0');
      syncMetaFromEngine();
      showToast('已重置至 v0');
    }
  };

  const handleSelectSnapshot = (ver: string) => {
    const res = engineRef.current.rollbackSnapshot(ver);
    if (!res.ok) {
      showToast(res.error || '版本切换失败');
      return;
    }
    syncMetaFromEngine();
    showToast(`查看快照 ${ver}`);
  };

  const runCustomCommand = async (rawCmd: string) => {
    const cmd = rawCmd.trim();
    if (!cmd || isRunning) return;
    setIsRunning(true);
    setCommandInput('');
    const controller = new AbortController();
    abortRef.current = controller;

    let latestSummary = '';
    let latestProse = '';

    const callbacks = {
      onTrace: (entry: { label: string; content: string }) => {
        latestSummary = `${entry.label}：${entry.content}`;
      },
      onReasoningChunk: () => {},
      onProse: (md: string) => {
        latestProse = md;
      },
      onFinishTrace: (summary: string) => {
        if (summary) latestSummary = summary;
      },
      onProposePlan: () => {},
      onAddArtifact: () => {},
      onSyncMeta: () => {
        syncMetaFromEngine();
      },
    };

    try {
      if (hasLlmConfigured(config)) {
        await runLlmAgentLoop(
          engineRef.current,
          config,
          [{ role: 'user', content: cmd }],
          cmd,
          controller.signal,
          callbacks,
        );
      } else {
        await runLocalDiagnosticTurn(
          engineRef.current,
          config,
          cmd,
          controller.signal,
          callbacks,
        );
      }
      const firstLine = latestProse
        .split('\n')
        .map((l) => l.replace(/[`*_#>-]/g, '').trim())
        .find((l) => l.length > 0);
      setLastCommandNote(latestSummary || firstLine || `已处理指令：${cmd}`);
    } catch (err) {
      if (!controller.signal.aborted) {
        const msg = err instanceof Error ? err.message : String(err);
        setLastCommandNote(`执行异常：${msg}`);
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
      syncMetaFromEngine();
    }
  };

  const handleNewChat = () => {
    if (isRunning) abortRef.current?.abort();
    engineRef.current.reset();
    setMeta(null);
    setStagedFile(null);
    setPlanSteps([]);
    setCheckedStepIds(new Set());
    setExecutedStepMap({});
    setActiveStepId(null);
    setSelectedNumCol('');
    setSelectedCatCol('');
    setWelcomeInput('');
    setCommandInput('');
    setLastCommandNote('');
    showToast('已新建会话');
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
        <header className={`topbar ${meta ? 'bordered' : ''}`}>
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
                  {activeSnap?.ver || 'v0'} · {meta.splitMode === 'full_table' ? '整表' : `75/25 (y=${meta.targetCol})`} · {activeSnap ? `${activeSnap.shape[0]}×${activeSnap.shape[1]}` : ''}
                </span>
              </div>
            )}
          </div>

          <div className="topbar-right">
            {meta && (
              <button
                type="button"
                className="btn-quiet"
                onClick={() => fileInputRef.current?.click()}
              >
                更换数据集
              </button>
            )}
          </div>
        </header>

        {!meta ? (
          <div className="welcome-center">
            <div className="welcome-inner">
              <div className="welcome-head">
                <h1 className="welcome-title">Datum</h1>
                <p className="welcome-sub">上传任意 CSV / Excel，可视化追踪每一步防泄露清洗</p>
              </div>

              <ComposerCard
                value={welcomeInput}
                placeholder="拖入 CSV / Excel，或输入清洗要求…"
                rows={3}
                stagedFile={stagedFile}
                config={config}
                isRunning={isRunning}
                onChange={setWelcomeInput}
                onSend={() => void handleWelcomeSend()}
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
          <VisualStudio
            engine={engineRef.current}
            meta={meta}
            config={config}
            planSteps={planSteps}
            checkedStepIds={checkedStepIds}
            executedStepMap={executedStepMap}
            activeStepId={activeStepId}
            isRunning={isRunning}
            commandInput={commandInput}
            lastCommandNote={lastCommandNote}
            studioTab={studioTab}
            selectedNumCol={selectedNumCol}
            selectedCatCol={selectedCatCol}
            onChangeTab={setStudioTab}
            onSelectNumCol={setSelectedNumCol}
            onSelectCatCol={setSelectedCatCol}
            onToggleStep={(stepId) => {
              setCheckedStepIds((prev) => {
                const next = new Set(prev);
                if (next.has(stepId)) next.delete(stepId);
                else next.add(stepId);
                return next;
              });
            }}
            onRunAllSteps={() => void handleRunAllSteps()}
            onRunNextStep={handleRunNextStep}
            onResetV0={handleResetV0}
            onSelectSnapshot={handleSelectSnapshot}
            onChangeCommand={setCommandInput}
            onSendCommand={() => void runCustomCommand(commandInput)}
            onStop={() => abortRef.current?.abort()}
            onOpenSettings={() => setSettingsOpen(true)}
            onToast={showToast}
          />
        )}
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

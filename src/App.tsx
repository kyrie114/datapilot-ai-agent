import { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { SettingsModal } from './components/datum/SettingsModal';
import { DatumGridMark } from './components/datum/Sidebar';
import { VisualStudio, type StudioTab } from './components/datum/VisualStudio';
import workbenchDatasetsRaw from './data/workbench_datasets.json';
import { DEFAULT_SYSTEM_PROMPT } from './datum/llmClient';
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
    endpoint: '',
    model: '',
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

  for (const cand of preferredNames) {
    const idx = lowerHeaders.findIndex((h) => h === cand || h.endsWith(`_${cand}`));
    if (idx !== -1) {
      targetCol = effectiveHeaders[idx];
      break;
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
  const [excelContext, setExcelContext] = useState<StagedFile | null>(null);
  const [dragOver, setDragOver] = useState(false);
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

  const syncMetaFromEngine = (activeConfig: AgentConfig = config) => {
    const nextMeta = engineRef.current.getMetaBundle();
    setMeta(nextMeta);
    const dash = engineRef.current.getVisualDashboard(
      selectedNumCol,
      selectedCatCol,
      activeConfig.guardrails.skewThreshold,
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

  const openDatasetInStudio = (
    spec: Pick<StagedFile, 'name' | 'rawCsv' | 'targetCol' | 'taskType'>,
    activeConfig: AgentConfig = config,
  ) => {
    const effectiveMode = !spec.targetCol.trim()
      ? 'full_table'
      : (activeConfig.splitMode ?? 'ml_split');

    const loadRes = engineRef.current.loadFromRawCsv(
      spec.name,
      spec.rawCsv,
      spec.targetCol,
      spec.taskType,
      effectiveMode,
    );
    if (!loadRes.ok) {
      showToast(loadRes.error || '数据集解析失败');
      return false;
    }

    const profile = engineRef.current.inspectDataset(activeConfig.guardrails.skewThreshold);
    const suggested = engineRef.current.buildSuggestedPlan(
      profile,
      activeConfig.strategy,
      activeConfig.guardrails,
    );
    setPlanSteps(suggested);
    setCheckedStepIds(new Set(suggested.filter((s) => s.checked !== false).map((s) => s.id)));
    setExecutedStepMap({});
    setActiveStepId(null);
    setStudioTab('viz');

    const dash = engineRef.current.getVisualDashboard(
      '',
      '',
      activeConfig.guardrails.skewThreshold,
    );
    setSelectedNumCol(dash?.selectedNumCol || '');
    setSelectedCatCol(dash?.selectedCatCol || '');
    setMeta(engineRef.current.getMetaBundle());

    if (loadRes.ingestionRepaired) {
      showToast('已自动识别分隔符与表头并完成结构装载');
    } else {
      showToast(`已装载 ${spec.name}`);
    }
    return true;
  };

  const handleFileUpload = async (file: File) => {
    const lower = file.name.toLowerCase();
    try {
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const buf = await file.arrayBuffer();
        const wb = XLSX.read(buf, { type: 'array' });
        if (!wb.SheetNames.length) {
          showToast('Excel 工作簿为空');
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
        const staged: StagedFile = {
          name: file.name,
          rawCsv,
          encodingNote: wb.SheetNames.length > 1 ? `Excel · ${wb.SheetNames.length} 工作表` : 'Excel',
          targetCol,
          taskType,
          columns: parsed.headers,
          sheetNames: wb.SheetNames,
          activeSheet: firstSheet,
          sheetCsvMap,
          rowCountApprox: parsed.rows.length,
          colCountApprox: parsed.headers.length,
        };
        setExcelContext(staged.sheetNames && staged.sheetNames.length > 1 ? staged : null);
        openDatasetInStudio(staged);
      } else {
        const res = await parseUploadedFileToRawCsv(file);
        const parsed = parseRawCsv(res.rawCsv, ',', 0);
        const { targetCol, taskType } = guessTargetAndTask(res.columns, res.rawCsv);
        setExcelContext(null);
        openDatasetInStudio({
          name: file.name,
          rawCsv: res.rawCsv,
          targetCol,
          taskType,
          columns: parsed.headers,
        } as StagedFile);
      }
    } catch (err) {
      showToast(`文件读取失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSwitchSheet = (sheetName: string) => {
    if (!excelContext?.sheetCsvMap?.[sheetName]) return;
    const nextCsv = excelContext.sheetCsvMap[sheetName];
    const parsed = parseRawCsv(nextCsv, ',', 0);
    const { targetCol, taskType } = guessTargetAndTask(parsed.headers, nextCsv);
    const updated: StagedFile = {
      ...excelContext,
      rawCsv: nextCsv,
      activeSheet: sheetName,
      columns: parsed.headers,
      targetCol,
      taskType,
      rowCountApprox: parsed.rows.length,
      colCountApprox: parsed.headers.length,
    };
    setExcelContext(updated);
    openDatasetInStudio(updated);
  };

  const handleQuickSample = (datasetId: string) => {
    const ds = WORKBENCH_DATASETS.find((d) => d.id === datasetId);
    if (!ds) return;
    setExcelContext(null);
    openDatasetInStudio({
      name: `${ds.id}.csv`,
      rawCsv: ds.rawCsv,
      targetCol: ds.targetCol,
      taskType: ds.taskType,
    });
  };

  const handleSaveConfig = (next: AgentConfig) => {
    setConfig(next);
    try {
      localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }
    setSettingsOpen(false);
    if (engineRef.current.hasDataset()) {
      const profile = engineRef.current.inspectDataset(next.guardrails.skewThreshold);
      const updated = engineRef.current.buildSuggestedPlan(
        profile,
        next.strategy,
        next.guardrails,
      );
      if (Object.keys(executedStepMap).length === 0) {
        setPlanSteps(updated);
        setCheckedStepIds(new Set(updated.filter((s) => s.checked !== false).map((s) => s.id)));
      }
      syncMetaFromEngine(next);
    }
    showToast('策略配置已更新');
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
      showToast(`流水线执行完成 · ${lastVer}`);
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
    if (res.ok && res.version) {
      showToast(`已完成阶段 → ${res.version}`);
    }
  };

  const handleResetV0 = () => {
    if (isRunning) return;
    const res = engineRef.current.rollbackSnapshot('v0');
    if (res.ok) {
      setExecutedStepMap({});
      setActiveStepId(null);
      syncMetaFromEngine();
      showToast('已回退至原始快照 v0');
    }
  };

  const handleSelectSnapshot = (ver: string) => {
    const res = engineRef.current.rollbackSnapshot(ver);
    if (!res.ok) {
      showToast(res.error || '快照切换失败');
      return;
    }
    syncMetaFromEngine();
    showToast(`当前快照：${ver}`);
  };

  const handleReturnWelcome = () => {
    if (isRunning) abortRef.current?.abort();
    engineRef.current.reset();
    setMeta(null);
    setExcelContext(null);
    setPlanSteps([]);
    setCheckedStepIds(new Set());
    setExecutedStepMap({});
    setActiveStepId(null);
    setSelectedNumCol('');
    setSelectedCatCol('');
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

      <header className="topbar">
        <div className="studio-container topbar-inner">
          <div className="topbar-left">
            <button
              type="button"
              className="brand-home-btn"
              onClick={handleReturnWelcome}
              title={meta ? '返回数据集导入页' : 'Datum'}
            >
              <DatumGridMark size={18} />
              <span className="brand-name">Datum</span>
            </button>

            {meta && (
              <div className="session-pill">
                <span className="session-sep" aria-hidden="true">/</span>
                <span className="mono session-file">{meta.filename}</span>
                {excelContext?.sheetNames && excelContext.sheetNames.length > 1 && (
                  <select
                    aria-label="切换工作表"
                    className="sheet-select"
                    value={excelContext.activeSheet}
                    onChange={(e) => handleSwitchSheet(e.target.value)}
                  >
                    {excelContext.sheetNames.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                )}
                <span className="dim mono session-meta">
                  {activeSnap?.ver || 'v0'} · {meta.splitMode === 'full_table' ? '全量表模式' : `75/25 分层隔离 (y=${meta.targetCol})`} · {activeSnap ? `${activeSnap.shape[0]}×${activeSnap.shape[1]}` : ''}
                </span>
              </div>
            )}
          </div>

          <div className="topbar-right">
            <button
              type="button"
              className="btn-quiet"
              onClick={() => setSettingsOpen(true)}
            >
              预处理策略
            </button>
            {meta && (
              <button
                type="button"
                className="btn-quiet"
                onClick={() => fileInputRef.current?.click()}
              >
                导入新数据集
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="main-stage" className="main-stage">
        {!meta ? (
          <div className="welcome-center">
            <div className="welcome-inner">
              <div className="welcome-head">
                <h1 className="welcome-title">Datum</h1>
                <p className="welcome-sub">面向表格数据的自动化防泄露预处理与实时可视化工具</p>
              </div>

              <div
                className={`dropzone-card ${dragOver ? 'dragover' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer?.files?.[0];
                  if (f) void handleFileUpload(f);
                }}
              >
                <div className="dropzone-icon" aria-hidden="true">
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                </div>
                <div className="dropzone-title">拖拽 CSV / Excel 文件至此，或点击选择本地文件</div>
                <div className="dropzone-desc">
                  支持 UTF-8 / GB18030 编码、多工作表 Excel，自动识别分隔符、表头与任务结构并进入可视化工作台
                </div>
                <button
                  type="button"
                  className="btn-signal"
                  onClick={() => fileInputRef.current?.click()}
                >
                  选择数据文件 (.csv / .xlsx)
                </button>
              </div>

              <div className="sample-section">
                <div className="sample-section-label">标准异构基准数据集</div>
                <div className="sample-pills" aria-label="标准基准数据集">
                  <button
                    type="button"
                    className="sample-pill"
                    onClick={() => handleQuickSample('holdout_01_er_semicolon')}
                  >
                    <span>急诊分诊异构表</span>
                    <span className="sample-dim mono">295×11</span>
                  </button>
                  <button
                    type="button"
                    className="sample-pill"
                    onClick={() => handleQuickSample('clinical_aki_dirty')}
                  >
                    <span>临床高维指标表</span>
                    <span className="sample-dim mono">271×51</span>
                  </button>
                  <button
                    type="button"
                    className="sample-pill"
                    onClick={() => handleQuickSample('house_price_dirty')}
                  >
                    <span>房价偏态回归表</span>
                    <span className="sample-dim mono">325×16</span>
                  </button>
                </div>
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

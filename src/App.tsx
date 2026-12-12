import { useEffect, useRef, useState } from 'react';
import { useMachine } from '@xstate/react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import {
  Activity,
  Bug,
  Code2,
  Palette,
  Redo2,
  Send,
  Table2,
  Terminal,
  Undo2,
  Upload,
} from 'lucide-react';
import type { AgentStateName } from './agent/eventLog';
import {
  buildPlanFromSnapshot,
  createCleanAgentMachine,
  createInitialAgentContext,
  type PlannedOperator,
} from './agent/machine';
import { AgentControlSurface, type VisualLanguage } from './components/AgentControlSurface';
import { DiagnosisView, PipelineCodeView, TableDiffView } from './components/CleanViews';
import { InspectorDrawer } from './components/InspectorDrawer';
import { DEMO_DATASETS, getDemoDatasetById } from './data/datasets';
import {
  exportRowsToCsv,
  exportRowsToXlsxBuffer,
  generateCleaningReportMd,
} from './engine/codegen';
import type { DataRow, ViewTab } from './engine/types';

function readInitialLanguage(): VisualLanguage {
  try {
    const q = new URLSearchParams(window.location.search).get('lang');
    if (q === 'a' || q === 'b') return q;
  } catch {
    // ignore
  }
  return 'b'; // Tentative recommendation: Language B (Semantic Color + Fixed Position)
}

export default function App() {
  const initialDs = DEMO_DATASETS[0];
  const [machine] = useState(() =>
    createCleanAgentMachine(
      createInitialAgentContext({
        datasetId: initialDs.id,
        datasetName: initialDs.name,
        columns: initialDs.columns,
        rows: initialDs.rows,
      })
    )
  );

  const [snapshot, send] = useMachine(machine);
  const stateName = snapshot.value as AgentStateName;
  const ctx = snapshot.context;

  const [language, setLanguage] = useState<VisualLanguage>(readInitialLanguage);
  const [view, setView] = useState<ViewTab>('diagnosis');
  const [showPrefs, setShowPrefs] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [promptText, setPromptText] = useState('');

  // Open aesthetic preferences left for user choice
  const [palette, setPalette] = useState<'cobalt' | 'graphite' | 'forest'>('cobalt');
  const [density, setDensity] = useState<'default' | 'compact' | 'airy'>('default');
  const [iconSet, setIconSet] = useState<'geometric' | 'technical'>('geometric');

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync aesthetic attributes onto documentElement
  useEffect(() => {
    const root = document.documentElement;
    if (palette === 'cobalt') root.removeAttribute('data-palette');
    else root.setAttribute('data-palette', palette);

    if (density === 'default') root.removeAttribute('data-density');
    else root.setAttribute('data-density', density);

    if (iconSet === 'geometric') root.removeAttribute('data-icon-set');
    else root.setAttribute('data-icon-set', iconSet);
  }, [palette, density, iconSet]);

  // XState automatic phase progression timers (planning -> tool_use -> streaming -> next/success)
  useEffect(() => {
    if (stateName === 'planning') {
      const t = window.setTimeout(() => {
        const activeSnap = ctx.history[ctx.cursor];
        let plan = ctx.plan.length > 0 ? ctx.plan : buildPlanFromSnapshot(activeSnap);
        if (plan.length === 0 && ctx.simulateFaultNext) {
          plan = [
            {
              toolName: 'normalize_headers',
              args: {},
              requiresApproval: false,
              impactPreview: 'audit',
            },
          ];
        }
        send({ type: 'PLAN_READY', plan });
      }, 420);
      return () => window.clearTimeout(t);
    }

    if (stateName === 'tool_use') {
      const t = window.setTimeout(() => {
        send({ type: 'STEP_PROCEED' });
      }, 380);
      return () => window.clearTimeout(t);
    }

    if (stateName === 'streaming') {
      const t1 = window.setTimeout(() => send({ type: 'STREAM_TICK', progress: 65 }), 160);
      const t2 = window.setTimeout(() => {
        send({ type: 'STREAM_TICK', progress: 100 });
        send({ type: 'STREAM_DONE' });
      }, 360);
      return () => {
        window.clearTimeout(t1);
        window.clearTimeout(t2);
      };
    }
  }, [stateName, ctx.planIndex, ctx.cursor, ctx.history, ctx.plan, send]);

  // Auto-switch to diff table on success when cells changed (if user hasn't explicitly switched away)
  useEffect(() => {
    if (stateName === 'streaming' && ctx.pendingResult && ctx.pendingResult.record.cellsChanged > 0) {
      setView('table');
    }
  }, [stateName, ctx.pendingResult]);

  // Keyboard accessibility shortcuts (zero reliance on text labels)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === ' ' || e.key === 'Enter') {
        if (stateName === 'idle' || stateName === 'success') {
          e.preventDefault();
          send({ type: 'START' });
        } else if (stateName === 'approval_gate') {
          e.preventDefault();
          send({ type: 'APPROVE' });
        } else if (stateName === 'error') {
          e.preventDefault();
          send({ type: 'RETRY' });
        }
      } else if (e.key === 'Escape') {
        if (stateName === 'planning' || stateName === 'tool_use' || stateName === 'approval_gate' || stateName === 'streaming') {
          e.preventDefault();
          send({ type: 'CANCEL' });
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        if (stateName === 'idle' || stateName === 'success') {
          e.preventDefault();
          send({ type: 'UNDO' });
        }
      } else if (e.key === '1') {
        setView('diagnosis');
      } else if (e.key === '2') {
        setView('table');
      } else if (e.key === '3') {
        setView('pipeline');
      } else if (e.key.toLowerCase() === 'l') {
        setLanguage((prev) => (prev === 'a' ? 'b' : 'a'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [send, stateName]);

  const handleSelectDataset = (id: string) => {
    if (id === '__upload__') {
      fileInputRef.current?.click();
      return;
    }
    const ds = getDemoDatasetById(id);
    send({ type: 'LOAD_DATASET', id: ds.id, name: ds.name, columns: ds.columns, rows: ds.rows });
    setView('diagnosis');
  };

  const handleFileUpload = async (file: File) => {
    try {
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
        send({
          type: 'FAIL',
          code: 'E:SCHEMA',
          message: `Uploaded file ${file.name} has insufficient structure (${rows.length}x${cols.length})`,
        });
        return;
      }

      send({
        type: 'LOAD_DATASET',
        id: `upload_${Date.now()}`,
        name: file.name,
        columns: cols,
        rows,
      });
      setView('diagnosis');
    } catch {
      send({
        type: 'FAIL',
        code: 'E:PARSE',
        message: `Failed to parse uploaded file ${file.name}`,
      });
    }
  };

  const handlePromptSubmit = () => {
    const q = promptText.trim().toLowerCase();
    if (!q) return;
    setPromptText('');
    setShowPrompt(false);

    if (q.includes('撤销') || q.includes('undo')) {
      send({ type: 'UNDO' });
      return;
    }
    const ops: PlannedOperator[] = [];
    if (q.includes('表头') || q.includes('列名')) {
      ops.push({ toolName: 'normalize_headers', args: {}, requiresApproval: false, impactPreview: 'headers' });
    }
    if (q.includes('单位') || q.includes('数值')) {
      ops.push({ toolName: 'extract_numeric_units', args: {}, requiresApproval: false, impactPreview: 'units' });
    }
    if (q.includes('日期')) {
      ops.push({ toolName: 'standardize_dates', args: { deriveYear: false }, requiresApproval: false, impactPreview: 'dates' });
    }
    if (q.includes('重复')) {
      ops.push({ toolName: 'remove_duplicates', args: {}, requiresApproval: true, impactPreview: 'dups' });
    }
    if (q.includes('缺失') || q.includes('填补')) {
      ops.push({ toolName: 'impute_missing', args: { strategy: q.includes('均值') ? 'mean' : 'median' }, requiresApproval: false, impactPreview: 'missing' });
    }
    if (q.includes('异常') || q.includes('离群') || q.includes('iqr')) {
      ops.push({ toolName: 'handle_outliers', args: { method: 'iqr_winsorize' }, requiresApproval: true, impactPreview: 'outliers' });
    }

    if (ops.length > 0) {
      send({ type: 'START', operators: ops });
    } else {
      send({ type: 'START' });
    }
  };

  const downloadBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const initialSnapshot = ctx.history[0];
  const currentSnapshot = ctx.history[ctx.cursor];
  const isBusy =
    stateName === 'planning' ||
    stateName === 'tool_use' ||
    stateName === 'approval_gate' ||
    stateName === 'streaming';

  return (
    <div>
      {/* Minimalist Top Bar: Zero permanent text labels on primary controls */}
      <header className="topbar">
        <div className="brand-mark-wrap">
          <svg width="26" height="26" viewBox="0 0 26 26" fill="none" aria-label="CleanPilot AI 标识">
            <rect width="26" height="26" rx="7" fill="#0B1220" />
            <path d="M7 9.5H19M7 13.5H14.5M7 17.5H12" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
            <circle cx="18" cy="17" r="2.6" fill="var(--accent-brand)" />
          </svg>
        </div>

        {/* Unlabeled Data View Switcher (Icons Only) */}
        <nav className="segmented-cluster" aria-label="数据视图切换">
          <button
            type="button"
            className={`glyph-tab ${view === 'diagnosis' ? 'active' : ''}`}
            onClick={() => setView('diagnosis')}
            aria-label="质量诊断视图（快捷键 1）"
          >
            <Activity size={16} strokeWidth="var(--icon-stroke)" />
          </button>
          <button
            type="button"
            className={`glyph-tab ${view === 'table' ? 'active' : ''}`}
            onClick={() => setView('table')}
            aria-label="数据与变更对比视图（快捷键 2）"
          >
            <Table2 size={16} strokeWidth="var(--icon-stroke)" />
          </button>
          <button
            type="button"
            className={`glyph-tab ${view === 'pipeline' ? 'active' : ''}`}
            onClick={() => setView('pipeline')}
            aria-label="流水线与 Python 脚本视图（快捷键 3）"
          >
            <Code2 size={16} strokeWidth="var(--icon-stroke)" />
          </button>
        </nav>

        {/* Prototype Language A/B Switcher + Utility Controls */}
        <div className="utility-cluster">
          <div className="segmented-cluster" role="group" aria-label="交互视觉语言切换">
            <button
              type="button"
              className={`lang-toggle-pill ${language === 'a' ? 'active' : ''}`}
              onClick={() => setLanguage('a')}
              aria-label="切换至视觉语言 A（空间密度与动效）"
            >
              A
            </button>
            <button
              type="button"
              className={`lang-toggle-pill ${language === 'b' ? 'active' : ''}`}
              onClick={() => setLanguage('b')}
              aria-label="切换至视觉语言 B（语义色与固定工位）"
            >
              B
            </button>
          </div>

          <select
            aria-label="选择数据集"
            className="dataset-select"
            value={ctx.datasetId.startsWith('upload_') ? '__custom__' : ctx.datasetId}
            onChange={(e) => handleSelectDataset(e.target.value)}
          >
            {DEMO_DATASETS.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
            {ctx.datasetId.startsWith('upload_') && (
              <option value="__custom__">{ctx.datasetName}</option>
            )}
            <option value="__upload__">+ CSV / XLSX...</option>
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
            className="icon-btn"
            onClick={() => fileInputRef.current?.click()}
            aria-label="上传本地 CSV 或 Excel 数据集"
          >
            <Upload size={15} strokeWidth="var(--icon-stroke)" />
          </button>

          <button
            type="button"
            className="icon-btn"
            disabled={ctx.cursor <= 0 || isBusy}
            onClick={() => send({ type: 'UNDO' })}
            aria-label="撤销上一步（Ctrl+Z）"
          >
            <Undo2 size={15} strokeWidth="var(--icon-stroke)" />
          </button>

          <button
            type="button"
            className="icon-btn"
            disabled={ctx.cursor >= ctx.history.length - 1 || isBusy}
            onClick={() => send({ type: 'REDO' })}
            aria-label="重做下一步"
          >
            <Redo2 size={15} strokeWidth="var(--icon-stroke)" />
          </button>

          <button
            type="button"
            className={`icon-btn ${ctx.simulateFaultNext ? 'armed' : ''}`}
            onClick={() => send({ type: 'TOGGLE_FAULT_SIM', enabled: !ctx.simulateFaultNext })}
            aria-label="武装下一次执行的模拟故障恢复测试"
          >
            <Bug size={15} strokeWidth="var(--icon-stroke)" />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setShowPrompt((v) => !v);
              setShowPrefs(false);
            }}
            aria-label="展开按需文本指令输入"
          >
            <Terminal size={15} strokeWidth="var(--icon-stroke)" />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setShowPrefs((v) => !v);
              setShowPrompt(false);
            }}
            aria-label="打开开放审美偏好设置"
          >
            <Palette size={15} strokeWidth="var(--icon-stroke)" />
          </button>
        </div>
      </header>

      {/* Optional On-Demand Text Command Input */}
      {showPrompt && (
        <div className="floating-popover" role="dialog" aria-label="文本指令输入">
          <form
            style={{ display: 'flex', gap: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              handlePromptSubmit();
            }}
          >
            <input
              aria-label="输入可选文本清洗指令"
              className="dataset-select"
              style={{ flex: 1, maxWidth: 'none' }}
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder="..."
              autoFocus
            />
            <button type="submit" className="icon-btn" aria-label="发送文本指令">
              <Send size={14} />
            </button>
          </form>
        </div>
      )}

      {/* Open Aesthetic Preference Popover (Left Open for User Choice) */}
      {showPrefs && (
        <div className="floating-popover" role="dialog" aria-label="开放审美选项">
          <div className="swatch-row" role="group" aria-label="品牌色系选择">
            <button
              type="button"
              className={`swatch-btn ${palette === 'cobalt' ? 'selected' : ''}`}
              style={{ background: '#2563eb' }}
              onClick={() => setPalette('cobalt')}
              aria-label="钴蓝色系"
            />
            <button
              type="button"
              className={`swatch-btn ${palette === 'graphite' ? 'selected' : ''}`}
              style={{ background: '#18181b' }}
              onClick={() => setPalette('graphite')}
              aria-label="石墨单色系"
            />
            <button
              type="button"
              className={`swatch-btn ${palette === 'forest' ? 'selected' : ''}`}
              style={{ background: '#0d7377' }}
              onClick={() => setPalette('forest')}
              aria-label="深青色系"
            />
          </div>

          <div className="segmented-cluster" role="group" aria-label="界面空间密度">
            {(['compact', 'default', 'airy'] as const).map((d, i) => (
              <button
                key={d}
                type="button"
                className={`lang-toggle-pill ${density === d ? 'active' : ''}`}
                onClick={() => setDensity(d)}
                aria-label={`密度档位 ${d}`}
              >
                {'▪'.repeat(i + 1)}
              </button>
            ))}
          </div>

          <div className="segmented-cluster" role="group" aria-label="图标线宽风格">
            <button
              type="button"
              className={`lang-toggle-pill ${iconSet === 'geometric' ? 'active' : ''}`}
              onClick={() => setIconSet('geometric')}
              aria-label="几何细线图标"
            >
              1.8px
            </button>
            <button
              type="button"
              className={`lang-toggle-pill ${iconSet === 'technical' ? 'active' : ''}`}
              onClick={() => setIconSet('technical')}
              aria-label="工业粗线图标"
            >
              2.3px
            </button>
          </div>
        </div>
      )}

      <main className="studio-shell">
        {/* Dual-Language Label-Free Agent Control & Status Surface */}
        <AgentControlSurface
          language={language}
          stateName={stateName}
          context={ctx}
          onStart={() => send({ type: 'START' })}
          onApprove={() => send({ type: 'APPROVE' })}
          onSkipGate={() => send({ type: 'SKIP_GATE' })}
          onCancel={() => send({ type: 'CANCEL' })}
          onRetry={() => send({ type: 'RETRY' })}
          onSkipError={() => send({ type: 'SKIP_ERROR' })}
          onRollback={() => send({ type: 'ROLLBACK_SAFE' })}
          onResume={() => send({ type: 'RESUME' })}
          onReset={() => send({ type: 'RESET' })}
        />

        {/* Core Data Workspace Views */}
        {view === 'diagnosis' && (
          <DiagnosisView
            initialSnapshot={initialSnapshot}
            currentSnapshot={currentSnapshot}
            isBusy={isBusy}
            onRunSingleOperator={(op) => send({ type: 'START_SINGLE', operator: op })}
          />
        )}

        {view === 'table' && <TableDiffView snapshot={currentSnapshot} />}

        {view === 'pipeline' && (
          <PipelineCodeView
            datasetName={ctx.datasetName}
            snapshot={currentSnapshot}
            canUndo={ctx.cursor > 0 && !isBusy}
            onUndo={() => send({ type: 'UNDO' })}
            onExportCsv={() =>
              downloadBlob(
                new Blob([exportRowsToCsv(currentSnapshot.columns, currentSnapshot.rows)], {
                  type: 'text/csv;charset=utf-8',
                }),
                `${ctx.datasetId}_cleaned.csv`
              )
            }
            onExportXlsx={() =>
              downloadBlob(
                new Blob([exportRowsToXlsxBuffer(currentSnapshot.columns, currentSnapshot.rows)], {
                  type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                }),
                `${ctx.datasetId}_cleaned.xlsx`
              )
            }
            onExportMd={() =>
              downloadBlob(
                new Blob(
                  [
                    generateCleaningReportMd(
                      ctx.datasetName,
                      initialSnapshot.audit,
                      currentSnapshot.audit,
                      currentSnapshot.steps
                    ),
                  ],
                  { type: 'text/markdown;charset=utf-8' }
                ),
                `${ctx.datasetId}_cleaning_audit.md`
              )
            }
          />
        )}

        {/* Discrete Engineering State Machine & Event Log Toggle */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowInspector((v) => !v)}
            aria-label="展开或收起 XState 状态机与原始事件日志检查器"
          >
            <Code2 size={15} strokeWidth="var(--icon-stroke)" />
          </button>
        </div>

        {showInspector && (
          <InspectorDrawer
            stateName={stateName}
            context={ctx}
            onExportEvents={() =>
              downloadBlob(
                new Blob([JSON.stringify(ctx.events, null, 2)], {
                  type: 'application/json;charset=utf-8',
                }),
                `raw_events_${ctx.sessionId}.json`
              )
            }
          />
        )}
      </main>
    </div>
  );
}

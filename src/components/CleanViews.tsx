import { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import {
  Activity,
  AlertCircle,
  Check,
  Copy,
  Download,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Filter,
  Gauge,
  Layers,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { PlannedOperator } from '../agent/machine';
import {
  parsePureNumber,
  parseUnitOrFormattedNumber,
  suggestNormalizedHeader,
} from '../engine/audit';
import { generatePandasScript } from '../engine/codegen';
import type { HistorySnapshot } from '../engine/types';
import { EChartBox } from './EChartBox';

// ==================== View 1: Quality Diagnosis & Visual Data ====================
export function DiagnosisView(props: {
  initialSnapshot: HistorySnapshot;
  currentSnapshot: HistorySnapshot;
  isBusy: boolean;
  onRunSingleOperator: (op: PlannedOperator) => void;
}) {
  const { initialSnapshot, currentSnapshot, isBusy, onRunSingleOperator } = props;
  const before = initialSnapshot.audit;
  const cur = currentSnapshot.audit;

  const numericCols = useMemo(
    () =>
      cur.columns
        .filter(
          (c) =>
            c.inferredType === 'continuous' ||
            (c.inferredType === 'binary' && c.mean !== undefined)
        )
        .map((c) => c.name),
    [cur.columns]
  );
  const [selectedCol, setSelectedCol] = useState<string>(numericCols[0] ?? '');
  const activeCol = numericCols.includes(selectedCol) ? selectedCol : (numericCols[0] ?? '');
  const scoreDelta = cur.scores.overall - before.scores.overall;

  const barOption: echarts.EChartsCoreOption = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 40, right: 16, top: 18, bottom: 32 },
    xAxis: {
      type: 'category',
      data: ['C1', 'C2', 'C3', 'C4', 'C5'],
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: 100,
    },
    series: [
      {
        type: 'bar',
        barGap: '16%',
        itemStyle: { color: '#cbd5e1', borderRadius: [4, 4, 0, 0] },
        data: [
          before.scores.completeness,
          before.scores.uniqueness,
          before.scores.consistency,
          before.scores.validity,
          before.scores.schemaHygiene,
        ],
      },
      {
        type: 'bar',
        itemStyle: { color: '#0f172a', borderRadius: [4, 4, 0, 0] },
        data: [
          cur.scores.completeness,
          cur.scores.uniqueness,
          cur.scores.consistency,
          cur.scores.validity,
          cur.scores.schemaHygiene,
        ],
      },
    ],
  };

  const distOption: echarts.EChartsCoreOption = useMemo(() => {
    if (!activeCol) return {};
    const extractNums = (rows: typeof currentSnapshot.rows, col: string) => {
      const out: number[] = [];
      for (const r of rows) {
        const n = parsePureNumber(r[col]) ?? parseUnitOrFormattedNumber(r[col]);
        if (n !== null) out.push(n);
      }
      return out;
    };

    const curVals = extractNums(currentSnapshot.rows, activeCol);
    const origCol = initialSnapshot.columns.includes(activeCol)
      ? activeCol
      : initialSnapshot.columns.find((c) => suggestNormalizedHeader(c) === activeCol) ?? activeCol;
    const beforeVals = extractNums(initialSnapshot.rows, origCol);
    const allVals = [...curVals, ...beforeVals];
    if (allVals.length === 0) return {};

    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    const bins = 8;
    const step = Math.max(1e-6, (maxV - minV) / bins);
    const labels: string[] = [];
    const cBefore = new Array<number>(bins).fill(0);
    const cAfter = new Array<number>(bins).fill(0);

    for (let b = 0; b < bins; b++) {
      labels.push(`${(minV + b * step).toFixed(1)}`);
    }
    const fillHist = (arr: number[], target: number[]) => {
      for (const v of arr) {
        let idx = Math.floor((v - minV) / step);
        if (idx >= bins) idx = bins - 1;
        if (idx < 0) idx = 0;
        target[idx]++;
      }
    };
    fillHist(beforeVals, cBefore);
    fillHist(curVals, cAfter);

    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 42, right: 16, top: 18, bottom: 32 },
      xAxis: { type: 'category', data: labels },
      yAxis: { type: 'value' },
      series: [
        {
          type: 'bar',
          itemStyle: { color: '#cbd5e1', borderRadius: [3, 3, 0, 0] },
          data: cBefore,
        },
        {
          type: 'bar',
          itemStyle: { color: '#059669', borderRadius: [3, 3, 0, 0] },
          data: cAfter,
        },
      ],
    };
  }, [activeCol, currentSnapshot.rows, initialSnapshot.columns, initialSnapshot.rows]);

  return (
    <>
      <div className="metrics-strip tabular-nums">
        <div className="metric-card" aria-label={`综合质量评分 ${cur.scores.overall}`}>
          <Gauge size={20} color="var(--accent-brand)" />
          <div>
            <span className="metric-num">{cur.scores.overall}</span>
            {scoreDelta > 0 && <span className="metric-delta">+{scoreDelta}</span>}
          </div>
        </div>
        <div className="metric-card" aria-label={`表格规模 ${cur.rowCount}行 ${cur.columnCount}列`}>
          <Layers size={20} color="var(--ink-secondary)" />
          <span className="metric-num">
            {cur.rowCount}×{cur.columnCount}
          </span>
        </div>
        <div className="metric-card" aria-label={`缺失单元格 ${cur.totalMissingCells}`}>
          <AlertCircle size={20} color={cur.totalMissingCells > 0 ? 'var(--hue-gate)' : 'var(--hue-success)'} />
          <span className="metric-num">{cur.totalMissingCells}</span>
        </div>
        <div className="metric-card" aria-label={`待修复问题 ${cur.issues.length}`}>
          <Activity size={20} color={cur.issues.length > 0 ? 'var(--hue-error)' : 'var(--hue-success)'} />
          <span className="metric-num">{cur.issues.length}</span>
        </div>
      </div>

      <div className="two-col">
        <div className="surface-card" aria-label="五维质量评分对比柱状图">
          <EChartBox option={barOption} height={240} />
        </div>

        <div className="surface-card" aria-label="数值字段清洗前后分布图">
          <div className="card-toolbar">
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', fontWeight: 700 }}>
              {activeCol || '—'}
            </span>
            {numericCols.length > 0 && (
              <select
                aria-label="选择数值字段"
                className="dataset-select"
                style={{ height: 30, maxWidth: 150 }}
                value={activeCol}
                onChange={(e) => setSelectedCol(e.target.value)}
              >
                {numericCols.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            )}
          </div>
          {numericCols.length > 0 && <EChartBox option={distOption} height={200} />}
        </div>
      </div>

      {cur.issues.length > 0 && (
        <div className="surface-card" aria-label="检测到的待修复问题列表">
          {cur.issues.map((issue) => (
            <div key={issue.id} className="issue-row">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span className={`severity-pip ${issue.severity}`} />
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.82rem', fontWeight: 600 }}>
                  {issue.affectedColumns.slice(0, 3).join(', ')}
                  {issue.affectedColumns.length > 3 ? ` +${issue.affectedColumns.length - 3}` : ''}
                </span>
                <span className="tabular-nums" style={{ color: 'var(--ink-secondary)', fontFamily: 'var(--font-mono)', fontSize: '0.8rem' }}>
                  ({issue.affectedCount})
                </span>
              </div>
              <button
                type="button"
                className="icon-btn"
                disabled={isBusy}
                aria-label={`修复 ${issue.recommendedTool}`}
                onClick={() =>
                  onRunSingleOperator({
                    toolName: issue.recommendedTool,
                    args: issue.defaultArgs,
                    requiresApproval: ['remove_duplicates', 'drop_redundant_columns', 'handle_outliers'].includes(
                      issue.recommendedTool
                    ),
                    impactPreview: `${issue.affectedCount}`,
                  })
                }
              >
                <Wrench size={15} />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ==================== View 2: Interactive Diff Table ====================
export function TableDiffView(props: { snapshot: HistorySnapshot }) {
  const { snapshot } = props;
  const [filterMode, setFilterMode] = useState<'all' | 'changed' | 'missing'>('all');
  const [colSearch, setColSearch] = useState<string>('');
  const modSet = useMemo(() => new Set(snapshot.modifiedRowIndices), [snapshot.modifiedRowIndices]);

  const visibleCols = useMemo(() => {
    const kw = colSearch.trim().toLowerCase();
    const list = kw ? snapshot.columns.filter((c) => c.toLowerCase().includes(kw)) : snapshot.columns;
    return list.slice(0, 18);
  }, [colSearch, snapshot.columns]);

  const filteredRowIndices = useMemo(() => {
    const indices: number[] = [];
    for (let i = 0; i < snapshot.rows.length; i++) {
      if (filterMode === 'changed' && !modSet.has(i)) continue;
      if (filterMode === 'missing') {
        const hasMiss = snapshot.columns.some((c) => {
          const v = snapshot.rows[i][c];
          return v === null || v === undefined || String(v).trim() === '';
        });
        if (!hasMiss) continue;
      }
      indices.push(i);
    }
    return indices;
  }, [filterMode, modSet, snapshot.columns, snapshot.rows]);

  return (
    <div className="surface-card">
      <div className="card-toolbar">
        <div className="segmented-cluster" role="tablist" aria-label="表格行过滤">
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'all'}
            aria-label={`显示全部 ${snapshot.rows.length} 行`}
            className={`lang-toggle-pill ${filterMode === 'all' ? 'active' : ''}`}
            onClick={() => setFilterMode('all')}
          >
            {snapshot.rows.length}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'changed'}
            aria-label={`仅看变更行 ${snapshot.modifiedRowIndices.length} 行`}
            className={`lang-toggle-pill ${filterMode === 'changed' ? 'active' : ''}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => setFilterMode('changed')}
          >
            <Sparkles size={12} /> {snapshot.modifiedRowIndices.length}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'missing'}
            aria-label="仅看含缺失值行"
            className={`lang-toggle-pill ${filterMode === 'missing' ? 'active' : ''}`}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
            onClick={() => setFilterMode('missing')}
          >
            <Filter size={12} /> ∅
          </button>
        </div>

        <input
          aria-label="搜索列名"
          className="dataset-select"
          style={{ width: 170 }}
          value={colSearch}
          onChange={(e) => setColSearch(e.target.value)}
          placeholder="col..."
        />
      </div>

      <div className="table-scroll" style={{ maxHeight: '62vh' }}>
        <table className="clean-table tabular-nums">
          <thead>
            <tr>
              <th>#</th>
              {visibleCols.map((col) => (
                <th key={col}>{col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredRowIndices.slice(0, 80).map((rowIdx) => {
              const row = snapshot.rows[rowIdx];
              return (
                <tr key={rowIdx}>
                  <td style={{ color: 'var(--ink-muted)' }}>{rowIdx + 1}</td>
                  {visibleCols.map((col) => {
                    const diff = snapshot.cellDiffMap[`${rowIdx}::${col}`];
                    const val = row[col];
                    const isNull = val === null || val === undefined || String(val).trim() === '';
                    if (diff) {
                      return (
                        <td key={col} className="cell-diff">
                          <span className="cell-diff-old">{diff.before}</span>
                          <span>→ {diff.after}</span>
                        </td>
                      );
                    }
                    if (isNull) {
                      return (
                        <td key={col} className="cell-null">
                          NULL
                        </td>
                      );
                    }
                    return <td key={col}>{String(val)}</td>;
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ==================== View 3: Pipeline & Python Code ====================
export function PipelineCodeView(props: {
  datasetName: string;
  snapshot: HistorySnapshot;
  canUndo: boolean;
  onUndo: () => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportMd: () => void;
}) {
  const { datasetName, snapshot, canUndo, onUndo, onExportCsv, onExportXlsx, onExportMd } = props;
  const [copied, setCopied] = useState(false);
  const pyCode = useMemo(
    () => generatePandasScript(datasetName, snapshot.steps),
    [datasetName, snapshot.steps]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pyCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  const downloadPy = () => {
    const blob = new Blob([pyCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'cleanpilot_pipeline.py';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="two-col">
      <div className="surface-card">
        <div className="card-toolbar">
          <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
            {snapshot.steps.length}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="icon-btn"
              disabled={!canUndo}
              onClick={onUndo}
              aria-label="撤销上一步清洗"
            >
              <RotateCcw size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onExportCsv}
              aria-label="导出清洗后 CSV 文件"
            >
              <Download size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onExportXlsx}
              aria-label="导出清洗后 Excel 文件"
            >
              <FileSpreadsheet size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={onExportMd}
              aria-label="导出清洗审计 Markdown 报告"
            >
              <FileText size={14} />
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {snapshot.steps.map((st, idx) => (
            <div
              key={st.id}
              style={{
                padding: '9px 11px',
                borderRadius: 8,
                border: '1px solid var(--border-hairline)',
                background: 'var(--surface-canvas)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', fontWeight: 600 }}>
                {idx + 1}. {st.toolName}
              </span>
              <span className="tabular-nums" style={{ fontFamily: 'var(--font-mono)', fontSize: '0.78rem', color: 'var(--hue-success)' }}>
                {st.cellsChanged > 0 ? `~${st.cellsChanged}` : ''}
                {st.rowsRemoved > 0 ? ` -${st.rowsRemoved}r` : ''}
                {st.colsRemoved > 0 ? ` -${st.colsRemoved}c` : ''}
                {st.colsRenamed > 0 ? ` ✎${st.colsRenamed}` : ''}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="surface-card">
        <div className="card-toolbar">
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.8rem', fontWeight: 700 }}>
            .py
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void handleCopy()}
              aria-label="复制 Python 脚本"
            >
              {copied ? <Check size={14} color="var(--hue-success)" /> : <Copy size={14} />}
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={downloadPy}
              aria-label="下载 Python 脚本文件"
            >
              <FileCode2 size={14} />
            </button>
          </div>
        </div>
        <pre className="code-panel">{pyCode}</pre>
      </div>
    </div>
  );
}

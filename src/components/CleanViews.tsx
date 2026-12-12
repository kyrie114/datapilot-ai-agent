import { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  RotateCcw,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  parsePureNumber,
  parseUnitOrFormattedNumber,
  suggestNormalizedHeader,
} from '../engine/audit';
import { generatePandasScript } from '../engine/codegen';
import type { HistorySnapshot } from '../engine/types';
import { EChartBox } from './EChartBox';

// ==================== View 1: Quality Diagnosis ====================
export function DiagnosisView(props: {
  datasetName: string;
  initialSnapshot: HistorySnapshot;
  currentSnapshot: HistorySnapshot;
  onRunIssueFix: (toolName: string, args: Record<string, unknown>) => void;
  onRunSmartClean: () => void;
}) {
  const { datasetName, initialSnapshot, currentSnapshot, onRunIssueFix, onRunSmartClean } = props;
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

  const radarBarOption: echarts.EChartsCoreOption = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { bottom: 2, data: ['清洗前', '当前状态'] },
    grid: { left: 48, right: 20, top: 20, bottom: 64 },
    xAxis: {
      type: 'category',
      data: ['完整性', '唯一性', '一致性', '有效性', '规范性'],
    },
    yAxis: {
      type: 'value',
      name: '质量评分',
      nameLocation: 'middle',
      nameGap: 34,
      min: 0,
      max: 100,
    },
    series: [
      {
        name: '清洗前',
        type: 'bar',
        barGap: '18%',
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
        name: '当前状态',
        type: 'bar',
        itemStyle: { color: '#2563eb', borderRadius: [4, 4, 0, 0] },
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

  // Column distribution before vs after (or defect breakdown if no continuous column selected)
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
    // Find matching column name in initialSnapshot if renamed
    const origCol =
      initialSnapshot.columns.includes(activeCol)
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
      const lo = minV + b * step;
      labels.push(`${lo.toFixed(1)}`);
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
      legend: { bottom: 2, data: ['清洗前分布', '当前分布'] },
      grid: { left: 48, right: 20, top: 20, bottom: 64 },
      xAxis: {
        type: 'category',
        name: `${activeCol} 区间下界`,
        nameLocation: 'middle',
        nameGap: 24,
        data: labels,
      },
      yAxis: {
        type: 'value',
        name: '样本数',
        nameLocation: 'middle',
        nameGap: 34,
      },
      series: [
        {
          name: '清洗前分布',
          type: 'bar',
          itemStyle: { color: '#d1d5db', borderRadius: [3, 3, 0, 0] },
          data: cBefore,
        },
        {
          name: '当前分布',
          type: 'bar',
          itemStyle: { color: '#059669', borderRadius: [3, 3, 0, 0] },
          data: cAfter,
        },
      ],
    };
  }, [activeCol, currentSnapshot.rows, initialSnapshot.columns, initialSnapshot.rows]);

  return (
    <>
      <div className="stage-top">
        <div>
          <h2>数据质量诊断中心</h2>
          <p className="stage-desc">
            当前数据集：{datasetName}（{cur.rowCount} 行 × {cur.columnCount} 列，已执行 {currentSnapshot.steps.length} 步清洗）
          </p>
        </div>
        {cur.issues.length > 0 && (
          <button type="button" className="btn-primary" onClick={onRunSmartClean}>
            <Sparkles size={14} /> 一键修复全部 {cur.issues.length} 类问题
          </button>
        )}
      </div>

      <div className="metrics-grid tabular-nums">
        <div className="metric-tile">
          <div className="metric-label">综合质量评分</div>
          <div className="metric-val">
            {cur.scores.overall} / 100
            {scoreDelta > 0 && <span className="metric-delta">+{scoreDelta}</span>}
          </div>
          <div className="metric-sub">原始评分 {before.scores.overall}</div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">缺失单元格（含伪缺失）</div>
          <div className="metric-val">{cur.totalMissingCells}</div>
          <div className="metric-sub">
            真缺失 {cur.trueMissingCells} · 伪缺失 {cur.pseudoMissingCells}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">格式与单位污染</div>
          <div className="metric-val">
            {cur.unitPollutedCells + cur.mixedDateCells + cur.whitespaceOrCaseCells}
          </div>
          <div className="metric-sub">
            单位 {cur.unitPollutedCells} · 日期 {cur.mixedDateCells} · 文本 {cur.whitespaceOrCaseCells}
          </div>
        </div>
        <div className="metric-tile">
          <div className="metric-label">重复行与离群异常</div>
          <div className="metric-val">{cur.duplicateRowCount + cur.outlierCells}</div>
          <div className="metric-sub">
            重复行 {cur.duplicateRowCount} · IQR离群 {cur.outlierCells}
          </div>
        </div>
      </div>

      <div className="two-col">
        <div className="surface-card">
          <div className="card-head">
            <h3>五维数据质量评估（清洗前 vs 当前）</h3>
          </div>
          <EChartBox option={radarBarOption} height={290} />
        </div>

        <div className="surface-card">
          <div className="card-head">
            <h3>数值字段清洗前后分布对比</h3>
            {numericCols.length > 0 && (
              <select
                aria-label="选择分布对比列"
                className="select-modern"
                style={{ height: 30, maxWidth: 160 }}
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
          {numericCols.length > 0 ? (
            <EChartBox option={distOption} height={290} />
          ) : (
            <p style={{ color: 'var(--text-secondary)' }}>暂无连续数值列可展示分布。</p>
          )}
        </div>
      </div>

      <div className="surface-card">
        <div className="card-head">
          <h3>可执行质量缺陷清单（{cur.issues.length} 项待处理）</h3>
        </div>
        {cur.issues.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--semantic-emerald)', fontWeight: 600 }}>
            全表已完成清洗与校验，5 维质量评分达到 {cur.scores.overall}/100，可直接导出规范数据或 Python 脚本。
          </p>
        ) : (
          <div className="issue-list">
            {cur.issues.map((issue) => (
              <div key={issue.id} className="issue-row">
                <div className="issue-meta">
                  <div className="issue-title">
                    <span className={`severity-dot ${issue.severity}`} />
                    <span>{issue.title}</span>
                  </div>
                  <div className="issue-desc">{issue.description}</div>
                </div>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => onRunIssueFix(issue.recommendedTool, issue.defaultArgs)}
                >
                  <Wrench size={13} /> 修复
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// ==================== View 2: Interactive Table & Cell Diff ====================
export function TableDiffView(props: { snapshot: HistorySnapshot }) {
  const { snapshot } = props;
  const [filterMode, setFilterMode] = useState<'all' | 'changed' | 'missing'>('all');
  const [colSearch, setColSearch] = useState<string>('');

  const modSet = useMemo(() => new Set(snapshot.modifiedRowIndices), [snapshot.modifiedRowIndices]);

  const visibleCols = useMemo(() => {
    const kw = colSearch.trim().toLowerCase();
    const list = kw
      ? snapshot.columns.filter((c) => c.toLowerCase().includes(kw))
      : snapshot.columns;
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

  const colTypeMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const ca of snapshot.audit.columns) m.set(ca.name, ca.inferredType);
    return m;
  }, [snapshot.audit.columns]);

  return (
    <>
      <div className="stage-top">
        <div>
          <h2>数据预览与细胞级变更对照</h2>
          <p className="stage-desc">
            绿色高亮单元格展示「原值 → 清洗后新值」精确对照，琥珀高亮标注仍缺失单元格
          </p>
        </div>
      </div>

      <div className="surface-card">
        <div className="table-toolbar" style={{ marginBottom: 12 }}>
          <div className="segmented-nav">
            <button
              type="button"
              className={`nav-tab ${filterMode === 'all' ? 'active' : ''}`}
              onClick={() => setFilterMode('all')}
            >
              全部样本 ({snapshot.rows.length})
            </button>
            <button
              type="button"
              className={`nav-tab ${filterMode === 'changed' ? 'active' : ''}`}
              onClick={() => setFilterMode('changed')}
            >
              仅看变更行 ({snapshot.modifiedRowIndices.length})
            </button>
            <button
              type="button"
              className={`nav-tab ${filterMode === 'missing' ? 'active' : ''}`}
              onClick={() => setFilterMode('missing')}
            >
              仅看缺失行
            </button>
          </div>

          <input
            className="field-input"
            style={{ width: 210, height: 32 }}
            value={colSearch}
            onChange={(e) => setColSearch(e.target.value)}
            placeholder="筛选列名（前18列预览）..."
          />
        </div>

        <div className="table-scroll" style={{ maxHeight: '62vh' }}>
          <table className="clean-table tabular-nums">
            <thead>
              <tr>
                <th>#</th>
                {visibleCols.map((col) => (
                  <th key={col}>
                    {col}{' '}
                    <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>
                      ({colTypeMap.get(col) ?? 'col'})
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredRowIndices.slice(0, 80).map((rowIdx) => {
                const row = snapshot.rows[rowIdx];
                return (
                  <tr key={rowIdx}>
                    <td style={{ color: 'var(--text-muted)' }}>{rowIdx + 1}</td>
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
        <p style={{ margin: '10px 0 0', fontSize: 'var(--text-sm)', color: 'var(--text-muted)' }}>
          当前显示 {Math.min(80, filteredRowIndices.length)} / {filteredRowIndices.length} 行（共 {snapshot.columns.length} 列）。
        </p>
      </div>
    </>
  );
}

// ==================== View 3: Pipeline & Exportable Python Code ====================
export function PipelineCodeView(props: {
  datasetName: string;
  snapshot: HistorySnapshot;
  canUndo: boolean;
  onUndo: () => void;
  onReset: () => void;
  onExportCsv: () => void;
  onExportXlsx: () => void;
  onExportMd: () => void;
}) {
  const {
    datasetName,
    snapshot,
    canUndo,
    onUndo,
    onReset,
    onExportCsv,
    onExportXlsx,
    onExportMd,
  } = props;
  const [copied, setCopied] = useState(false);
  const pyCode = useMemo(
    () => generatePandasScript(datasetName, snapshot.steps),
    [datasetName, snapshot.steps]
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pyCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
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
    <>
      <div className="stage-top">
        <div>
          <h2>可逆清洗流水线与 Python 脚本导出</h2>
          <p className="stage-desc">
            每一步操作均可回退，并实时同步生成等价的可复现 Python pandas 脚本
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn-ghost" onClick={onExportCsv}>
            <Download size={14} /> 导出 CSV
          </button>
          <button type="button" className="btn-ghost" onClick={onExportXlsx}>
            <Download size={14} /> 导出 Excel (.xlsx)
          </button>
          <button type="button" className="btn-primary" onClick={onExportMd}>
            <Download size={14} /> 导出审计报告 (.md)
          </button>
        </div>
      </div>

      <div className="two-col">
        <div className="surface-card">
          <div className="card-head">
            <h3>清洗步骤时间线 ({snapshot.steps.length} 步)</h3>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn-ghost" disabled={!canUndo} onClick={onUndo}>
                <RotateCcw size={13} /> 撤销上一步
              </button>
              <button type="button" className="btn-ghost" disabled={!canUndo} onClick={onReset}>
                还原原始数据
              </button>
            </div>
          </div>

          {snapshot.steps.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
              尚未执行任何清洗步骤。点击右上角「一键智能清洗」或使用左侧智能体开始。
            </p>
          ) : (
            <div className="timeline-list">
              {snapshot.steps.map((st, idx) => (
                <div key={st.id} className="timeline-item">
                  <div className="timeline-title">
                    <span>
                      {idx + 1}. {st.title}
                    </span>
                    <span style={{ fontSize: 'var(--text-sm)', color: 'var(--text-muted)', fontWeight: 400 }}>
                      {st.timestamp}
                    </span>
                  </div>
                  <div style={{ fontSize: 'var(--text-sm)', color: 'var(--text-secondary)', marginTop: 4 }}>
                    {st.summary}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="surface-card">
          <div className="card-head">
            <h3>等价 Python (pandas) 清洗代码</h3>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="btn-ghost" onClick={() => void handleCopy()}>
                {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? '已复制' : '复制代码'}
              </button>
              <button type="button" className="btn-ghost" onClick={downloadPy}>
                <FileCode2 size={13} /> 下载 .py
              </button>
            </div>
          </div>
          <pre className="code-panel">{pyCode}</pre>
        </div>
      </div>
    </>
  );
}

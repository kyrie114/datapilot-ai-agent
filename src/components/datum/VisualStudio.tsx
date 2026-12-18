import type * as echarts from 'echarts';
import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import type { DatumSnapshotEngine } from '../../datum/snapshotEngine';
import type {
  AgentConfig,
  MetaBundle,
  PlanStep,
} from '../../datum/types';
import { EChartBox } from './EChartBox';

export type StudioTab = 'viz' | 'diff';

interface VisualStudioProps {
  engine: DatumSnapshotEngine;
  meta: MetaBundle;
  config: AgentConfig;
  planSteps: PlanStep[];
  checkedStepIds: Set<string>;
  executedStepMap: Record<string, { ver: string; changedCells: number; error?: string }>;
  activeStepId: string | null;
  isRunning: boolean;
  studioTab: StudioTab;
  selectedNumCol: string;
  selectedCatCol: string;
  onChangeTab: (t: StudioTab) => void;
  onSelectNumCol: (col: string) => void;
  onSelectCatCol: (col: string) => void;
  onToggleStep: (stepId: string) => void;
  onRunAllSteps: () => void;
  onRunNextStep: () => void;
  onResetV0: () => void;
  onSelectSnapshot: (ver: string) => void;
  onToast: (msg: string) => void;
}

function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Number.isInteger(n)) return String(n);
  return Math.abs(n) >= 100 ? n.toFixed(1) : Number(n.toFixed(2)).toString();
}

function shortLabel(s: string, maxLen = 14): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1) + '…';
}

function shortStepTitle(title: string): string {
  return title.split(/[（(]/)[0].trim();
}

function downloadBlob(filename: string, content: BlobPart, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function VisualStudio({
  engine,
  meta,
  config,
  planSteps,
  checkedStepIds,
  executedStepMap,
  activeStepId,
  isRunning,
  studioTab,
  selectedNumCol,
  selectedCatCol,
  onChangeTab,
  onSelectNumCol,
  onSelectCatCol,
  onToggleStep,
  onRunAllSteps,
  onRunNextStep,
  onResetV0,
  onSelectSnapshot,
  onToast,
}: VisualStudioProps) {
  const [card4Mode, setCard4Mode] = useState<'outlier' | 'category'>('outlier');
  const [colQuery, setColQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | 'continuous' | 'binary' | 'changed_cols'>('all');
  const [diffPage, setDiffPage] = useState(0);

  const curVer = meta.snapshots[meta.currentIdx]?.ver || 'v0';
  const curDecisionCount = meta.decisionCount;

  const dash = useMemo(() => {
    return engine.getVisualDashboard(selectedNumCol, selectedCatCol, config.guardrails.skewThreshold);
  }, [engine, meta.currentIdx, curDecisionCount, selectedNumCol, selectedCatCol, config.guardrails.skewThreshold]);

  const diffData = useMemo(() => {
    if (studioTab !== 'diff') return null;
    return engine.getDiffPage(diffPage, 40, colQuery, onlyChanged, roleFilter);
  }, [engine, studioTab, diffPage, colQuery, onlyChanged, roleFilter, meta.currentIdx, curDecisionCount]);

  // 图 1: 特征缺失值演变 / 特征基数分布
  const chart1Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash) return {};
    if (dash.missingByCol.length > 0) {
      const items = [...dash.missingByCol].reverse();
      return {
        animationDuration: 340,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { top: 0, right: 4, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#4B5260' } },
        grid: { left: 8, right: 18, top: 30, bottom: 8, containLabel: true },
        xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
        yAxis: {
          type: 'category',
          data: items.map((i) => i.col),
          axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 15) },
          axisLine: { lineStyle: { color: '#E2E5EA' } },
        },
        series: [
          {
            name: '原始快照 (v0)',
            type: 'bar',
            barMaxWidth: 12,
            itemStyle: { color: '#94A3B8', borderRadius: [0, 3, 3, 0] },
            data: items.map((i) => i.missingBefore),
          },
          {
            name: `当前 (${dash.currentVer})`,
            type: 'bar',
            barMaxWidth: 12,
            itemStyle: { color: '#0047FF', borderRadius: [0, 3, 3, 0] },
            data: items.map((i) => i.missingNow),
          },
        ],
      };
    }

    const cards = [...dash.cardinalityByCol].reverse();
    return {
      animationDuration: 340,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, right: 4, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#4B5260' } },
      grid: { left: 8, right: 18, top: 30, bottom: 8, containLabel: true },
      xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
      yAxis: {
        type: 'category',
        data: cards.map((i) => i.col),
        axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 15) },
        axisLine: { lineStyle: { color: '#E2E5EA' } },
      },
      series: [
        {
          name: '唯一取值基数',
          type: 'bar',
          barMaxWidth: 13,
          itemStyle: { color: '#0047FF', borderRadius: [0, 3, 3, 0] },
          data: cards.map((i) => i.uniqueCount),
        },
      ],
    };
  }, [dash]);

  // 图 2: Pearson 相关系数矩阵热力图
  const chart2Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash) return {};
    if (dash.correlation.labels.length >= 2) {
      const labels = dash.correlation.labels;
      const showValText = labels.length <= 7;
      return {
        animationDuration: 300,
        tooltip: {
          position: 'top',
          formatter: (params: unknown) => {
            const p = params as { data?: [number, number, number] };
            if (!p.data) return '';
            const [xi, yi, val] = p.data;
            return `${labels[xi]} × ${labels[yi]}<br/>Pearson r = <b>${val}</b>`;
          },
        },
        grid: { left: 8, right: 44, top: 10, bottom: 8, containLabel: true },
        xAxis: {
          type: 'category',
          data: labels,
          splitArea: { show: true },
          axisLabel: {
            fontSize: 10.5,
            color: '#4B5260',
            rotate: 30,
            formatter: (v: string) => shortLabel(v, 10),
          },
          axisLine: { lineStyle: { color: '#E2E5EA' } },
        },
        yAxis: {
          type: 'category',
          data: labels,
          splitArea: { show: true },
          axisLabel: { fontSize: 10.5, color: '#111318', formatter: (v: string) => shortLabel(v, 11) },
          axisLine: { lineStyle: { color: '#E2E5EA' } },
        },
        visualMap: {
          min: -1,
          max: 1,
          calculable: false,
          orient: 'vertical',
          right: 2,
          top: 'center',
          itemWidth: 10,
          itemHeight: 130,
          textStyle: { fontSize: 10, color: '#6E7685' },
          inRange: { color: ['#1D4ED8', '#EEF2FF', '#F8FAFC', '#FEE2E2', '#DC2626'] },
        },
        series: [
          {
            name: 'Pearson r',
            type: 'heatmap',
            data: dash.correlation.pairs,
            label: {
              show: showValText,
              fontSize: 10,
              color: '#111318',
            },
            emphasis: {
              itemStyle: { shadowBlur: 6, shadowColor: 'rgba(0,0,0,0.2)' },
            },
          },
        ],
      };
    }

    const numCnt = dash.numericCols.length;
    const catCnt = Math.max(0, dash.kpis.colsNow - numCnt);
    return {
      tooltip: { trigger: 'item' },
      series: [
        {
          type: 'pie',
          radius: ['46%', '72%'],
          label: { fontSize: 12, color: '#111318' },
          data: [
            { name: '连续数值特征', value: numCnt, itemStyle: { color: '#0047FF' } },
            { name: '离散类别特征', value: catCnt, itemStyle: { color: '#94A3B8' } },
          ],
        },
      ],
    };
  }, [dash]);

  // 图 3: 单变量分布对比
  const chart3Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash || dash.distCompare.labels.length === 0) return {};
    return {
      animationDuration: 340,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, right: 4, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#4B5260' } },
      grid: { left: 8, right: 12, top: 30, bottom: 10, containLabel: true },
      xAxis: {
        type: 'category',
        data: dash.distCompare.labels,
        axisLabel: { fontSize: 10.5, color: '#6E7685', rotate: 22 },
        axisLine: { lineStyle: { color: '#E2E5EA' } },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: '#EEF0F3' } },
        axisLabel: { fontSize: 11, color: '#6E7685' },
      },
      series: [
        {
          name: '原始快照 (v0)',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#94A3B8', borderRadius: [3, 3, 0, 0] },
          data: dash.distCompare.beforeCounts,
        },
        {
          name: `当前 (${dash.currentVer})`,
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#0047FF', borderRadius: [3, 3, 0, 0] },
          data: dash.distCompare.afterCounts,
        },
      ],
    };
  }, [dash]);

  // 图 4: IQR 离群观测散点 / 离散特征频数分布
  const activeCard4Mode = card4Mode === 'outlier' && (!dash || dash.numericCols.length === 0) ? 'category' : card4Mode;
  const chart4Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash) return {};
    if (activeCard4Mode === 'outlier' && dash.numericCols.length > 0) {
      const sc = dash.outlierScatter;
      const lines: Array<{ yAxis: number; name: string; lineStyle?: { color?: string; type?: 'dashed' | 'solid' } }> = [];
      if (Number.isFinite(sc.median)) {
        lines.push({ yAxis: sc.median, name: '中位数', lineStyle: { color: '#0047FF', type: 'dashed' } });
      }
      if (Number.isFinite(sc.upperFence) && sc.outlierPoints.length > 0) {
        lines.push({ yAxis: sc.upperFence, name: 'IQR 上边界', lineStyle: { color: '#DC2626', type: 'dashed' } });
      }
      return {
        animationDuration: 340,
        tooltip: {
          trigger: 'item',
          formatter: (params: unknown) => {
            const p = params as { seriesName?: string; data?: [number, number] };
            if (!p.data) return '';
            return `${p.seriesName}<br/>观测索引 #${p.data[0]} : <b>${fmtNum(p.data[1])}</b>`;
          },
        },
        legend: { top: 0, right: 4, itemWidth: 9, itemHeight: 9, textStyle: { fontSize: 11, color: '#4B5260' } },
        grid: { left: 8, right: 16, top: 30, bottom: 10, containLabel: true },
        xAxis: {
          type: 'value',
          name: '样本索引',
          nameTextStyle: { fontSize: 10.5, color: '#6E7685' },
          splitLine: { lineStyle: { color: '#F1F3F6' } },
          axisLabel: { fontSize: 10.5, color: '#6E7685' },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: '#EEF0F3' } },
          axisLabel: { fontSize: 11, color: '#6E7685' },
        },
        series: [
          {
            name: '正常观测值',
            type: 'scatter',
            symbolSize: 6,
            itemStyle: { color: 'rgba(0, 71, 255, 0.58)' },
            data: sc.normalPoints,
            markLine: lines.length > 0 ? { symbol: 'none', label: { fontSize: 10, position: 'insideEndTop' }, data: lines } : undefined,
          },
          {
            name: 'IQR 离群观测',
            type: 'scatter',
            symbolSize: 8,
            itemStyle: { color: '#E53935' },
            data: sc.outlierPoints,
          },
        ],
      };
    }

    const cats = [...dash.categoryBars].reverse();
    return {
      animationDuration: 340,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 8, right: 20, top: 14, bottom: 8, containLabel: true },
      xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
      yAxis: {
        type: 'category',
        data: cats.map((c) => c.label),
        axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 14) },
      },
      series: [
        {
          name: '样本频数',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#0F1115', borderRadius: [0, 3, 3, 0] },
          data: cats.map((c) => c.count),
        },
      ],
    };
  }, [dash, activeCard4Mode]);

  const buildCleanedCsvString = () => {
    const rec = engine.getCurrentRecords();
    const esc = (v: unknown) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [rec.columns.map(esc).join(','), ...rec.rows.map((r) => r.map(esc).join(','))].join('\n');
  };

  const handleExportCsv = () => {
    const csv = buildCleanedCsvString();
    const base = meta.filename.replace(/\.[^.]+$/, '');
    const outName = meta.splitMode === 'full_table' ? `${base}_cleaned_dataset.csv` : `${base}_cleaned.csv`;
    downloadBlob(outName, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    onToast(`已导出 ${outName}`);
  };

  const handleExportXlsx = () => {
    const rec = engine.getCurrentRecords();
    const ws = XLSX.utils.aoa_to_sheet([rec.columns, ...rec.rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'cleaned');
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const base = meta.filename.replace(/\.[^.]+$/, '');
    downloadBlob(`${base}_cleaned.xlsx`, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    onToast(`已导出 ${base}_cleaned.xlsx`);
  };

  const handleExportReport = () => {
    const base = meta.filename.replace(/\.[^.]+$/, '');
    const txtReport = engine.buildPlainTextReport(config.strategy);
    downloadBlob(`${base}_report.txt`, txtReport, 'text/plain;charset=utf-8');
    onToast(`已导出 ${base}_report.txt`);
  };

  const handleExportScript = () => {
    const script = engine.buildReproducibleScript(config.strategy);
    downloadBlob('preprocess_pipeline.py', script, 'text/x-python;charset=utf-8');
    onToast('已导出 preprocess_pipeline.py');
  };

  const pendingCheckedCount = planSteps.filter((s) => checkedStepIds.has(s.id) && !executedStepMap[s.id]).length;
  const executedCount = Object.keys(executedStepMap).length;

  return (
    <div className="visual-studio">
      {/* 1. 显式预处理流水线 */}
      <section className="pipeline-strip" aria-label="预处理流水线阶段控制">
        <div className="studio-container pipeline-inner">
          <div className="pipeline-steps">
            <button
              type="button"
              className={`pipe-node pipe-node--v0 ${curVer === 'v0' ? 'viewing' : ''}`}
              onClick={() => onSelectSnapshot('v0')}
              title="查看原始数据快照 (v0)"
            >
              <div className="pipe-node-top">
                <span className="pipe-ver mono">v0</span>
                <span className="pipe-badge mono">{meta.snapshots[0]?.shape[0]}×{meta.snapshots[0]?.shape[1]}</span>
              </div>
              <div className="pipe-name">原始数据快照</div>
            </button>

            {planSteps.map((st, idx) => {
              const execInfo = executedStepMap[st.id];
              const isChecked = checkedStepIds.has(st.id);
              const isRunningStep = activeStepId === st.id;
              const isViewing = Boolean(execInfo && execInfo.ver === curVer);
              return (
                <div key={st.id} className="pipe-arrow-wrap">
                  <span className="pipe-arrow" aria-hidden="true">→</span>
                  <div
                    className={`pipe-node ${execInfo ? 'done' : ''} ${isRunningStep ? 'running' : ''} ${isViewing ? 'viewing' : ''} ${!isChecked && !execInfo ? 'skipped' : ''}`}
                  >
                    <div className="pipe-node-top">
                      <label className="pipe-check-wrap" title="纳入或跳过当前阶段">
                        <input
                          type="checkbox"
                          disabled={Boolean(execInfo) || isRunning}
                          checked={isChecked}
                          onChange={() => onToggleStep(st.id)}
                        />
                        <span className="mono">Stage {idx + 1}</span>
                      </label>
                      {execInfo ? (
                        <button
                          type="button"
                          className="pipe-ver-btn mono"
                          onClick={() => onSelectSnapshot(execInfo.ver)}
                          title={`回溯至快照 ${execInfo.ver}`}
                        >
                          {execInfo.ver} ✓
                        </button>
                      ) : (
                        <span className="pipe-badge">{isRunningStep ? '执行中…' : isChecked ? '待执行' : '已跳过'}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="pipe-name-btn"
                      disabled={!execInfo}
                      onClick={() => execInfo && onSelectSnapshot(execInfo.ver)}
                    >
                      {shortStepTitle(st.title)}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pipeline-controls">
            <button
              type="button"
              className="btn-signal"
              disabled={isRunning || pendingCheckedCount === 0}
              onClick={onRunAllSteps}
            >
              {isRunning ? '正在执行…' : pendingCheckedCount > 0 ? '顺序执行全部阶段' : '流水线已完成'}
            </button>
            <button
              type="button"
              className="btn-quiet"
              disabled={isRunning || pendingCheckedCount === 0}
              onClick={onRunNextStep}
            >
              执行下一阶段 →
            </button>
            <button
              type="button"
              className="btn-quiet"
              disabled={isRunning || executedCount === 0}
              onClick={onResetV0}
            >
              回退至 v0
            </button>
          </div>
        </div>
      </section>

      {/* 2. 双视图切换与产物导出栏 */}
      <div className="studio-bar">
        <div className="studio-container studio-bar-inner">
          <div className="artifact-segmented" role="tablist" aria-label="工作区核心视图">
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'viz'}
              className={`artifact-tab ${studioTab === 'viz' ? 'active' : ''}`}
              onClick={() => onChangeTab('viz')}
            >
              数据可视化
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'diff'}
              className={`artifact-tab ${studioTab === 'diff' ? 'active' : ''}`}
              onClick={() => onChangeTab('diff')}
            >
              数据对照表 (Diff)
            </button>
          </div>

          <div className="studio-export-row">
            <button type="button" className="btn-quiet" onClick={handleExportCsv}>
              导出 CSV
            </button>
            <button type="button" className="btn-quiet" onClick={handleExportXlsx}>
              导出 Excel
            </button>
            <button type="button" className="btn-quiet" onClick={handleExportReport}>
              导出决策日志 (.txt)
            </button>
            <button type="button" className="btn-signal-outline" onClick={handleExportScript}>
              导出 Pipeline (.py)
            </button>
          </div>
        </div>
      </div>

      {/* 3. 全宽交互主体 */}
      <div className="studio-scroll">
        <div className="studio-container">
          {studioTab === 'viz' && dash && (
            <div className="viz-dashboard">
              {/* 4 项关键指标对比 */}
              <div className="kpi-row">
                <div className="kpi-card">
                  <div className="kpi-label">观测样本量 (N)</div>
                  <div className="kpi-main mono">
                    <span>{dash.kpis.rowsNow}</span>
                    {dash.kpis.rowsNow !== dash.kpis.rowsBefore && (
                      <span className="kpi-delta ok">
                        {dash.kpis.rowsNow - dash.kpis.rowsBefore}
                      </span>
                    )}
                  </div>
                  <div className="kpi-sub mono">
                    初始 {dash.kpis.rowsBefore} · 重复行 {dash.kpis.duplicatesNow}
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">特征维度 (D)</div>
                  <div className="kpi-main mono">
                    <span>{dash.kpis.colsNow}</span>
                    {dash.kpis.colsNow !== dash.kpis.colsBefore && (
                      <span className="kpi-delta blue">
                        {dash.kpis.colsNow > dash.kpis.colsBefore ? '+' : ''}
                        {dash.kpis.colsNow - dash.kpis.colsBefore}
                      </span>
                    )}
                  </div>
                  <div className="kpi-sub mono">初始 {dash.kpis.colsBefore} 维</div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">缺失单元格计数</div>
                  <div className="kpi-main mono">
                    <span>{dash.kpis.missingNow}</span>
                    {dash.kpis.missingBefore > dash.kpis.missingNow && (
                      <span className="kpi-delta ok">
                        -{dash.kpis.missingBefore - dash.kpis.missingNow}
                      </span>
                    )}
                  </div>
                  <div className="kpi-sub mono">初始 {dash.kpis.missingBefore} 处</div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-label">重度偏态特征 (|γ₁| ≥ {config.guardrails.skewThreshold})</div>
                  <div className="kpi-main mono">
                    <span>{dash.kpis.skewedNow}</span>
                    {dash.kpis.skewedBefore > dash.kpis.skewedNow && (
                      <span className="kpi-delta ok">
                        -{dash.kpis.skewedBefore - dash.kpis.skewedNow}
                      </span>
                    )}
                  </div>
                  <div className="kpi-sub mono">初始 {dash.kpis.skewedBefore} 个</div>
                </div>
              </div>

              {/* 2x2 全宽 ECharts 图表网格 */}
              <div className="charts-grid">
                <div className="chart-panel">
                  <div className="chart-panel-head">
                    <span className="chart-panel-title">
                      {dash.missingByCol.length > 0 ? `特征缺失值演变（v0 → ${dash.currentVer}）` : '特征基数分布概览'}
                    </span>
                    <span className="chart-panel-sub mono">点击柱条联动右侧单变量图表</span>
                  </div>
                  <EChartBox
                    option={chart1Option}
                    height={275}
                    onNameClick={(colName) => {
                      if (dash.numericCols.includes(colName)) onSelectNumCol(colName);
                      else if (dash.categoricalCols.includes(colName)) {
                        onSelectCatCol(colName);
                        setCard4Mode('category');
                      }
                    }}
                  />
                </div>

                <div className="chart-panel">
                  <div className="chart-panel-head">
                    <span className="chart-panel-title">
                      {dash.correlation.labels.length >= 2 ? `数值特征 Pearson 相关系数矩阵（${dash.currentVer}）` : '特征数据类型构成'}
                    </span>
                    <span className="chart-panel-sub mono">
                      {dash.correlation.labels.length >= 2 ? `${dash.correlation.labels.length} 维数值特征` : '类型占比'}
                    </span>
                  </div>
                  <EChartBox option={chart2Option} height={275} />
                </div>

                <div className="chart-panel">
                  <div className="chart-panel-head">
                    <span className="chart-panel-title">单变量分布对比（v0 vs {dash.currentVer}）</span>
                    {dash.numericCols.length > 0 && (
                      <select
                        aria-label="选择连续特征"
                        className="chart-col-select"
                        value={dash.selectedNumCol}
                        onChange={(e) => onSelectNumCol(e.target.value)}
                      >
                        {dash.numericCols.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  {dash.numericCols.length === 0 ? (
                    <div className="chart-empty">当前快照暂无连续数值特征，请先执行「模式解析与格式规范化」</div>
                  ) : (
                    <>
                      <div className="chart-stat-strip mono">
                        <span>
                          偏度 γ₁: {fmtNum(dash.distCompare.beforeStats.skew)} → <b>{fmtNum(dash.distCompare.afterStats.skew)}</b>
                        </span>
                        <span>
                          中位数: {fmtNum(dash.distCompare.afterStats.median)}
                        </span>
                        <span>
                          IQR 离群观测: {dash.distCompare.beforeStats.iqrOutliers} → <b>{dash.distCompare.afterStats.iqrOutliers}</b>
                        </span>
                      </div>
                      <EChartBox option={chart3Option} height={248} />
                    </>
                  )}
                </div>

                <div className="chart-panel">
                  <div className="chart-panel-head">
                    <div className="role-filter-pills">
                      {dash.numericCols.length > 0 && (
                        <button
                          type="button"
                          className={`role-pill ${activeCard4Mode === 'outlier' ? 'active' : ''}`}
                          onClick={() => setCard4Mode('outlier')}
                        >
                          IQR 离群观测检测 ({dash.selectedNumCol})
                        </button>
                      )}
                      {dash.categoricalCols.length > 0 && (
                        <button
                          type="button"
                          className={`role-pill ${activeCard4Mode === 'category' ? 'active' : ''}`}
                          onClick={() => setCard4Mode('category')}
                        >
                          离散特征频数分布
                        </button>
                      )}
                    </div>
                    {activeCard4Mode === 'category' && dash.categoricalCols.length > 0 && (
                      <select
                        aria-label="选择离散特征"
                        className="chart-col-select"
                        value={dash.selectedCatCol}
                        onChange={(e) => onSelectCatCol(e.target.value)}
                      >
                        {dash.categoricalCols.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  {activeCard4Mode === 'outlier' && dash.numericCols.length > 0 ? (
                    <EChartBox option={chart4Option} height={275} />
                  ) : dash.categoricalCols.length > 0 ? (
                    <EChartBox option={chart4Option} height={275} />
                  ) : (
                    <div className="chart-empty">当前快照暂无离散类别特征</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 数据对照表 (Diff) */}
          {studioTab === 'diff' && diffData && (
            <div className="artifact-panel">
              <div className="diff-controls">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    className="diff-search"
                    value={colQuery}
                    placeholder="按特征名检索…"
                    onChange={(e) => {
                      setColQuery(e.target.value);
                      setDiffPage(0);
                    }}
                  />
                  <label style={{ fontSize: 12.5, color: 'var(--ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={onlyChanged}
                      onChange={(e) => {
                        setOnlyChanged(e.target.checked);
                        setDiffPage(0);
                      }}
                      style={{ accentColor: 'var(--signal)' }}
                    />
                    仅显示变更记录
                  </label>
                </div>
                <div className="role-filter-pills">
                  {(
                    [
                      ['all', '全部特征'],
                      ['continuous', '连续数值'],
                      ['binary', '二值特征'],
                      ['changed_cols', '变更特征'],
                    ] as const
                  ).map(([role, label]) => (
                    <button
                      key={role}
                      type="button"
                      className={`role-pill ${roleFilter === role ? 'active' : ''}`}
                      onClick={() => {
                        setRoleFilter(role);
                        setDiffPage(0);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="diff-summary-bar mono">
                <span>
                  展示 {diffData.shownCols}/{diffData.totalCols} 列 · 受影响样本 {diffData.changedRows} 行 · 单元格变更 {diffData.totalChangedCells} 处
                </span>
              </div>

              <div className="diff-table-wrap">
                <table className="diff-table">
                  {diffData.columns.length === 0 ? (
                    <tbody>
                      <tr>
                        <td style={{ padding: 16, color: 'var(--ink-muted)' }}>无匹配特征列</td>
                      </tr>
                    </tbody>
                  ) : (
                    <>
                      <thead>
                        <tr>
                          <th className="idx-col">#</th>
                          <th>子集</th>
                          {diffData.columns.map((c) => (
                            <th key={c}>{c}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {diffData.rows.map((r) => (
                          <tr key={r.idx}>
                            <td className="idx-col">{r.idx}</td>
                            <td className="mono" style={{ color: r.split === 'test' ? 'var(--signal-deep)' : 'var(--ink-muted)' }}>
                              {r.split}
                            </td>
                            {r.cells.map((cell, ci) =>
                              cell.c ? (
                                <td key={ci} className="changed">
                                  <span className="diff-old">{cell.old === null ? 'null' : String(cell.old)}</span>
                                  {cell.v === null ? 'null' : String(cell.v)}
                                </td>
                              ) : (
                                <td key={ci}>
                                  {cell.v === null ? <span style={{ color: 'var(--ink-muted)' }}>null</span> : String(cell.v)}
                                </td>
                              ),
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </>
                  )}
                </table>
              </div>

              <div className="diff-pager">
                <span className="mono">
                  第 {diffData.page + 1} / {Math.max(1, Math.ceil(diffData.totalRows / diffData.pageSize))} 页（总计 {diffData.totalRows} 行）
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn-quiet" disabled={diffPage <= 0} onClick={() => setDiffPage((p) => p - 1)}>
                    上一页
                  </button>
                  <button
                    type="button"
                    className="btn-quiet"
                    disabled={diffPage + 1 >= Math.max(1, Math.ceil(diffData.totalRows / diffData.pageSize))}
                    onClick={() => setDiffPage((p) => p + 1)}
                  >
                    下一页
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

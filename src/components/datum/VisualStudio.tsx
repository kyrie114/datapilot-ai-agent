import type * as echarts from 'echarts';
import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { hasLlmConfigured } from '../../datum/llmClient';
import type { DatumSnapshotEngine } from '../../datum/snapshotEngine';
import type {
  AdversarialAuditResult,
  AgentConfig,
  MetaBundle,
  PlanStep,
} from '../../datum/types';
import { renderMarkdownLite } from './ChatThread';
import { EChartBox } from './EChartBox';

export type StudioTab = 'viz' | 'diff' | 'audit' | 'report';

interface VisualStudioProps {
  engine: DatumSnapshotEngine;
  meta: MetaBundle;
  config: AgentConfig;
  planSteps: PlanStep[];
  checkedStepIds: Set<string>;
  executedStepMap: Record<string, { ver: string; changedCells: number; error?: string }>;
  activeStepId: string | null;
  isRunning: boolean;
  commandInput: string;
  lastCommandNote: string;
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
  onChangeCommand: (v: string) => void;
  onSendCommand: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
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
  commandInput,
  lastCommandNote,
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
  onChangeCommand,
  onSendCommand,
  onStop,
  onOpenSettings,
  onToast,
}: VisualStudioProps) {
  const [card4Mode, setCard4Mode] = useState<'outlier' | 'category'>('outlier');
  const [colQuery, setColQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | 'continuous' | 'binary' | 'changed_cols'>('all');
  const [diffPage, setDiffPage] = useState(0);
  const [reportView, setReportView] = useState<'txt' | 'md'>('txt');
  const [advResult, setAdvResult] = useState<AdversarialAuditResult | null>(null);

  const curVer = meta.snapshots[meta.currentIdx]?.ver || 'v0';
  const curDecisionCount = meta.decisionCount;

  const dash = useMemo(() => {
    return engine.getVisualDashboard(selectedNumCol, selectedCatCol, config.guardrails.skewThreshold);
  }, [engine, meta.currentIdx, curDecisionCount, selectedNumCol, selectedCatCol, config.guardrails.skewThreshold]);

  const auditData = useMemo(() => {
    if (studioTab !== 'audit') return null;
    return engine.getAuditBundle();
  }, [engine, studioTab, meta.currentIdx, curDecisionCount]);

  const codeText = useMemo(() => {
    if (studioTab !== 'audit') return '';
    return engine.buildReproducibleScript(config.strategy);
  }, [engine, studioTab, config.strategy, meta.currentIdx, curDecisionCount]);

  const plainReportText = useMemo(() => {
    if (studioTab !== 'report') return '';
    return engine.buildPlainTextReport(config.strategy);
  }, [engine, studioTab, config.strategy, meta.currentIdx, curDecisionCount]);

  const reportHtml = useMemo(() => {
    if (studioTab !== 'report') return '';
    return renderMarkdownLite(engine.buildMarkdownReport());
  }, [engine, studioTab, meta.currentIdx, curDecisionCount]);

  const diffData = useMemo(() => {
    if (studioTab !== 'diff') return null;
    return engine.getDiffPage(diffPage, 40, colQuery, onlyChanged, roleFilter);
  }, [engine, studioTab, diffPage, colQuery, onlyChanged, roleFilter, meta.currentIdx, curDecisionCount]);

  // ECharts Option 1: Missing Before vs After (or Column Cardinality)
  const chart1Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash) return {};
    if (dash.missingByCol.length > 0) {
      const items = [...dash.missingByCol].reverse();
      return {
        animationDuration: 360,
        tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
        legend: { top: 0, right: 4, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#4B5260' } },
        grid: { left: 8, right: 18, top: 30, bottom: 8, containLabel: true },
        xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
        yAxis: {
          type: 'category',
          data: items.map((i) => i.col),
          axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 14) },
          axisLine: { lineStyle: { color: '#E2E5EA' } },
        },
        series: [
          {
            name: '原始 v0',
            type: 'bar',
            barMaxWidth: 12,
            itemStyle: { color: '#94A3B8', borderRadius: [0, 3, 3, 0] },
            data: items.map((i) => i.missingBefore),
          },
          {
            name: `当前 ${dash.currentVer}`,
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
      animationDuration: 360,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, right: 4, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 11, color: '#4B5260' } },
      grid: { left: 8, right: 18, top: 30, bottom: 8, containLabel: true },
      xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
      yAxis: {
        type: 'category',
        data: cards.map((i) => i.col),
        axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 14) },
        axisLine: { lineStyle: { color: '#E2E5EA' } },
      },
      series: [
        {
          name: '唯一值数量',
          type: 'bar',
          barMaxWidth: 13,
          itemStyle: { color: '#0047FF', borderRadius: [0, 3, 3, 0] },
          data: cards.map((i) => i.uniqueCount),
        },
      ],
    };
  }, [dash]);

  // ECharts Option 2: Pearson Correlation Heatmap (or Column Type Pie if < 2 numeric cols)
  const chart2Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash) return {};
    if (dash.correlation.labels.length >= 2) {
      const labels = dash.correlation.labels;
      const showValText = labels.length <= 7;
      return {
        animationDuration: 320,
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
            formatter: (v: string) => shortLabel(v, 9),
          },
          axisLine: { lineStyle: { color: '#E2E5EA' } },
        },
        yAxis: {
          type: 'category',
          data: labels,
          splitArea: { show: true },
          axisLabel: { fontSize: 10.5, color: '#111318', formatter: (v: string) => shortLabel(v, 10) },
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
          itemHeight: 120,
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
            { name: '数值特征', value: numCnt, itemStyle: { color: '#0047FF' } },
            { name: '类别 / 文本特征', value: catCnt, itemStyle: { color: '#94A3B8' } },
          ],
        },
      ],
    };
  }, [dash]);

  // ECharts Option 3: Distribution Histogram Before vs After
  const chart3Option = useMemo<echarts.EChartsOption>(() => {
    if (!dash || dash.distCompare.labels.length === 0) return {};
    return {
      animationDuration: 360,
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
          name: '原始 v0',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#94A3B8', borderRadius: [3, 3, 0, 0] },
          data: dash.distCompare.beforeCounts,
        },
        {
          name: `当前 ${dash.currentVer}`,
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#0047FF', borderRadius: [3, 3, 0, 0] },
          data: dash.distCompare.afterCounts,
        },
      ],
    };
  }, [dash]);

  // ECharts Option 4: Outlier Scatter or Top-10 Category Bars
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
        lines.push({ yAxis: sc.upperFence, name: 'IQR上限', lineStyle: { color: '#DC2626', type: 'dashed' } });
      }
      return {
        animationDuration: 340,
        tooltip: {
          trigger: 'item',
          formatter: (params: unknown) => {
            const p = params as { seriesName?: string; data?: [number, number] };
            if (!p.data) return '';
            return `${p.seriesName}<br/>行 #${p.data[0]} : <b>${fmtNum(p.data[1])}</b>`;
          },
        },
        legend: { top: 0, right: 4, itemWidth: 9, itemHeight: 9, textStyle: { fontSize: 11, color: '#4B5260' } },
        grid: { left: 8, right: 16, top: 30, bottom: 10, containLabel: true },
        xAxis: {
          type: 'value',
          name: '样本行',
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
            name: '正常样本',
            type: 'scatter',
            symbolSize: 6,
            itemStyle: { color: 'rgba(0, 71, 255, 0.58)' },
            data: sc.normalPoints,
            markLine: lines.length > 0 ? { symbol: 'none', label: { fontSize: 10, position: 'insideEndTop' }, data: lines } : undefined,
          },
          {
            name: 'IQR 离群点',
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
          name: '频次',
          type: 'bar',
          barMaxWidth: 16,
          itemStyle: { color: '#0F1115', borderRadius: [0, 3, 3, 0] },
          data: cats.map((c) => c.count),
        },
      ],
    };
  }, [dash, activeCard4Mode]);

  // ECharts PSI bar for Audit tab
  const psiOption = useMemo<echarts.EChartsOption>(() => {
    if (!auditData || auditData.driftMetrics.length === 0) return {};
    const top = [...auditData.driftMetrics.slice(0, 8)].reverse();
    return {
      animationDuration: 320,
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      grid: { left: 8, right: 24, top: 10, bottom: 6, containLabel: true },
      xAxis: { type: 'value', splitLine: { lineStyle: { color: '#EEF0F3' } }, axisLabel: { fontSize: 11, color: '#6E7685' } },
      yAxis: {
        type: 'category',
        data: top.map((d) => d.feature),
        axisLabel: { fontSize: 11, color: '#111318', formatter: (v: string) => shortLabel(v, 14) },
      },
      series: [
        {
          name: 'PSI',
          type: 'bar',
          barMaxWidth: 14,
          data: top.map((d) => ({
            value: Number(d.psi.toFixed(4)),
            itemStyle: { color: d.psi >= 0.1 ? '#D97706' : '#0047FF', borderRadius: [0, 3, 3, 0] },
          })),
        },
      ],
    };
  }, [auditData]);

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

  const handleExportDualTrack = () => {
    const base = meta.filename.replace(/\.[^.]+$/, '');
    const csvName = meta.splitMode === 'full_table' ? `${base}_cleaned_dataset.csv` : `${base}_cleaned.csv`;
    const csv = buildCleanedCsvString();
    const txtReport = engine.buildPlainTextReport(config.strategy);
    downloadBlob(csvName, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    window.setTimeout(() => {
      downloadBlob(`${base}_report.txt`, txtReport, 'text/plain;charset=utf-8');
    }, 180);
    onToast(`双轨导出完成：${csvName} + ${base}_report.txt`);
  };

  const handleExportXlsx = () => {
    const rec = engine.getCurrentRecords();
    const ws = XLSX.utils.aoa_to_sheet([rec.columns, ...rec.rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'cleaned');
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const base = meta.filename.replace(/\.[^.]+$/, '');
    downloadBlob(`${base}_cleaned.xlsx`, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    onToast('已导出 Excel');
  };

  const pendingCheckedCount = planSteps.filter((s) => checkedStepIds.has(s.id) && !executedStepMap[s.id]).length;
  const executedCount = Object.keys(executedStepMap).length;
  const llmReady = hasLlmConfigured(config);
  const modeLabel = llmReady ? (config.connMode === 'proxy' ? '代理' : config.model || 'DeepSeek') : '本地';
  const splitLabel = meta.splitMode === 'full_table' ? '整表' : '75/25';

  return (
    <div className="visual-studio">
      {/* 1. Explicit Visual Pipeline Process Bar */}
      <section className="pipeline-strip" aria-label="预处理流水线步骤">
        <div className="pipeline-steps">
          <button
            type="button"
            className={`pipe-node pipe-node--v0 ${curVer === 'v0' ? 'viewing' : ''}`}
            onClick={() => onSelectSnapshot('v0')}
            title="切换查看原始数据 v0"
          >
            <div className="pipe-node-top">
              <span className="pipe-ver mono">v0</span>
              <span className="pipe-badge mono">{meta.snapshots[0]?.shape[0]}×{meta.snapshots[0]?.shape[1]}</span>
            </div>
            <div className="pipe-name">原始数据</div>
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
                    <label className="pipe-check-wrap" title="勾选/跳过该步骤">
                      <input
                        type="checkbox"
                        disabled={Boolean(execInfo) || isRunning}
                        checked={isChecked}
                        onChange={() => onToggleStep(st.id)}
                      />
                      <span className="mono">{String(idx + 1)}</span>
                    </label>
                    {execInfo ? (
                      <button
                        type="button"
                        className="pipe-ver-btn mono"
                        onClick={() => onSelectSnapshot(execInfo.ver)}
                        title={`查看快照 ${execInfo.ver}`}
                      >
                        {execInfo.ver} ✓
                      </button>
                    ) : (
                      <span className="pipe-badge">{isRunningStep ? '运行中…' : isChecked ? '待执行' : '跳过'}</span>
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
            {isRunning ? '执行中…' : pendingCheckedCount > 0 ? '▶ 一键顺序执行' : '全部已完成'}
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={isRunning || pendingCheckedCount === 0}
            onClick={onRunNextStep}
          >
            单步 →
          </button>
          <button
            type="button"
            className="btn-quiet"
            disabled={isRunning || executedCount === 0}
            onClick={onResetV0}
          >
            重置 v0
          </button>
        </div>
      </section>

      {/* 2. Studio View Switcher + Direct Export */}
      <div className="studio-bar">
        <div className="artifact-segmented" role="tablist" aria-label="工作台视图">
          {(
            [
              ['viz', '可视化'],
              ['diff', '数据表'],
              ['audit', '审计与代码'],
              ['report', '报告 (report.txt)'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={studioTab === id}
              className={`artifact-tab ${studioTab === id ? 'active' : ''}`}
              onClick={() => onChangeTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="studio-export-row">
          <button type="button" className="btn-quiet" onClick={handleExportCsv}>
            导出 CSV
          </button>
          <button type="button" className="btn-signal-outline" onClick={handleExportDualTrack}>
            双轨导出 (CSV+report.txt)
          </button>
        </div>
      </div>

      {/* 3. Main Content Body */}
      <div className="studio-scroll">
        {studioTab === 'viz' && dash && (
          <div className="viz-dashboard">
            {/* Live KPI Row */}
            <div className="kpi-row">
              <div className="kpi-card">
                <div className="kpi-label">样本行数</div>
                <div className="kpi-main mono">
                  <span>{dash.kpis.rowsNow}</span>
                  {dash.kpis.rowsNow !== dash.kpis.rowsBefore && (
                    <span className="kpi-delta ok">
                      {dash.kpis.rowsNow - dash.kpis.rowsBefore} 行
                    </span>
                  )}
                </div>
                <div className="kpi-sub mono">
                  原始 {dash.kpis.rowsBefore} · 重复 {dash.kpis.duplicatesNow}
                </div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">特征列数</div>
                <div className="kpi-main mono">
                  <span>{dash.kpis.colsNow}</span>
                  {dash.kpis.colsNow !== dash.kpis.colsBefore && (
                    <span className="kpi-delta blue">
                      {dash.kpis.colsNow > dash.kpis.colsBefore ? '+' : ''}
                      {dash.kpis.colsNow - dash.kpis.colsBefore}
                    </span>
                  )}
                </div>
                <div className="kpi-sub mono">原始 {dash.kpis.colsBefore} 列</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">缺失 / 伪空值</div>
                <div className="kpi-main mono">
                  <span>{dash.kpis.missingNow}</span>
                  {dash.kpis.missingBefore > dash.kpis.missingNow && (
                    <span className="kpi-delta ok">
                      -{dash.kpis.missingBefore - dash.kpis.missingNow}
                    </span>
                  )}
                </div>
                <div className="kpi-sub mono">原始 {dash.kpis.missingBefore} 个</div>
              </div>

              <div className="kpi-card">
                <div className="kpi-label">高偏态特征</div>
                <div className="kpi-main mono">
                  <span>{dash.kpis.skewedNow}</span>
                  {dash.kpis.skewedBefore > dash.kpis.skewedNow && (
                    <span className="kpi-delta ok">
                      -{dash.kpis.skewedBefore - dash.kpis.skewedNow}
                    </span>
                  )}
                </div>
                <div className="kpi-sub mono">原始 {dash.kpis.skewedBefore} 列</div>
              </div>
            </div>

            {/* 2x2 Real Interactive ECharts Grid */}
            <div className="charts-grid">
              {/* Chart 1: Missingness / Cardinality */}
              <div className="chart-panel">
                <div className="chart-panel-head">
                  <span className="chart-panel-title">
                    {dash.missingByCol.length > 0 ? '各列缺失与伪空值消除（v0 → 当前）' : '字段唯一值结构概览'}
                  </span>
                  <span className="chart-panel-sub mono">点击数值列联动下方分布</span>
                </div>
                <EChartBox
                  option={chart1Option}
                  height={250}
                  onNameClick={(colName) => {
                    if (dash.numericCols.includes(colName)) onSelectNumCol(colName);
                    else if (dash.categoricalCols.includes(colName)) {
                      onSelectCatCol(colName);
                      setCard4Mode('category');
                    }
                  }}
                />
              </div>

              {/* Chart 2: Correlation Heatmap */}
              <div className="chart-panel">
                <div className="chart-panel-head">
                  <span className="chart-panel-title">
                    {dash.correlation.labels.length >= 2 ? `特征 Pearson 相关性矩阵（${dash.currentVer}）` : '字段类型构成'}
                  </span>
                  <span className="chart-panel-sub mono">
                    {dash.correlation.labels.length >= 2 ? `${dash.correlation.labels.length} 个数值列` : '实测统计'}
                  </span>
                </div>
                <EChartBox option={chart2Option} height={250} />
              </div>

              {/* Chart 3: Distribution Compare Before vs After */}
              <div className="chart-panel">
                <div className="chart-panel-head">
                  <span className="chart-panel-title">数值分布形态对比（v0 vs {dash.currentVer}）</span>
                  {dash.numericCols.length > 0 && (
                    <select
                      aria-label="选择数值特征"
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
                  <div className="chart-empty">当前快照暂无数值列，请先执行 Step 1 格式解析</div>
                ) : (
                  <>
                    <div className="chart-stat-strip mono">
                      <span>
                        偏度 {fmtNum(dash.distCompare.beforeStats.skew)} → <b>{fmtNum(dash.distCompare.afterStats.skew)}</b>
                      </span>
                      <span>
                        中位数 {fmtNum(dash.distCompare.afterStats.median)}
                      </span>
                      <span>
                        离群点 {dash.distCompare.beforeStats.iqrOutliers} → <b>{dash.distCompare.afterStats.iqrOutliers}</b>
                      </span>
                    </div>
                    <EChartBox option={chart3Option} height={224} />
                  </>
                )}
              </div>

              {/* Chart 4: Outlier Scatter / Categorical Frequencies */}
              <div className="chart-panel">
                <div className="chart-panel-head">
                  <div className="role-filter-pills">
                    {dash.numericCols.length > 0 && (
                      <button
                        type="button"
                        className={`role-pill ${activeCard4Mode === 'outlier' ? 'active' : ''}`}
                        onClick={() => setCard4Mode('outlier')}
                      >
                        异常值散点 ({dash.selectedNumCol})
                      </button>
                    )}
                    {dash.categoricalCols.length > 0 && (
                      <button
                        type="button"
                        className={`role-pill ${activeCard4Mode === 'category' ? 'active' : ''}`}
                        onClick={() => setCard4Mode('category')}
                      >
                        类别分布
                      </button>
                    )}
                  </div>
                  {activeCard4Mode === 'category' && dash.categoricalCols.length > 0 && (
                    <select
                      aria-label="选择类别特征"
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
                  <EChartBox option={chart4Option} height={250} />
                ) : dash.categoricalCols.length > 0 ? (
                  <EChartBox option={chart4Option} height={250} />
                ) : (
                  <div className="chart-empty">当前快照暂无离散类别特征</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Live Diff Data Table */}
        {studioTab === 'diff' && diffData && (
          <div className="artifact-panel">
            <div className="diff-controls">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <input
                  type="text"
                  className="diff-search"
                  value={colQuery}
                  placeholder="搜索列名…"
                  onChange={(e) => {
                    setColQuery(e.target.value);
                    setDiffPage(0);
                  }}
                />
                <label style={{ fontSize: 12, color: 'var(--ink-secondary)', display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={onlyChanged}
                    onChange={(e) => {
                      setOnlyChanged(e.target.checked);
                      setDiffPage(0);
                    }}
                    style={{ accentColor: 'var(--signal)' }}
                  />
                  仅看变更行
                </label>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="btn-quiet" onClick={handleExportCsv}>
                  导出 CSV
                </button>
                <button type="button" className="btn-quiet" onClick={handleExportXlsx}>
                  导出 Excel
                </button>
              </div>
            </div>

            <div className="diff-summary-bar">
              <span className="mono">
                显示 {diffData.shownCols}/{diffData.totalCols} 列 · 变更行 {diffData.changedRows} · 变更单元格 {diffData.totalChangedCells}
              </span>
              <div className="role-filter-pills">
                {(
                  [
                    ['all', '全部列'],
                    ['continuous', '连续'],
                    ['binary', '二值'],
                    ['changed_cols', '变更列'],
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

            <div className="diff-table-wrap">
              <table className="diff-table">
                {diffData.columns.length === 0 ? (
                  <tbody>
                    <tr>
                      <td style={{ padding: 16, color: 'var(--ink-muted)' }}>无匹配列</td>
                    </tr>
                  </tbody>
                ) : (
                  <>
                    <thead>
                      <tr>
                        <th className="idx-col">#</th>
                        <th>分片</th>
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
                第 {diffData.page + 1} / {Math.max(1, Math.ceil(diffData.totalRows / diffData.pageSize))} 页（共 {diffData.totalRows} 行）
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

        {/* Tab 3: Audit + Code */}
        {studioTab === 'audit' && auditData && (
          <div className="audit-code-grid">
            <div className="artifact-panel">
              <div className="viz-metrics-row">
                <div className="metric-cell">
                  <div className="metric-label">Train 行数</div>
                  <div className="metric-val">{auditData.trainRowsNow}/{auditData.trainRowsBefore}</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">Test 保全率</div>
                  <div className="metric-val" style={{ color: 'var(--ok)' }}>{auditData.testRowsNow}/{auditData.testRowsBefore}</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">目标漂移 Δ</div>
                  <div className="metric-val">{auditData.targetDriftAbs}</div>
                </div>
                <div className="metric-cell">
                  <div className="metric-label">Mean PSI</div>
                  <div className="metric-val">{auditData.meanPsi}</div>
                </div>
              </div>

              <div className="chart-card">
                <div className="chart-title">
                  <span>防泄露对抗检验（Test ×100,000 极值污染 + 倒序）</span>
                  <button
                    type="button"
                    className="btn-signal"
                    onClick={() => setAdvResult(engine.runAdversarialTest())}
                  >
                    运行对抗检验
                  </button>
                </div>
                {advResult ? (
                  <div className="audit-ok-box">
                    <strong>{advResult.passed ? '对抗检验通过：' : '检验异常：'}</strong>
                    {advResult.note}
                  </div>
                ) : (
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    点击按钮对测试分片注入极值、空值与未见类别，验证冻结管线零崩溃且训练统计参数不变。
                  </div>
                )}
              </div>

              {auditData.driftMetrics.length > 0 && (
                <div className="chart-card">
                  <div className="chart-title">
                    <span>Train vs Test 分布漂移 PSI Top 8</span>
                    <span className="mono" style={{ fontSize: 11.5 }}>Max PSI: {auditData.maxPsi}</span>
                  </div>
                  <EChartBox option={psiOption} height={210} />
                </div>
              )}

              {auditData.leakageRows.length > 0 && (
                <div className="chart-card">
                  <div className="chart-title">
                    <span>冗余 / 泄露列拦截</span>
                    <span className="mono" style={{ fontSize: 11.5 }}>{auditData.leakageRows.length} 列</span>
                  </div>
                  <table className="viz-compare-table">
                    <thead>
                      <tr>
                        <th>列名</th>
                        <th>角色</th>
                        <th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {auditData.leakageRows.map((l) => (
                        <tr key={l.column}>
                          <td>{l.column}</td>
                          <td>{l.role}</td>
                          <td className={l.dropped ? 'delta-good' : 'delta-danger'}>
                            {l.dropped ? '已拦截' : '待移除'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="code-shell">
              <div className="code-shell-header">
                <span className="mono" style={{ fontSize: 12, color: '#D4D6DC' }}>
                  preprocess_pipeline.py · {curVer}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn-dark-quiet"
                    onClick={() => {
                      if (navigator.clipboard) {
                        navigator.clipboard.writeText(codeText).then(
                          () => onToast('已复制 Python 脚本'),
                          () => onToast('复制失败'),
                        );
                      }
                    }}
                  >
                    复制代码
                  </button>
                  <button
                    type="button"
                    className="btn-dark-quiet"
                    onClick={() => downloadBlob('preprocess_pipeline.py', codeText, 'text/x-python;charset=utf-8')}
                  >
                    下载 .py
                  </button>
                </div>
              </div>
              <pre className="code-viewer code-viewer--dark">{codeText}</pre>
            </div>
          </div>
        )}

        {/* Tab 4: Dual-Track report.txt */}
        {studioTab === 'report' && (
          <div className="artifact-panel">
            <div className="artifact-toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="role-filter-pills">
                <button
                  type="button"
                  className={`role-pill ${reportView === 'txt' ? 'active' : ''}`}
                  onClick={() => setReportView('txt')}
                >
                  report.txt
                </button>
                <button
                  type="button"
                  className={`role-pill ${reportView === 'md' ? 'active' : ''}`}
                  onClick={() => setReportView('md')}
                >
                  Markdown
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => {
                    const base = meta.filename.replace(/\.[^.]+$/, '');
                    downloadBlob(`${base}_report.txt`, plainReportText, 'text/plain;charset=utf-8');
                    onToast(`已导出 ${base}_report.txt`);
                  }}
                >
                  导出 report.txt
                </button>
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => {
                    const base = meta.filename.replace(/\.[^.]+$/, '');
                    downloadBlob(`${base}_report.md`, engine.buildMarkdownReport(), 'text/markdown;charset=utf-8');
                    onToast(`已导出 ${base}_report.md`);
                  }}
                >
                  导出 .md
                </button>
              </div>
            </div>
            {reportView === 'txt' ? (
              <pre className="code-viewer" style={{ whiteSpace: 'pre-wrap' }}>{plainReportText}</pre>
            ) : (
              <div className="report-box" dangerouslySetInnerHTML={{ __html: reportHtml }} />
            )}
          </div>
        )}
      </div>

      {/* 4. Compact Single-Line Bottom Command Bar */}
      <div className="bottom-cmd-dock">
        {lastCommandNote && <div className="cmd-status-line">{lastCommandNote}</div>}
        <div className="bottom-cmd-bar">
          <input
            type="text"
            aria-label="输入自定义清洗指令"
            className="cmd-input"
            value={commandInput}
            placeholder="输入调整指令，例如：“删除 visit_id 列”、“运行对抗检验”…"
            onChange={(e) => onChangeCommand(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (isRunning) onStop();
                else onSendCommand();
              }
            }}
          />
          <button type="button" className="mode-indicator-btn" onClick={onOpenSettings}>
            <span className={`dot ${llmReady ? 'ready' : ''}`} />
            <span>{splitLabel} · {modeLabel}</span>
          </button>
          <button
            type="button"
            className={`btn-send ${isRunning ? 'stop-mode' : ''}`}
            onClick={() => (isRunning ? onStop() : onSendCommand())}
            aria-label={isRunning ? '停止' : '发送指令'}
          >
            {isRunning ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                <rect x="5" y="5" width="14" height="14" rx="2" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import type { DatumSnapshotEngine } from '../../datum/snapshotEngine';
import type {
  AdversarialAuditResult,
  ArtifactTab,
  HistStats,
  MetaBundle,
  StrategyPreference,
} from '../../datum/types';
import { renderMarkdownLite } from './ChatThread';

function fmtStatNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  if (Number.isInteger(n)) return String(n);
  return Math.abs(n) >= 100 ? n.toFixed(1) : Number(n.toFixed(2)).toString();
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

function buildDiagnosisBanner(col: string, b: HistStats, a: HistStats, curVer: string) {
  if (a.empty) return null;
  const absNow = Math.abs(a.skew);
  const absOld = b.empty ? absNow : Math.abs(b.skew);
  const improved = curVer !== 'v0' && absOld - absNow >= 0.8;
  if (improved) {
    return (
      <>
        <strong>分布已显著改善：</strong>
        {col} 的偏度已由原始 <strong>{fmtStatNum(b.skew)}</strong> 降至 <strong>{fmtStatNum(a.skew)}</strong>
        ，离群样本 {b.iqrOutliers} → {a.iqrOutliers} 个，形态更适合下游建模。
      </>
    );
  }
  if (absNow >= 2) {
    return (
      <>
        <strong>存在重度{a.skew > 0 ? '右偏' : '左偏'}（少数极值拉扯）：</strong>
        {col} 大部分样本集中在 <strong>{fmtStatNum(a.q1)} ~ {fmtStatNum(a.q3)}</strong>，极值达 <strong>{fmtStatNum(a.max)}</strong>
        ，建议使用 Yeo-Johnson + RobustScaler 稳健压缩而不盲目截尾。
      </>
    );
  }
  if (absNow >= 1) {
    return (
      <>
        <strong>轻度偏态分布：</strong>
        {col} 中位数为 <strong>{fmtStatNum(a.median)}</strong>，检测到 {a.iqrOutliers} 个箱线极值点。
      </>
    );
  }
  return (
    <>
      <strong>分布较对称平稳：</strong>
      {col} 围绕中位数 <strong>{fmtStatNum(a.median)}</strong> 均匀展开（偏度 {fmtStatNum(a.skew)}）。
    </>
  );
}

function HistBoxplotSvg({ hist, color }: { hist: HistStats; color: string }) {
  if (hist.empty) {
    return <div style={{ fontSize: 12, color: 'var(--ink-muted)', padding: '12px 0' }}>该列无可用数值分布</div>;
  }
  const counts = hist.counts;
  const maxC = Math.max(1, ...counts);
  const W = 440;
  const H = 96;
  const padB = 22;
  const barAreaH = H - padB - 6;
  const barW = W / Math.max(counts.length, 1);
  const span = Math.max(1e-9, hist.max - hist.min);
  const pos = (v: number) => Math.min(W - 4, Math.max(4, ((v - hist.min) / span) * (W - 8) + 4));
  const xQ1 = pos(hist.q1);
  const xMed = pos(hist.median);
  const xQ3 = pos(hist.q3);
  const boxY = H - 10;

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} style={{ display: 'block' }}>
        {counts.map((c, i) => {
          const bh = Math.max(c > 0 ? 3 : 0, (c / maxC) * barAreaH);
          const x = i * barW + 2;
          const y = barAreaH - bh + 4;
          return (
            <rect
              key={`${i}-${c}`}
              className="hist-bar"
              style={{ animationDelay: `${Math.min(i, 16) * 20}ms` }}
              x={x}
              y={y}
              width={Math.max(2, barW - 4)}
              height={bh}
              rx={2.5}
              fill={color}
              fillOpacity={0.82}
            >
              <title>{`样本数: ${c}`}</title>
            </rect>
          );
        })}
        <line x1={4} y1={boxY} x2={W - 4} y2={boxY} stroke="#D4D1C7" strokeWidth={1.5} />
        <rect
          x={xQ1}
          y={boxY - 4}
          width={Math.max(3, xQ3 - xQ1)}
          height={8}
          rx={2}
          fill={color}
          fillOpacity={0.3}
          stroke={color}
          strokeWidth={1.2}
        />
        <line x1={xMed} y1={boxY - 5} x2={xMed} y2={boxY + 5} stroke={color} strokeWidth={2} />
      </svg>
      <div
        className="mono"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 4,
          fontSize: 11,
          color: 'var(--ink-muted)',
          marginTop: 6,
        }}
      >
        <span>最小 {fmtStatNum(hist.min)}</span>
        <span>
          25%位 {fmtStatNum(hist.q1)} · 中位 {fmtStatNum(hist.median)} · 75%位 {fmtStatNum(hist.q3)}
        </span>
        <span>最大 {fmtStatNum(hist.max)}</span>
      </div>
    </>
  );
}

interface ArtifactPaneProps {
  open: boolean;
  activeTab: ArtifactTab;
  engine: DatumSnapshotEngine;
  meta: MetaBundle | null;
  strategy: StrategyPreference;
  vizCol: string;
  onChangeTab: (tab: ArtifactTab) => void;
  onChangeVizCol: (col: string) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function ArtifactPane({
  open,
  activeTab,
  engine,
  meta,
  strategy,
  vizCol,
  onChangeTab,
  onChangeVizCol,
  onClose,
  onToast,
}: ArtifactPaneProps) {
  const [colQuery, setColQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [roleFilter, setRoleFilter] = useState<'all' | 'continuous' | 'binary' | 'changed_cols'>('all');
  const [diffPage, setDiffPage] = useState(0);
  const [reportView, setReportView] = useState<'txt' | 'md'>('txt');
  const [advResult, setAdvResult] = useState<AdversarialAuditResult | null>(null);

  const curVer = meta ? meta.snapshots[meta.currentIdx]?.ver : 'v0';
  const numCols = meta?.numericCols ?? [];
  const effectiveVizCol = numCols.includes(vizCol) ? vizCol : (meta?.hotCols[0]?.col ?? numCols[0] ?? '');

  const vizData = useMemo(() => {
    if (!meta || !effectiveVizCol || activeTab !== 'viz') return null;
    return engine.getColumnViz(effectiveVizCol);
  }, [engine, meta, effectiveVizCol, activeTab, curVer]);

  const auditData = useMemo(() => {
    if (!meta || activeTab !== 'audit') return null;
    return engine.getAuditBundle();
  }, [engine, meta, activeTab, curVer]);

  const codeText = useMemo(() => {
    if (!meta || activeTab !== 'code') return '';
    return engine.buildReproducibleScript(strategy);
  }, [engine, meta, strategy, activeTab, curVer]);

  const plainReportText = useMemo(() => {
    if (!meta || activeTab !== 'report') return '';
    return engine.buildPlainTextReport(strategy);
  }, [engine, meta, strategy, activeTab, curVer]);

  const reportHtml = useMemo(() => {
    if (!meta || activeTab !== 'report') return '';
    return renderMarkdownLite(engine.buildMarkdownReport());
  }, [engine, meta, activeTab, curVer]);

  const diffData = useMemo(() => {
    if (!meta || activeTab !== 'diff') return null;
    return engine.getDiffPage(diffPage, 40, colQuery, onlyChanged, roleFilter);
  }, [engine, meta, activeTab, diffPage, colQuery, onlyChanged, roleFilter, curVer]);

  const handleCopyCode = () => {
    const script = engine.buildReproducibleScript(strategy);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(script).then(
        () => onToast('已复制 Python 脚本'),
        () => onToast('复制失败')
      );
    }
  };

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
    if (!meta) return;
    const csv = buildCleanedCsvString();
    const base = meta.filename.replace(/\.[^.]+$/, '');
    const outName = meta.splitMode === 'full_table' ? `${base}_cleaned_dataset.csv` : `${base}_cleaned.csv`;
    downloadBlob(outName, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    onToast(`已导出 ${outName}`);
  };

  const handleExportDualTrack = () => {
    if (!meta) return;
    const base = meta.filename.replace(/\.[^.]+$/, '');
    const csvName = meta.splitMode === 'full_table' ? `${base}_cleaned_dataset.csv` : `${base}_cleaned.csv`;
    const csv = buildCleanedCsvString();
    const txtReport = engine.buildPlainTextReport(strategy);
    downloadBlob(csvName, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    window.setTimeout(() => {
      downloadBlob(`${base}_report.txt`, txtReport, 'text/plain;charset=utf-8');
    }, 180);
    onToast(`双轨导出完成：${csvName} + ${base}_report.txt`);
  };

  const handleExportXlsx = () => {
    if (!meta) return;
    const rec = engine.getCurrentRecords();
    const ws = XLSX.utils.aoa_to_sheet([rec.columns, ...rec.rows]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'cleaned');
    const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const base = meta.filename.replace(/\.[^.]+$/, '');
    downloadBlob(`${base}_cleaned.xlsx`, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    onToast('已导出 Excel');
  };

  return (
    <aside className={`artifact-pane ${open ? 'open' : ''}`}>
      <div className="artifact-header">
        <div className="segmented artifact-segmented" role="tablist">
          {(
            [
              ['viz', '分布'],
              ['audit', '审计'],
              ['code', '代码'],
              ['report', '报告'],
              ['diff', '数据'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={activeTab === id}
              className={`artifact-tab ${activeTab === id ? 'active' : ''}`}
              onClick={() => onChangeTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭工作区">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>

      <div className="artifact-body">
        {/* Panel 1: Distribution Viz */}
        {activeTab === 'viz' && (
          <div key={`viz-${curVer}-${effectiveVizCol}`} className="artifact-panel">
            {!meta || !numCols.length ? (
              <div className="sidebar-empty">暂无可用数值列分布</div>
            ) : (
              <>
                <div className="viz-toolbar">
                  <select
                    aria-label="选择分布特征"
                    className="viz-select"
                    value={effectiveVizCol}
                    onChange={(e) => onChangeVizCol(e.target.value)}
                  >
                    {numCols.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <span className="mono" style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    {effectiveVizCol} · v0 对比 {curVer}
                  </span>
                </div>

                <div className="viz-section-label">重点异常特征（按 Train 偏斜程度排序，点击切换）</div>
                <div className="viz-hot-cols">
                  {meta.hotCols.map((h) => (
                    <button
                      key={h.col}
                      type="button"
                      className={`viz-col-pill ${h.col === effectiveVizCol ? 'active' : ''}`}
                      onClick={() => onChangeVizCol(h.col)}
                    >
                      <span>{h.col}</span>
                      <span className="tag">偏度 {fmtStatNum(h.skew)}</span>
                    </button>
                  ))}
                </div>

                {vizData && !vizData.after.empty && (
                  <>
                    <div className="viz-diag-banner">
                      {buildDiagnosisBanner(vizData.column, vizData.before, vizData.after, vizData.currentVer)}
                    </div>

                    {!vizData.before.empty && (
                      <table className="viz-compare-table">
                        <thead>
                          <tr>
                            <th>诊断指标 (仅 Train)</th>
                            <th>原始 v0</th>
                            <th>当前 {vizData.currentVer}</th>
                            <th>变化</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td>
                              偏度<span className="viz-metric-sub">越接近 0 分布越对称</span>
                            </td>
                            <td>{fmtStatNum(vizData.before.skew)}</td>
                            <td>{fmtStatNum(vizData.after.skew)}</td>
                            <td className={Math.abs(vizData.after.skew) < Math.abs(vizData.before.skew) ? 'delta-good' : 'delta-muted'}>
                              {fmtStatNum(Math.abs(vizData.after.skew) - Math.abs(vizData.before.skew))}
                            </td>
                          </tr>
                          <tr>
                            <td>
                              离群样本数<span className="viz-metric-sub">超出 1.5×IQR 范围的极值</span>
                            </td>
                            <td>{vizData.before.iqrOutliers}</td>
                            <td>{vizData.after.iqrOutliers}</td>
                            <td className={vizData.after.iqrOutliers < vizData.before.iqrOutliers ? 'delta-good' : 'delta-muted'}>
                              {vizData.after.iqrOutliers - vizData.before.iqrOutliers}
                            </td>
                          </tr>
                          <tr>
                            <td>
                              中位数 / 主体跨度<span className="viz-metric-sub">中间 50% 数据集中范围</span>
                            </td>
                            <td>
                              {fmtStatNum(vizData.before.median)} / {fmtStatNum(vizData.before.iqr)}
                            </td>
                            <td>
                              {fmtStatNum(vizData.after.median)} / {fmtStatNum(vizData.after.iqr)}
                            </td>
                            <td className="delta-muted">—</td>
                          </tr>
                        </tbody>
                      </table>
                    )}

                    <div className="chart-card">
                      <div className="chart-title">
                        <span>原始分布（v0 · Train）</span>
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          {vizData.before.empty ? '' : `偏度 ${fmtStatNum(vizData.before.skew)} · 离群 ${vizData.before.iqrOutliers} 个`}
                        </span>
                      </div>
                      <HistBoxplotSvg hist={vizData.before} color="#8C8980" />
                    </div>

                    <div className="chart-card">
                      <div className="chart-title">
                        <span>当前分布（{vizData.currentVer} · Train）</span>
                        <span className="mono" style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          偏度 {fmtStatNum(vizData.after.skew)} · 离群 {vizData.after.iqrOutliers} 个
                        </span>
                      </div>
                      <HistBoxplotSvg hist={vizData.after} color="#C96442" />
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* Panel 2: Leakage, MNAR & PSI Audit */}
        {activeTab === 'audit' && (
          <div key={`audit-${curVer}`} className="artifact-panel">
            {!auditData ? (
              <div className="sidebar-empty">暂无审计数据</div>
            ) : (
              <>
                <div className="viz-metrics-row">
                  <div className="metric-cell">
                    <div className="metric-label">Train 行数</div>
                    <div className="metric-val">{auditData.trainRowsNow}/{auditData.trainRowsBefore}</div>
                  </div>
                  <div className="metric-cell">
                    <div className="metric-label">Test 保全率</div>
                    <div className="metric-val" style={{ color: 'var(--sem-ok-fg)' }}>
                      {auditData.testRowsNow}/{auditData.testRowsBefore}
                    </div>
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
                    <span>零数据泄露对抗检验（Test 极值污染 + 倒序）</span>
                    <button
                      type="button"
                      className="btn-accent"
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
                      点击按钮立即对 Test 分片注入 ×100,000 数值漂移、空值与未见类别，验证冻结管线不崩溃且 Train 参数纹丝不动。
                    </div>
                  )}
                </div>

                <div className="chart-card">
                  <div className="chart-title">
                    <span>Train 侧高风险/冗余列审计</span>
                    <span className="mono" style={{ fontSize: 11.5 }}>{auditData.leakageRows.length} 列</span>
                  </div>
                  {auditData.leakageRows.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>未检测到高泄露、ID 或常量列</div>
                  ) : (
                    <table className="viz-compare-table">
                      <thead>
                        <tr>
                          <th>列名</th>
                          <th>角色</th>
                          <th>得分</th>
                          <th>状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditData.leakageRows.map((l) => (
                          <tr key={l.column}>
                            <td>{l.column}</td>
                            <td>{l.role}</td>
                            <td>{l.score !== null ? l.score.toFixed(3) : '—'}</td>
                            <td className={l.dropped ? 'delta-good' : 'delta-danger'}>
                              {l.dropped ? '已拦截移除' : '待移除'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="chart-card">
                  <div className="chart-title">
                    <span>Train vs Test 特征分布偏移（PSI Top 8）</span>
                    <span className="mono" style={{ fontSize: 11.5 }}>最大 PSI: {auditData.maxPsi}</span>
                  </div>
                  {auditData.driftMetrics.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>先执行 Tier-1 数值解析后显示数值特征 PSI</div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {auditData.driftMetrics.slice(0, 8).map((d) => {
                        const pct = Math.min(100, (d.psi / 0.25) * 100);
                        return (
                          <div key={d.feature} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }} className="mono">
                            <span style={{ width: 110, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {d.feature}
                            </span>
                            <div style={{ flex: 1, height: 8, background: 'var(--bg-subtle)', borderRadius: 4, overflow: 'hidden' }}>
                              <div
                                style={{
                                  width: `${Math.max(4, pct)}%`,
                                  height: '100%',
                                  background: d.psi >= 0.1 ? 'var(--sem-warn-fg)' : 'var(--accent)',
                                }}
                              />
                            </div>
                            <span style={{ width: 48, textAlign: 'right' }}>{d.psi.toFixed(3)}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* Panel 3: Reproducible Python Script (Dark Fieldnotes Code Panel) */}
        {activeTab === 'code' && (
          <div key={`code-${curVer}`} className="artifact-panel">
            <div className="code-shell">
              <div className="code-shell-header">
                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                  &lt;/&gt; preprocess_pipeline.py · {curVer}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="btn-quiet" onClick={handleCopyCode}>
                    复制代码
                  </button>
                  <button
                    type="button"
                    className="btn-quiet"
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

        {/* Panel 4: Dual-Track Transparent Decision Report (report.txt + Markdown) */}
        {activeTab === 'report' && (
          <div key={`report-${curVer}`} className="artifact-panel">
            <div className="artifact-toolbar" style={{ flexWrap: 'wrap', gap: 6 }}>
              <div className="role-filter-pills">
                <button
                  type="button"
                  className={`role-pill ${reportView === 'txt' ? 'active' : ''}`}
                  onClick={() => setReportView('txt')}
                >
                  report.txt (决策原因)
                </button>
                <button
                  type="button"
                  className={`role-pill ${reportView === 'md' ? 'active' : ''}`}
                  onClick={() => setReportView('md')}
                >
                  Markdown 摘要
                </button>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-quiet"
                  onClick={() => {
                    const base = meta?.filename.replace(/\.[^.]+$/, '') || 'dataset';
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
                    const base = meta?.filename.replace(/\.[^.]+$/, '') || 'dataset';
                    downloadBlob(`${base}_report.md`, engine.buildMarkdownReport(), 'text/markdown;charset=utf-8');
                    onToast(`已导出 ${base}_report.md`);
                  }}
                >
                  导出 .md
                </button>
                <button
                  type="button"
                  className="btn-quiet"
                  style={{ color: 'var(--accent)', borderColor: 'rgba(201, 100, 66, 0.36)' }}
                  onClick={handleExportDualTrack}
                >
                  双轨导出 (CSV+report.txt)
                </button>
              </div>
            </div>
            {reportView === 'txt' ? (
              <pre key="txt" className="code-viewer" style={{ whiteSpace: 'pre-wrap' }}>{plainReportText}</pre>
            ) : (
              <div key="md" className="report-box" dangerouslySetInnerHTML={{ __html: reportHtml }} />
            )}
          </div>
        )}

        {/* Panel 5: Cell-Level Diff Table */}
        {activeTab === 'diff' && diffData && (
          <div key={`diff-${curVer}`} className="artifact-panel">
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
                    style={{ accentColor: 'var(--accent)' }}
                  />
                  仅看变更行
                </label>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button type="button" className="btn-quiet" onClick={handleExportCsv}>
                  CSV
                </button>
                <button type="button" className="btn-quiet" onClick={handleExportXlsx}>
                  Excel
                </button>
                <button
                  type="button"
                  className="btn-quiet"
                  style={{ color: 'var(--accent)', borderColor: 'rgba(201, 100, 66, 0.36)' }}
                  onClick={handleExportDualTrack}
                >
                  双轨导出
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
                          <td style={{ color: r.split === 'test' ? 'var(--accent)' : 'var(--ink-muted)' }}>{r.split}</td>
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
                            )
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
      </div>
    </aside>
  );
}

import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Layers,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type { PrepRunResult } from '../prep/types';

interface RunTraceViewProps {
  result: PrepRunResult;
}

export function RunTraceView({ result }: RunTraceViewProps) {
  const [previewMode, setPreviewMode] = useState<'raw' | 'train' | 'test'>(
    result.success ? 'train' : 'raw'
  );

  const indCount = result.featureNamesOut.filter((f) => f.endsWith('__is_missing')).length;
  const leakCount = result.droppedColumns.filter((d) => d.role === 'suspected_leakage').length;

  return (
    <>
      {/* KPI Row */}
      <section className="kpi-grid" aria-label="关键指标概览">
        <div className="kpi-card">
          <div className="kpi-title">
            <span>契约校验与自修复</span>
            <span className={`badge ${result.success ? 'badge-ok' : 'badge-danger'}`}>
              {result.success ? '100% 通过' : '失败'}
            </span>
          </div>
          <div className="kpi-value tabular-nums mono">
            {result.success ? `${result.repairCount} 次修复后通过` : `${result.failureStage ?? '失败'}`}
          </div>
          <div className="kpi-sub tabular-nums">
            {result.architecture === 'iterative' ? '自修复闭环模式' : '单轮规划对照模式'} · 耗时 {result.durationMs} ms
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>防泄露切分 (先分后洗)</span>
            <span className="badge badge-ok">Test 0 行丢失</span>
          </div>
          <div className="kpi-value tabular-nums mono">
            {result.rawTrainRowsCount > 0 ? `${result.cleanTrainRowsCount} / ${result.cleanTestRowsCount}` : `${result.rawRowCount} 行`}
          </div>
          <div className="kpi-sub tabular-nums">
            Train 去重 -{result.trainDuplicatesRemoved} · 缺目标 -{result.trainTargetMissingRemoved} · Test 保全 {result.cleanTestRowsCount}/{result.rawTestRowsCount}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>训练集拦截列</span>
            <span className={`badge ${leakCount > 0 ? 'badge-danger' : 'badge-neutral'}`}>
              含 {leakCount} 处泄露
            </span>
          </div>
          <div className="kpi-value tabular-nums mono">{result.droppedColumns.length} 列</div>
          <div className="kpi-sub">
            {result.droppedColumns.length > 0
              ? result.droppedColumns.map((d) => d.column).slice(0, 3).join(', ')
              : '未发现高风险列'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>输出 ML 特征矩阵</span>
            <span className="badge badge-brand">{result.strategy}</span>
          </div>
          <div className="kpi-value tabular-nums mono">{result.featureNamesOut.length} 维</div>
          <div className="kpi-sub tabular-nums">
            含 {indCount} 个缺失指示列 · 平均 PSI {result.meanPsi.toFixed(4)}
          </div>
        </div>
      </section>

      {!result.success && (
        <div className="alert-box danger" role="alert">
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <strong>单轮规划在 [{result.failureStage}] 阶段触发数据契约拦截：</strong>
            <div style={{ marginTop: 4 }}>{result.failureReason}</div>
            <div style={{ marginTop: 6, opacity: 0.9 }}>
              对照验证：请将上方架构切换为 <strong>自修复闭环 (推荐)</strong> 后点击“运行预处理”，观察智能体如何仅凭异常与训练集报错样本自动定位并修通。
            </div>
          </div>
        </div>
      )}

      {/* Two-Column Main Detail */}
      <section className="two-col-grid">
        {/* Left: Repair & Execution Timeline */}
        <div className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">
                <GitBranch size={16} />
                状态流转与自修复轨迹
              </h2>
              <p className="panel-desc">严格执行 Inspect → Plan → Execute → Verify → Diagnose & Repair</p>
            </div>
            <span className="badge badge-neutral mono">{result.trace.length} steps</span>
          </div>

          <div className="timeline">
            {result.trace.map((step) => (
              <div key={step.iteration} className={`step-card ${step.passed ? 'passed' : 'failed'}`}>
                <div className="step-head">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: '0.82rem' }}>
                    {step.passed ? (
                      <CheckCircle2 size={15} color="var(--ok)" />
                    ) : (
                      <ShieldAlert size={15} color="var(--danger)" />
                    )}
                    <span className="mono">#{step.iteration + 1} · {step.stage}</span>
                  </div>
                  <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--ink-muted)' }}>
                    {step.durationMs} ms
                  </span>
                </div>

                {step.violations.length > 0 && (
                  <ul className="step-list">
                    {step.violations.map((v, i) => (
                      <li key={i}>
                        <strong className="mono">[{v.check}]</strong> {v.message}
                        {v.failingSamples.length > 0 && (
                          <span className="mono" style={{ display: 'block', color: 'var(--ink-muted)', marginTop: 2 }}>
                            Train 报错样本: {v.failingSamples.slice(0, 4).join(' | ')}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {step.patchesApplied.length > 0 && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <span style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--warn)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Wrench size={12} /> 自动诊断修复补丁:
                    </span>
                    {step.patchesApplied.map((p, i) => (
                      <span key={i} className="patch-chip">
                        + {p}
                      </span>
                    ))}
                  </div>
                )}

                {step.passed && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--ok)', marginTop: 4 }}>
                    所有契约检查通过：Train/Test 列完全对齐、零 NaN/Inf、Test 行数保留 {result.cleanTestRowsCount}/{result.rawTestRowsCount}。
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Right: Tier-1 vs Tier-2 Boundary & Matrix Preview */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          <div className="panel-card">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">
                  <Layers size={16} />
                  Tier-1 格式修复 vs Tier-2 统计假设边界
                </h2>
                <p className="panel-desc">无状态清洗双侧一致；任何分布估计严格限定在 Train 拟合</p>
              </div>
            </div>

            <div className="equal-two-grid" style={{ gap: 10 }}>
              <div className="step-card" style={{ margin: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.8rem', marginBottom: 6 }}>Tier-1 确定性规则 (零拟合)</div>
                <ul className="step-list" style={{ marginTop: 0 }}>
                  <li>分隔符 / 表头：<span className="mono">sep=&quot;{result.tier1?.delimiter ?? ','}&quot;, header={result.tier1?.headerRow ?? 0}</span></li>
                  <li>泛化抽取：科学计数法/单位=<span className="mono">{String(result.tier1?.extractScientificAndPrefixUnits ?? false)}</span>；欧式小数列=<span className="mono">{result.tier1?.decimalCommaCols.length ?? 0}</span></li>
                  <li>伪空值表：{result.tier1?.extraNullTokens.length ? result.tier1.extraNullTokens.join(', ') : '默认基准集合'}</li>
                  <li>多格式日期：<span className="mono">{String(result.tier1?.flexibleDatetimeParse ?? false)}</span></li>
                </ul>
              </div>

              <div className="step-card" style={{ margin: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.8rem', marginBottom: 6 }}>Tier-2 仅 Train 拟合算子</div>
                <ul className="step-list" style={{ marginTop: 0 }}>
                  <li>策略：<span className="mono">{result.strategy}</span></li>
                  <li>异常截尾：{result.strategy === 'traditional' ? 'Train 1.5×IQR 截尾' : '保留真实长尾极值'}</li>
                  <li>偏态/缩放：{result.strategy === 'robust_indicator' ? `Yeo-Johnson (${Object.keys(result.fittedModel?.yeoLambdas ?? {}).length} 列) + RobustScaler` : result.strategy === 'traditional' ? 'StandardScaler' : '未缩放'}</li>
                  <li>缺失信号：{result.strategy === 'robust_indicator' ? `保留 ${indCount} 个 __is_missing 指示列` : '仅填补不保留指示列'}</li>
                </ul>
              </div>
            </div>
          </div>

          <div className="panel-card">
            <div className="panel-head">
              <div>
                <h2 className="panel-title">数据切片预览</h2>
                <p className="panel-desc">前 10 行 / 前 8 列展示</p>
              </div>
              <div className="segmented">
                <button
                  type="button"
                  className={`seg-btn ${previewMode === 'raw' ? 'active' : ''}`}
                  onClick={() => setPreviewMode('raw')}
                >
                  原始输入 ({result.rawRowCount}×{result.rawColCount})
                </button>
                <button
                  type="button"
                  disabled={!result.success}
                  className={`seg-btn ${previewMode === 'train' ? 'active' : ''}`}
                  onClick={() => setPreviewMode('train')}
                >
                  Train 矩阵 ({result.cleanTrainRowsCount}×{result.featureNamesOut.length})
                </button>
                <button
                  type="button"
                  disabled={!result.success}
                  className={`seg-btn ${previewMode === 'test' ? 'active' : ''}`}
                  onClick={() => setPreviewMode('test')}
                >
                  Test 矩阵 ({result.cleanTestRowsCount}×{result.featureNamesOut.length})
                </button>
              </div>
            </div>

            {previewMode === 'raw' || !result.success ? (
              <div className="table-wrap">
                <table className="data-table mono tabular-nums">
                  <thead>
                    <tr>
                      <th>#</th>
                      {result.rawHeaders.slice(0, 8).map((h, i) => (
                        <th key={i}>{h || `(空列${i})`}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rawRowsPreview.slice(0, 10).map((row, rIdx) => (
                      <tr key={rIdx}>
                        <td>{rIdx + 1}</td>
                        {result.rawHeaders.slice(0, 8).map((_, cIdx) => (
                          <td key={cIdx}>{row[cIdx] ?? ''}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-wrap">
                <table className="data-table mono tabular-nums">
                  <thead>
                    <tr>
                      <th>#</th>
                      {result.featureNamesOut.slice(0, 7).map((col) => (
                        <th key={col}>{col}</th>
                      ))}
                      <th>{result.targetCol}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(previewMode === 'train' ? result.XTrainClean : result.XTestClean)
                      .slice(0, 10)
                      .map((row, rIdx) => {
                        const yArr = previewMode === 'train' ? result.yTrainClean : result.yTestRaw;
                        return (
                          <tr key={rIdx}>
                            <td>{rIdx + 1}</td>
                            {result.featureNamesOut.slice(0, 7).map((_, cIdx) => {
                              const v = row[cIdx];
                              return <td key={cIdx}>{Number.isInteger(v) ? v : v.toFixed(3)}</td>;
                            })}
                            <td style={{ fontWeight: 700 }}>{yArr[rIdx]}</td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

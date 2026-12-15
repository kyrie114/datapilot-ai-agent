import { useMemo, useState } from 'react';
import { CheckCircle2, ShieldAlert, ShieldCheck, Zap } from 'lucide-react';
import { runLiveAdversarialLeakageCheck } from '../prep/engine';
import type { AdversarialCheckResult, PrepRunResult } from '../prep/types';
import { EChartBox } from './EChartBox';

interface AuditViewProps {
  result: PrepRunResult;
}

export function AuditView({ result }: AuditViewProps) {
  const [advResult, setAdvResult] = useState<AdversarialCheckResult | null>(null);

  const mnarAndSkew = useMemo(
    () =>
      result.profiles.filter(
        (p) =>
          p.inferredRole !== 'id' &&
          p.inferredRole !== 'constant' &&
          p.inferredRole !== 'suspected_leakage' &&
          (p.informativeMissing || (p.skewness !== null && Math.abs(p.skewness) >= 1.0))
      ),
    [result.profiles]
  );

  const psiOption = useMemo(() => {
    const items = result.driftMetrics.slice(0, 12);
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 48, right: 20, top: 24, bottom: 48 },
      xAxis: {
        type: 'category',
        data: items.map((d) => d.feature),
        axisLabel: { rotate: 22, fontSize: 11, color: '#475569' },
      },
      yAxis: {
        type: 'value',
        name: 'PSI',
        nameTextStyle: { color: '#64748b', fontSize: 11 },
        splitLine: { lineStyle: { color: '#f1f5f9' } },
      },
      series: [
        {
          name: 'Train vs Test PSI',
          type: 'bar',
          barMaxWidth: 32,
          data: items.map((d) => ({
            value: d.psi,
            itemStyle: { color: d.psi >= 0.1 ? '#d97706' : '#2563eb', borderRadius: [4, 4, 0, 0] },
          })),
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: '#e11d48', width: 1.5 },
            data: [{ yAxis: 0.1, name: '轻微偏移线 0.10' }],
          },
        },
      ],
    };
  }, [result.driftMetrics]);

  return (
    <>
      {/* Adversarial Zero-Leakage Verifier */}
      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">
              <ShieldCheck size={17} color="var(--brand)" />
              实时零数据泄露对抗检验（fit(X_train) / transform(X_test) 隔离审计）
            </h2>
            <p className="panel-desc">
              在浏览器内存中对当前 X_test 注入 ×100,000 尺度偏移、空值、未见类别 &quot;__ADVERSARIAL_UNSEEN_TOKEN__&quot; 并倒序，检验冻结 Pipeline 是否零崩溃且丝毫不改 Train 参数。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-dark"
            disabled={!result.success}
            onClick={() => setAdvResult(runLiveAdversarialLeakageCheck(result))}
          >
            <Zap size={14} />
            运行对抗检验
          </button>
        </div>

        {advResult && (
          <div className={`alert-box ${advResult.passed ? 'ok' : 'danger'}`}>
            <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: 2 }} />
            <div>
              <strong>{advResult.passed ? '对抗检验通过（零数据泄露）：' : '对抗检验未通过：'}</strong>
              <span>{advResult.sampleNote}</span>
              <div className="mono" style={{ marginTop: 6, fontSize: '0.75rem' }}>
                mutated_test_rows={advResult.mutatedTestRows} | out_dim={advResult.outputFeatureCount} | nan={advResult.nanCountAfterMutation} | inf={advResult.infCountAfterMutation} | train_medians_unchanged={String(advResult.trainMediansUnchanged)}
              </div>
            </div>
          </div>
        )}
      </section>

      <section className="equal-two-grid">
        {/* Dropped & Leakage Table */}
        <div className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">
                <ShieldAlert size={16} color="var(--danger)" />
                泄露与冗余列拦截清单 (Train 侧判定)
              </h2>
              <p className="panel-desc">所有列删除决策严格冻结自训练集，防止验证/测试集泄露</p>
            </div>
            <span className="badge badge-danger mono">{result.droppedColumns.length} dropped</span>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>列名</th>
                  <th>判定类别</th>
                  <th>Train 单变量得分</th>
                  <th>拦截依据</th>
                </tr>
              </thead>
              <tbody>
                {result.droppedColumns.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--ink-muted)' }}>
                      当前数据集中未发现 ID、常量或高泄露列。
                    </td>
                  </tr>
                ) : (
                  result.droppedColumns.map((d) => (
                    <tr key={d.column}>
                      <td className="mono" style={{ fontWeight: 600 }}>{d.column}</td>
                      <td>
                        <span className={`badge ${d.role === 'suspected_leakage' ? 'badge-danger' : 'badge-neutral'}`}>
                          {d.role}
                        </span>
                      </td>
                      <td className="mono tabular-nums">
                        {d.leakageScore !== null ? d.leakageScore.toFixed(4) : '—'}
                      </td>
                      <td>{d.reason}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* MNAR & Heavy-Tail Skew Table */}
        <div className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">信息性缺失 (MNAR) 与偏态长尾诊断</h2>
              <p className="panel-desc">区分“可修复格式脏乱”与“携带预测信号的结构化缺失/长尾”</p>
            </div>
            <span className="badge badge-warn mono">{mnarAndSkew.length} 特征触发策略</span>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>特征列</th>
                  <th>缺失率</th>
                  <th>缺失与目标 |r|</th>
                  <th>偏度 |Skew|</th>
                  <th>当前策略处理</th>
                </tr>
              </thead>
              <tbody>
                {mnarAndSkew.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ color: 'var(--ink-muted)' }}>
                      未检测到高偏态或显著 MNAR 特征。
                    </td>
                  </tr>
                ) : (
                  mnarAndSkew.slice(0, 12).map((p) => {
                    const hasYeo = p.cleanName in (result.fittedModel?.yeoLambdas ?? {});
                    const hasInd = (result.fittedModel?.indicatorCols ?? []).includes(p.cleanName);
                    return (
                      <tr key={p.cleanName}>
                        <td className="mono" style={{ fontWeight: 600 }}>{p.cleanName}</td>
                        <td className="mono tabular-nums">{(p.missingRate * 100).toFixed(1)}%</td>
                        <td className="mono tabular-nums">
                          {p.missingTargetCorr !== null ? (
                            <span className={p.informativeMissing ? 'badge badge-warn' : ''}>
                              {Math.abs(p.missingTargetCorr).toFixed(3)}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="mono tabular-nums">
                          {p.skewness !== null ? Math.abs(p.skewness).toFixed(2) : '—'}
                        </td>
                        <td style={{ fontSize: '0.75rem' }}>
                          {result.strategy === 'robust_indicator'
                            ? `${hasInd ? '+__is_missing ' : ''}${hasYeo ? `YJ(λ=${result.fittedModel?.yeoLambdas[p.cleanName]})+Robust` : 'RobustScaler'}`
                            : result.strategy === 'traditional'
                              ? '1.5×IQR 截尾 + 丢弃缺失状态'
                              : '中位数填充 (无指示/无缩放)'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* PSI & KS Drift Chart */}
      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">变换后 Train vs Test 分布偏移监控（KS &amp; PSI）</h2>
            <p className="panel-desc">
              目标漂移 Δ={result.targetDriftAbs.toFixed(5)}（安全边界 ≤ 0.05） · 全数值特征平均 PSI={result.meanPsi.toFixed(4)} · 最大 PSI={result.maxPsi.toFixed(4)}
            </p>
          </div>
          <span className={`badge ${result.maxPsi < 0.25 ? 'badge-ok' : 'badge-warn'}`}>
            {result.maxPsi < 0.1 ? '分布极稳定 (PSI < 0.10)' : '轻度偏移关注'}
          </span>
        </div>

        {result.driftMetrics.length > 0 ? (
          <EChartBox option={psiOption} height={270} />
        ) : (
          <p style={{ color: 'var(--ink-muted)', fontSize: '0.82rem' }}>当前运行无可用数值特征漂移指标。</p>
        )}
      </section>
    </>
  );
}

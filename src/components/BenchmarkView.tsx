import { useMemo, useState } from 'react';
import { FlaskConical, Play } from 'lucide-react';
import pythonEvalRaw from '../data/python_eval_results.json';
import { runPrepAgent } from '../prep/engine';
import type { StrategyMode, WorkbenchDataset } from '../prep/types';
import { EChartBox } from './EChartBox';

interface BenchmarkViewProps {
  activeDataset: WorkbenchDataset;
}

interface LiveCompareRow {
  strategy: StrategyMode;
  label: string;
  success: boolean;
  outDims: number;
  indCount: number;
  yeoCount: number;
  meanPsi: number;
  durationMs: number;
}

export function BenchmarkView({ activeDataset }: BenchmarkViewProps) {
  const [liveRows, setLiveRows] = useState<LiveCompareRow[] | null>(null);

  const s1 = pythonEvalRaw.exp1_summary;
  const clsSum = pythonEvalRaw.exp2_classification_summary;
  const regSum = pythonEvalRaw.exp2_regression_summary;

  const archChartOpt = useMemo(
    () => ({
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, textStyle: { fontSize: 11, color: '#475569' } },
      grid: { left: 48, right: 16, top: 24, bottom: 42 },
      xAxis: {
        type: 'category',
        data: ['Dev (3 组)', 'Holdout 未见 (4 组)', '全集总计 (7 组)'],
        axisLabel: { color: '#475569', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        max: 110,
        axisLabel: { formatter: '{value}%', color: '#64748b' },
        splitLine: { lineStyle: { color: '#f1f5f9' } },
      },
      series: [
        {
          name: '单轮规划 (SinglePass)',
          type: 'bar',
          barMaxWidth: 34,
          itemStyle: { color: '#94a3b8', borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', formatter: '{c}%', fontSize: 11 },
          data: [
            Math.round(s1.SinglePass_dev.pass_rate * 100),
            Math.round(s1.SinglePass_holdout.pass_rate * 100),
            Math.round(s1.SinglePass_all.pass_rate * 100),
          ],
        },
        {
          name: '自修复闭环 (IterativeRepair)',
          type: 'bar',
          barMaxWidth: 34,
          itemStyle: { color: '#2563eb', borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', formatter: '{c}%', fontSize: 11 },
          data: [
            Math.round(s1.Iterative_dev.pass_rate * 100),
            Math.round(s1.Iterative_holdout.pass_rate * 100),
            Math.round(s1.Iterative_all.pass_rate * 100),
          ],
        },
      ],
    }),
    [s1]
  );

  const stratChartOpt = useMemo(
    () => ({
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, textStyle: { fontSize: 11, color: '#475569' } },
      grid: { left: 48, right: 16, top: 24, bottom: 42 },
      xAxis: {
        type: 'category',
        data: ['Naive 基线', 'Traditional (1.5×IQR)', 'Robust + Indicator (推荐)'],
        axisLabel: { color: '#475569', fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        min: 0.5,
        max: 0.95,
        splitLine: { lineStyle: { color: '#f1f5f9' } },
      },
      series: [
        {
          name: 'LR 均值 AUC',
          type: 'bar',
          barMaxWidth: 26,
          itemStyle: { color: '#3b82f6', borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', formatter: (p: { value: number }) => p.value.toFixed(3), fontSize: 10 },
          data: [clsSum.naive.mean_linear_auc, clsSum.traditional.mean_linear_auc, clsSum.robust_indicator.mean_linear_auc],
        },
        {
          name: 'LightGBM 均值 AUC',
          type: 'bar',
          barMaxWidth: 26,
          itemStyle: { color: '#0f172a', borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', formatter: (p: { value: number }) => p.value.toFixed(3), fontSize: 10 },
          data: [clsSum.naive.mean_gbdt_auc, clsSum.traditional.mean_gbdt_auc, clsSum.robust_indicator.mean_gbdt_auc],
        },
        {
          name: 'LR 正类 Recall',
          type: 'bar',
          barMaxWidth: 26,
          itemStyle: { color: '#059669', borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', formatter: (p: { value: number }) => p.value.toFixed(3), fontSize: 10 },
          data: [clsSum.naive.mean_linear_recall, clsSum.traditional.mean_linear_recall, clsSum.robust_indicator.mean_linear_recall],
        },
      ],
    }),
    [clsSum]
  );

  const handleRunLiveCompare = () => {
    const configs: Array<{ s: StrategyMode; label: string }> = [
      { s: 'naive', label: 'Naive 朴素基线' },
      { s: 'traditional', label: 'Traditional (1.5×IQR 截尾 + 标准缩放)' },
      { s: 'robust_indicator', label: 'Robust + Indicator (缺失指示 + Yeo-Johnson)' },
    ];
    const out: LiveCompareRow[] = configs.map(({ s, label }) => {
      const res = runPrepAgent(activeDataset, 'iterative', s);
      return {
        strategy: s,
        label,
        success: res.success,
        outDims: res.featureNamesOut.length,
        indCount: res.fittedModel?.indicatorCols.length ?? 0,
        yeoCount: Object.keys(res.fittedModel?.yeoLambdas ?? {}).length,
        meanPsi: res.meanPsi,
        durationMs: res.durationMs,
      };
    });
    setLiveRows(out);
  };

  return (
    <>
      <section className="equal-two-grid">
        <div className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">实验一：离线 Python 全量基准架构对比 (7 组)</h2>
              <p className="panel-desc">
                基于真实 Pandera + scikit-learn 评测（results.json）：IterativeRepair 在 4 组未见 Holdout 全部自修复通过
              </p>
            </div>
            <span className="badge badge-ok mono">4/4 自修复</span>
          </div>
          <EChartBox option={archChartOpt} height={270} />
        </div>

        <div className="panel-card">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">实验二：5 个分类集下游模型效用对比</h2>
              <p className="panel-desc">
                缺失指示 + 偏态稳健变换使 LogisticRegression AUC +0.0430、Recall +0.0513；LightGBM AUC +0.0171
              </p>
            </div>
            <span className="badge badge-brand">Robust + Indicator 胜出</span>
          </div>
          <EChartBox option={stratChartOpt} height={270} />
        </div>
      </section>

      {/* Live Browser 3-Strategy Comparison */}
      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">
              <FlaskConical size={16} color="var(--brand)" />
              当前数据集实时三策略对比（浏览器端实时运行）
            </h2>
            <p className="panel-desc">对「{activeDataset.name}」一键运行全部三种 Tier-2 策略，直观对比输出维度、缺失指示列、幂变换列与分布漂移</p>
          </div>
          <button type="button" className="btn btn-primary" onClick={handleRunLiveCompare}>
            <Play size={14} fill="currentColor" />
            立即对比 3 种策略
          </button>
        </div>

        {liveRows && (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>策略</th>
                  <th>契约结果</th>
                  <th>输出总特征维数</th>
                  <th>缺失指示列 (__is_missing)</th>
                  <th>Yeo-Johnson 偏态列</th>
                  <th>Train-Test 平均 PSI</th>
                  <th>浏览器耗时</th>
                </tr>
              </thead>
              <tbody>
                {liveRows.map((r) => (
                  <tr key={r.strategy}>
                    <td style={{ fontWeight: 600 }}>{r.label}</td>
                    <td>
                      <span className={`badge ${r.success ? 'badge-ok' : 'badge-danger'}`}>
                        {r.success ? '通过' : '失败'}
                      </span>
                    </td>
                    <td className="mono tabular-nums">{r.outDims}</td>
                    <td className="mono tabular-nums">{r.indCount}</td>
                    <td className="mono tabular-nums">{r.yeoCount}</td>
                    <td className="mono tabular-nums">{r.meanPsi.toFixed(4)}</td>
                    <td className="mono tabular-nums">{r.durationMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Full Python Offline Results Summary Table */}
      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">离线 Python 基准实测明细（results.json 原表）</h2>
            <p className="panel-desc">
              回归均值：Robust+Ind 在 LightGBM 达最低 RMSE={regSum.robust_indicator.mean_gbdt_rmse} (R²={regSum.robust_indicator.mean_gbdt_r2})；客观记录：线性生成特征的 holdout_04 上未幂变换的 Naive+Ridge (R²=0.8337) 优于 Yeo-Johnson+Ridge (R²=0.7159)。
            </p>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>数据集</th>
                <th>分组 / 任务</th>
                <th>策略</th>
                <th>特征维 (缺失指示)</th>
                <th>线性模型 (AUC / R²)</th>
                <th>LightGBM (AUC / R²)</th>
                <th>Mean PSI</th>
              </tr>
            </thead>
            <tbody>
              {pythonEvalRaw.exp2_details.map((row, idx) => {
                const isCls = row.task_type === 'classification';
                const linVal = isCls ? (row as { linear_auc: number }).linear_auc : (row as { linear_r2: number }).linear_r2;
                const gbVal = isCls ? (row as { gbdt_auc: number }).gbdt_auc : (row as { gbdt_r2: number }).gbdt_r2;
                return (
                  <tr key={idx} style={row.strategy === 'robust_indicator' ? { background: '#f8fffc' } : undefined}>
                    <td className="mono" style={{ fontWeight: row.strategy === 'robust_indicator' ? 700 : 400 }}>{row.dataset}</td>
                    <td>
                      <span className={`badge ${row.split_group === 'holdout' ? 'badge-warn' : 'badge-neutral'}`}>
                        {row.split_group} · {isCls ? '分类' : '回归'}
                      </span>
                    </td>
                    <td className="mono">{row.strategy}</td>
                    <td className="mono tabular-nums">{row.n_features_out} ({row.n_missing_indicators})</td>
                    <td className="mono tabular-nums">{Number(linVal).toFixed(4)}</td>
                    <td className="mono tabular-nums">{Number(gbVal).toFixed(4)}</td>
                    <td className="mono tabular-nums">{row.mean_psi.toFixed(4)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

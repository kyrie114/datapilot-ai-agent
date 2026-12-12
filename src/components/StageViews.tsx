import type * as echarts from 'echarts';
import { Download, Play } from 'lucide-react';
import type {
  AuditReport,
  EdaReport,
  ExplainReport,
  ModelConfig,
  PreprocessConfig,
  PreprocessResult,
  TaskType,
  TrainedBundle,
} from '../engine/types';
import { EChartBox } from './EChartBox';

// ---------------- Stage 1: Preprocess ----------------
export function PreprocessStageView(props: {
  datasetName: string;
  rawAudit: AuditReport;
  config: PreprocessConfig;
  result?: PreprocessResult;
  onConfigChange: (next: PreprocessConfig) => void;
  onRunPreprocess: () => void;
  onDownloadCsv: () => void;
}) {
  const { datasetName, rawAudit, config, result, onConfigChange, onRunPreprocess, onDownloadCsv } =
    props;
  const activeAudit = result ? result.afterAudit : rawAudit;

  return (
    <>
      <div className="stage-header-row">
        <div>
          <h2>数据质量审计与预处理</h2>
          <p className="stage-sub">
            当前数据集：{datasetName}（已完成类型推断、缺失审计与异常值诊断）
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {result && (
            <button type="button" className="btn-secondary" onClick={onDownloadCsv}>
              <Download size={14} /> 导出清洗后 CSV
            </button>
          )}
          <button type="button" className="btn-primary" onClick={onRunPreprocess}>
            <Play size={14} /> 执行预处理清洗
          </button>
        </div>
      </div>

      <div className="kpi-grid tabular-nums">
        <div className="kpi-card">
          <div className="kpi-label">样本规模（行 × 列）</div>
          <div className="kpi-value">
            {activeAudit.rowCount} × {activeAudit.columnCount}
          </div>
          <div className="kpi-note">
            {result
              ? `清洗前 ${result.beforeAudit.rowCount} × ${result.beforeAudit.columnCount}`
              : '原始载入规模'}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">缺失单元格</div>
          <div className="kpi-value">{activeAudit.totalMissingCells}</div>
          <div className="kpi-note">
            缺失率 {activeAudit.missingRatePct.toFixed(2)}%
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">完全重复行</div>
          <div className="kpi-value">{activeAudit.duplicateRowCount}</div>
          <div className="kpi-note">
            ID/常数列 {activeAudit.idLikeColumns.length + activeAudit.constantColumns.length} 个
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">特征类型构成</div>
          <div className="kpi-value">
            {activeAudit.numericColumns.length + activeAudit.binaryColumns.length}
          </div>
          <div className="kpi-note">
            连续 {activeAudit.numericColumns.length} / 二值 {activeAudit.binaryColumns.length} / 类别{' '}
            {activeAudit.categoricalColumns.length}
          </div>
        </div>
      </div>

      <div className="config-bar">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.dropDuplicates}
            onChange={(e) => onConfigChange({ ...config, dropDuplicates: e.target.checked })}
          />
          自动去重
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.dropIdAndConstant}
            onChange={(e) => onConfigChange({ ...config, dropIdAndConstant: e.target.checked })}
          />
          剔除 ID 与常数列
        </label>
        <label className="checkbox-label">
          <span>缺失填补：</span>
          <select
            className="select-control"
            style={{ height: 30 }}
            value={config.imputeMethod}
            onChange={(e) =>
              onConfigChange({
                ...config,
                imputeMethod: e.target.value as PreprocessConfig['imputeMethod'],
              })
            }
          >
            <option value="median">中位数 / 众数填补</option>
            <option value="mean">均值 / 众数填补</option>
            <option value="drop_rows">删除含缺失样本行</option>
          </select>
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.winsorizeIqr}
            onChange={(e) => onConfigChange({ ...config, winsorizeIqr: e.target.checked })}
          />
          1.5×IQR 异常截尾
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.encodeCategoricals}
            onChange={(e) => onConfigChange({ ...config, encodeCategoricals: e.target.checked })}
          />
          自动类别编码
        </label>
      </div>

      {result && (
        <div className="panel-card">
          <div className="panel-title-row">
            <h3>预处理执行流水日志</h3>
          </div>
          <ul className="log-list">
            {result.actionsLog.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="panel-card">
        <div className="panel-title-row">
          <h3>字段级统计审计表（前 24 列预览）</h3>
        </div>
        <div className="data-table-wrap">
          <table className="data-table tabular-nums">
            <thead>
              <tr>
                <th>字段名</th>
                <th>推断类型</th>
                <th>缺失数 (率)</th>
                <th>唯一值</th>
                <th>IQR 异常值</th>
                <th>均值 / 中位数</th>
                <th>范围 [Min, Max]</th>
              </tr>
            </thead>
            <tbody>
              {activeAudit.profiles.slice(0, 24).map((p) => (
                <tr key={p.name}>
                  <td style={{ fontWeight: 600 }}>{p.name}</td>
                  <td>{p.inferredType}</td>
                  <td>
                    {p.missingCount} ({(p.missingRate * 100).toFixed(1)}%)
                  </td>
                  <td>{p.uniqueCount}</td>
                  <td>{p.outlierCount}</td>
                  <td>
                    {p.mean !== undefined ? `${p.mean.toFixed(2)} / ${p.median?.toFixed(2)}` : '—'}
                  </td>
                  <td>
                    {p.min !== undefined ? `[${p.min.toFixed(2)}, ${p.max?.toFixed(2)}]` : p.sampleValues.join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

// ---------------- Stage 2: EDA ----------------
export function EdaStageView(props: {
  eda?: EdaReport;
  selectedFeature: string;
  onSelectFeature: (feat: string) => void;
  onRunEda: () => void;
}) {
  const { eda, selectedFeature, onSelectFeature, onRunEda } = props;

  if (!eda) {
    return (
      <div className="panel-card" style={{ textAlign: 'center', padding: '48px 20px' }}>
        <h3 style={{ margin: '0 0 8px', color: 'var(--brand-navy)' }}>尚未运行探索性数据分析</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--text-secondary)' }}>
          点击下方按钮或在左侧对话栏输入“执行 EDA 分析与共线性审计”。
        </p>
        <button type="button" className="btn-primary" onClick={onRunEda}>
          <Play size={14} /> 运行 EDA 探索分析
        </button>
      </div>
    );
  }

  const activeFeat = eda.distributions[selectedFeature]
    ? selectedFeature
    : eda.rankedAssociations[0]?.feature ?? '';
  const dist = eda.distributions[activeFeat];

  const distOption: echarts.EChartsCoreOption = dist
    ? {
        tooltip: { trigger: 'axis' },
        grid: { left: 48, right: 18, top: 36, bottom: 52 },
        legend: dist.positiveCounts ? { top: 4, data: ['正例 (y=1)', '阴性 (y=0)'] } : undefined,
        xAxis: {
          type: 'category',
          data: dist.bins,
          axisLabel: { rotate: dist.bins.length > 6 ? 28 : 0, fontSize: 11 },
        },
        yAxis: { type: 'value', name: '样本数' },
        series: dist.positiveCounts
          ? [
              {
                name: '阴性 (y=0)',
                type: 'bar',
                stack: 'total',
                data: dist.negativeCounts,
                itemStyle: { color: '#3b82f6' },
              },
              {
                name: '正例 (y=1)',
                type: 'bar',
                stack: 'total',
                data: dist.positiveCounts,
                itemStyle: { color: '#c84b31' },
              },
            ]
          : [
              {
                name: '频数',
                type: 'bar',
                data: dist.counts,
                itemStyle: { color: '#0d7377' },
              },
            ],
      }
    : {};

  const heatPoints: Array<[number, number, number]> = [];
  for (let i = 0; i < eda.heatmapFeatures.length; i++) {
    for (let j = 0; j < eda.heatmapFeatures.length; j++) {
      heatPoints.push([j, i, eda.correlationMatrix[i][j]]);
    }
  }

  const heatmapOption: echarts.EChartsCoreOption = {
    tooltip: {
      position: 'top',
      formatter: (p: { value: [number, number, number] }) => {
        const [colIdx, rowIdx, val] = p.value;
        return `${eda.heatmapFeatures[rowIdx]} vs ${eda.heatmapFeatures[colIdx]}: r = ${val}`;
      },
    },
    grid: { left: 72, right: 20, top: 18, bottom: 64 },
    xAxis: {
      type: 'category',
      data: eda.heatmapFeatures,
      axisLabel: { rotate: 38, fontSize: 10 },
    },
    yAxis: {
      type: 'category',
      data: eda.heatmapFeatures,
      axisLabel: { fontSize: 10 },
    },
    visualMap: {
      min: -1,
      max: 1,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 2,
      inRange: { color: ['#1d4ed8', '#f8fafc', '#c84b31'] },
    },
    series: [
      {
        type: 'heatmap',
        data: heatPoints,
        label: { show: eda.heatmapFeatures.length <= 10, fontSize: 9 },
      },
    ],
  };

  return (
    <>
      <div className="stage-header-row">
        <div>
          <h2>探索性数据分析 (EDA) 与共线性审计</h2>
          <p className="stage-sub">
            目标列 {eda.targetCol}（{eda.taskType === 'classification' ? '二分类' : '回归'}），分析{' '}
            {eda.featureCount} 个候选数值特征
          </p>
        </div>
        <button type="button" className="btn-secondary" onClick={onRunEda}>
          <Play size={14} /> 刷新 EDA
        </button>
      </div>

      <div className="kpi-grid tabular-nums">
        <div className="kpi-card">
          <div className="kpi-label">
            {eda.taskType === 'classification' ? '目标阳性占比' : '目标均值'}
          </div>
          <div className="kpi-value">
            {eda.taskType === 'classification'
              ? `${eda.targetSummary.positiveRate?.toFixed(1)}%`
              : eda.targetSummary.mean?.toFixed(2)}
          </div>
          <div className="kpi-note">
            {eda.taskType === 'classification'
              ? `正例 ${eda.targetSummary.positiveCount} / 阴性 ${eda.targetSummary.negativeCount}`
              : `中位数 ${eda.targetSummary.median?.toFixed(2)}`}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">最强单特征关联</div>
          <div className="kpi-value">{eda.rankedAssociations[0]?.feature ?? '—'}</div>
          <div className="kpi-note">
            |r| = {eda.rankedAssociations[0]?.score.toFixed(4) ?? '—'}
          </div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">高共线性对 (|r|≥0.6)</div>
          <div className="kpi-value">{eda.collinearityPairs.length}</div>
          <div className="kpi-note">提示树模型/正则降维必要性</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">显著关联特征 (p&lt;0.05)</div>
          <div className="kpi-value">
            {eda.rankedAssociations.filter((a) => a.pValueApprox < 0.05).length}
          </div>
          <div className="kpi-note">占总候选特征 {eda.featureCount} 个</div>
        </div>
      </div>

      <div className="two-col-grid">
        <div className="panel-card">
          <div className="panel-title-row">
            <h3>单特征分布与目标分组对比</h3>
            <select
              className="select-control"
              value={activeFeat}
              onChange={(e) => onSelectFeature(e.target.value)}
            >
              {Object.keys(eda.distributions).map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </div>
          <EChartBox option={distOption} height={310} />
        </div>

        <div className="panel-card">
          <div className="panel-title-row">
            <h3>Top 相关特征与目标相关性矩阵</h3>
          </div>
          <EChartBox option={heatmapOption} height={310} />
        </div>
      </div>

      <div className="two-col-grid">
        <div className="panel-card">
          <div className="panel-title-row">
            <h3>目标关联度排序 Top-10</h3>
          </div>
          <div className="data-table-wrap">
            <table className="data-table tabular-nums">
              <thead>
                <tr>
                  <th>排名</th>
                  <th>特征</th>
                  <th>相关强度 |r|</th>
                  <th>方向</th>
                  <th>近似 P 值</th>
                </tr>
              </thead>
              <tbody>
                {eda.rankedAssociations.slice(0, 10).map((a, idx) => (
                  <tr key={a.feature}>
                    <td>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{a.feature}</td>
                    <td>{a.score.toFixed(4)}</td>
                    <td>{a.direction === 'positive' ? '正向 (+)' : '负向 (-)'}</td>
                    <td>{a.pValueApprox < 1e-4 ? a.pValueApprox.toExponential(2) : a.pValueApprox.toFixed(4)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel-card">
          <div className="panel-title-row">
            <h3>多重共线性审计警报 (|Spearman r| ≥ 0.60)</h3>
          </div>
          {eda.collinearityPairs.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', margin: 0 }}>
              未检测到 |r| ≥ 0.60 的强共线性特征对，特征间独立性良好。
            </p>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table tabular-nums">
                <thead>
                  <tr>
                    <th>特征 A</th>
                    <th>特征 B</th>
                    <th>相关系数 r</th>
                  </tr>
                </thead>
                <tbody>
                  {eda.collinearityPairs.slice(0, 10).map((pair) => (
                    <tr key={`${pair.featureA}-${pair.featureB}`}>
                      <td style={{ fontWeight: 600 }}>{pair.featureA}</td>
                      <td style={{ fontWeight: 600 }}>{pair.featureB}</td>
                      <td>{pair.correlation.toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Stage 3: Modeling ----------------
export function ModelingStageView(props: {
  availableFeatures: string[];
  modelConfig: ModelConfig;
  bundle?: TrainedBundle;
  onConfigChange: (next: ModelConfig) => void;
  onRunModeling: (topK?: number) => void;
}) {
  const { availableFeatures, modelConfig, bundle, onConfigChange, onRunModeling } = props;

  const isCls = (bundle?.config.taskType ?? modelConfig.taskType) === 'classification';

  let chart1Option: echarts.EChartsCoreOption = {};
  let chart2Option: echarts.EChartsCoreOption = {};

  if (bundle && isCls) {
    const colors = ['#0f2942', '#0d7377', '#c84b31', '#64748b'];
    chart1Option = {
      tooltip: { trigger: 'item' },
      legend: { bottom: 2, type: 'scroll' },
      grid: { left: 54, right: 20, top: 20, bottom: 76 },
      xAxis: {
        type: 'value',
        name: 'FPR (1-特异性)',
        nameLocation: 'middle',
        nameGap: 25,
        min: 0,
        max: 1,
      },
      yAxis: {
        type: 'value',
        name: 'TPR (灵敏度)',
        nameLocation: 'middle',
        nameGap: 36,
        min: 0,
        max: 1,
      },
      series: [
        ...bundle.benchmarks.map((b, idx) => ({
          name: `${b.name} (AUC=${b.testClassification!.rocAuc.toFixed(3)})`,
          type: 'line',
          showSymbol: false,
          lineStyle: { width: b.isWinner ? 3 : 1.8, color: colors[idx % colors.length] },
          data: b.testClassification!.rocCurve.map((pt) => [pt.fpr, pt.tpr]),
        })),
        {
          name: '随机基线',
          type: 'line',
          showSymbol: false,
          lineStyle: { type: 'dashed', color: '#94a3b8', width: 1 },
          data: [
            [0, 0],
            [1, 1],
          ],
        },
      ],
    };

    const winCls = bundle.benchmarks[0].testClassification!;
    chart2Option = {
      tooltip: { trigger: 'axis' },
      legend: { bottom: 2, type: 'scroll' },
      grid: { left: 58, right: 20, top: 20, bottom: 76 },
      xAxis: {
        type: 'category',
        name: '风险阈值概率',
        nameLocation: 'middle',
        nameGap: 25,
        data: winCls.dcaCurve.map((d) => d.threshold.toFixed(2)),
      },
      yAxis: {
        type: 'value',
        name: '临床净获益',
        nameLocation: 'middle',
        nameGap: 40,
        min: -0.05,
      },
      series: [
        {
          name: `${bundle.winnerName} 净获益`,
          type: 'line',
          smooth: true,
          data: winCls.dcaCurve.map((d) => d.modelNetBenefit),
          lineStyle: { width: 2.5, color: '#0d7377' },
          itemStyle: { color: '#0d7377' },
        },
        {
          name: '全部干预',
          type: 'line',
          showSymbol: false,
          data: winCls.dcaCurve.map((d) => d.allNetBenefit),
          lineStyle: { type: 'dashed', color: '#c84b31', width: 1.5 },
        },
        {
          name: '均不干预',
          type: 'line',
          showSymbol: false,
          data: winCls.dcaCurve.map(() => 0),
          lineStyle: { type: 'dotted', color: '#64748b', width: 1.5 },
        },
      ],
    };
  } else if (bundle && !isCls) {
    const winReg = bundle.benchmarks[0].testRegression!;
    const vals = winReg.scatterPoints.flatMap((p) => [p.actual, p.predicted]);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    chart1Option = {
      tooltip: { trigger: 'item' },
      grid: { left: 62, right: 20, top: 20, bottom: 52 },
      xAxis: {
        type: 'value',
        name: '实际值',
        nameLocation: 'middle',
        nameGap: 26,
        min: minV,
        max: maxV,
      },
      yAxis: {
        type: 'value',
        name: '预测值',
        nameLocation: 'middle',
        nameGap: 42,
        min: minV,
        max: maxV,
      },
      series: [
        {
          name: '测试样本',
          type: 'scatter',
          symbolSize: 7,
          itemStyle: { color: '#0d7377', opacity: 0.78 },
          data: winReg.scatterPoints.map((p) => [p.actual, p.predicted]),
        },
        {
          name: '理想对角线',
          type: 'line',
          showSymbol: false,
          lineStyle: { type: 'dashed', color: '#c84b31' },
          data: [
            [minV, minV],
            [maxV, maxV],
          ],
        },
      ],
    };

    chart2Option = {
      tooltip: { trigger: 'axis' },
      grid: { left: 58, right: 20, top: 20, bottom: 48 },
      xAxis: {
        type: 'category',
        data: bundle.benchmarks.map((b) => b.name),
      },
      yAxis: {
        type: 'value',
        name: '5-Fold CV R²',
        nameLocation: 'middle',
        nameGap: 38,
      },
      series: [
        {
          type: 'bar',
          barWidth: '42%',
          data: bundle.benchmarks.map((b) => ({
            value: Number(b.cvPrimaryMean.toFixed(4)),
            itemStyle: { color: b.isWinner ? '#0d7377' : '#94a3b8' },
          })),
        },
      ],
    };
  }

  return (
    <>
      <div className="stage-header-row">
        <div>
          <h2>零泄漏自动建模与多模型交叉验证对比</h2>
          <p className="stage-sub">
            先按固定种子分层 7:3 划分训练/测试集，再在 5 折交叉验证折内独立填补缩放，严控数据泄漏
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn-secondary" onClick={() => onRunModeling(8)}>
            精简至 Top-8 特征重训
          </button>
          <button type="button" className="btn-primary" onClick={() => onRunModeling()}>
            <Play size={14} /> 训练并对比模型
          </button>
        </div>
      </div>

      <div className="config-bar tabular-nums">
        <label className="checkbox-label">
          <span>任务类型：</span>
          <select
            className="select-control"
            style={{ height: 30 }}
            value={modelConfig.taskType}
            onChange={(e) =>
              onConfigChange({ ...modelConfig, taskType: e.target.value as TaskType })
            }
          >
            <option value="classification">二分类 (Classification)</option>
            <option value="regression">连续回归 (Regression)</option>
          </select>
        </label>
        <label className="checkbox-label">
          <span>测试集比例：</span>
          <select
            className="select-control"
            style={{ height: 30 }}
            value={modelConfig.testRatio}
            onChange={(e) => onConfigChange({ ...modelConfig, testRatio: Number(e.target.value) })}
          >
            <option value={0.2}>20% (8:2)</option>
            <option value={0.3}>30% (7:3)</option>
          </select>
        </label>
        <span>
          当前纳入特征：<strong>{modelConfig.selectedFeatures.length}</strong> /{' '}
          {availableFeatures.length}
        </span>
      </div>

      {!bundle ? (
        <div className="panel-card" style={{ textAlign: 'center', padding: '44px 20px' }}>
          <p style={{ margin: '0 0 14px', color: 'var(--text-secondary)' }}>
            点击「训练并对比模型」或让左侧智能体调度 `train_and_compare_models` 工具启动 5 折交叉验证对比。
          </p>
          <button type="button" className="btn-primary" onClick={() => onRunModeling()}>
            <Play size={14} /> 立即开始多模型对比
          </button>
        </div>
      ) : (
        <>
          <div className="panel-card">
            <div className="panel-title-row">
              <h3>多模型 5 折交叉验证与独立测试集基准（CV 胜出：{bundle.winnerDisplayName}）</h3>
            </div>
            <div className="data-table-wrap">
              <table className="data-table tabular-nums">
                <thead>
                  {isCls ? (
                    <tr>
                      <th>模型</th>
                      <th>5-Fold CV AUC</th>
                      <th>CV Brier</th>
                      <th>测试集 AUC</th>
                      <th>PR-AUC</th>
                      <th>灵敏度</th>
                      <th>特异性</th>
                      <th>F1 分数</th>
                      <th>耗时</th>
                    </tr>
                  ) : (
                    <tr>
                      <th>模型</th>
                      <th>5-Fold CV R²</th>
                      <th>CV RMSE</th>
                      <th>测试集 R²</th>
                      <th>测试集 RMSE</th>
                      <th>测试集 MAE</th>
                      <th>Pearson r</th>
                      <th>耗时</th>
                    </tr>
                  )}
                </thead>
                <tbody>
                  {bundle.benchmarks.map((b) =>
                    isCls ? (
                      <tr key={b.name} className={b.isWinner ? 'winner-row' : undefined}>
                        <td>
                          {b.displayName} {b.isWinner ? '★ CV胜出' : ''}
                        </td>
                        <td>
                          {b.cvPrimaryMean.toFixed(4)} ± {b.cvPrimaryStd.toFixed(4)}
                        </td>
                        <td>{b.cvSecondaryMean.toFixed(4)}</td>
                        <td>{b.testClassification!.rocAuc.toFixed(4)}</td>
                        <td>{b.testClassification!.prAuc.toFixed(4)}</td>
                        <td>{b.testClassification!.sensitivity.toFixed(4)}</td>
                        <td>{b.testClassification!.specificity.toFixed(4)}</td>
                        <td>{b.testClassification!.f1.toFixed(4)}</td>
                        <td>{b.trainTimeMs} ms</td>
                      </tr>
                    ) : (
                      <tr key={b.name} className={b.isWinner ? 'winner-row' : undefined}>
                        <td>
                          {b.displayName} {b.isWinner ? '★ CV胜出' : ''}
                        </td>
                        <td>
                          {b.cvPrimaryMean.toFixed(4)} ± {b.cvPrimaryStd.toFixed(4)}
                        </td>
                        <td>{b.cvSecondaryMean.toFixed(2)}</td>
                        <td>{b.testRegression!.r2.toFixed(4)}</td>
                        <td>{b.testRegression!.rmse.toFixed(2)}</td>
                        <td>{b.testRegression!.mae.toFixed(2)}</td>
                        <td>{b.testRegression!.pearsonR.toFixed(4)}</td>
                        <td>{b.trainTimeMs} ms</td>
                      </tr>
                    )
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="two-col-grid">
            <div className="panel-card">
              <div className="panel-title-row">
                <h3>{isCls ? '测试集多模型 ROC 判别曲线' : '冠军模型测试集实际 vs 预测散点'}</h3>
              </div>
              <EChartBox option={chart1Option} height={310} />
            </div>
            <div className="panel-card">
              <div className="panel-title-row">
                <h3>{isCls ? '冠军模型决策曲线分析 (DCA 净获益)' : '多模型 5-Fold CV R² 对比'}</h3>
              </div>
              <EChartBox option={chart2Option} height={310} />
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ---------------- Stage 4: Explain ----------------
export function ExplainStageView(props: {
  bundle?: TrainedBundle;
  explain?: ExplainReport;
  selectedSampleIndex: number;
  onSelectSample: (idx: number) => void;
  onRunExplain: () => void;
}) {
  const { bundle, explain, selectedSampleIndex, onSelectSample, onRunExplain } = props;

  if (!bundle || !explain) {
    return (
      <div className="panel-card" style={{ textAlign: 'center', padding: '48px 20px' }}>
        <h3 style={{ margin: '0 0 8px', color: 'var(--brand-navy)' }}>尚未生成可解释性评估</h3>
        <p style={{ margin: '0 0 16px', color: 'var(--text-secondary)' }}>
          请先完成模型训练，再点击运行全局重要度与个案局部归因瀑布图计算。
        </p>
        <button type="button" className="btn-primary" onClick={onRunExplain}>
          <Play size={14} /> 运行模型评估与 SHAP 式归因
        </button>
      </div>
    );
  }

  const topGlobals = explain.globalImportances.slice(0, 10).slice().reverse();
  const globalBarOption: echarts.EChartsCoreOption = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 68, right: 24, top: 16, bottom: 48 },
    xAxis: {
      type: 'value',
      name: '平均绝对归因 (Mean |Attribution|)',
      nameLocation: 'middle',
      nameGap: 26,
    },
    yAxis: {
      type: 'category',
      data: topGlobals.map((g) => g.feature),
      axisLabel: { fontSize: 11 },
    },
    series: [
      {
        name: '均值绝对归因',
        type: 'bar',
        data: topGlobals.map((g) => ({
          value: Number(g.meanAbsAttribution.toFixed(5)),
          itemStyle: { color: g.directionCorr >= 0 ? '#c84b31' : '#0d7377' },
        })),
      },
    ],
  };

  const activeSample =
    explain.sampleExplanations.find((s) => s.sampleIndex === selectedSampleIndex) ??
    explain.sampleExplanations[0];

  const topContribs = activeSample.contributions.slice(0, 8);
  const waterfallOption: echarts.EChartsCoreOption = {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (params: Array<{ name: string; value: number }>) => {
        const p = params[0];
        const c = topContribs.find((x) => x.feature === p.name);
        return `${p.name} (值=${c?.featureValue.toFixed(3)})<br/>贡献度: ${
          p.value >= 0 ? '+' : ''
        }${p.value.toFixed(4)}`;
      },
    },
    grid: { left: 68, right: 24, top: 16, bottom: 48 },
    xAxis: {
      type: 'value',
      name: '相对基准期望值的特征贡献',
      nameLocation: 'middle',
      nameGap: 26,
    },
    yAxis: {
      type: 'category',
      data: topContribs
        .slice()
        .reverse()
        .map((c) => c.feature),
      axisLabel: { fontSize: 11 },
    },
    series: [
      {
        type: 'bar',
        data: topContribs
          .slice()
          .reverse()
          .map((c) => ({
            value: Number(c.contribution.toFixed(5)),
            itemStyle: { color: c.contribution >= 0 ? '#c84b31' : '#0d7377' },
          })),
      },
    ],
  };

  const winCls = bundle.benchmarks[0].testClassification;

  return (
    <>
      <div className="stage-header-row">
        <div>
          <h2>模型评估与全局 / 个案可解释性</h2>
          <p className="stage-sub">
            冠军模型：{explain.winnerDisplayName} · 概率加性闭合误差 {activeSample.additivityError.toExponential(2)}
          </p>
        </div>
        <button type="button" className="btn-secondary" onClick={onRunExplain}>
          <Play size={14} /> 重新计算归因
        </button>
      </div>

      <div className="kpi-grid tabular-nums">
        <div className="kpi-card">
          <div className="kpi-label">Top-{explain.topKFeatures.length} 贡献占比</div>
          <div className="kpi-value">{explain.topKCumulativeSharePct}%</div>
          <div className="kpi-note">核心特征：{explain.topKFeatures.slice(0, 3).join(', ')}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">基准预期输出 E[f(x)]</div>
          <div className="kpi-value">{activeSample.baseValue.toFixed(4)}</div>
          <div className="kpi-note">测试集背景队列均值</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">当前样本预测输出 f(x)</div>
          <div className="kpi-value">{activeSample.predictedValue.toFixed(4)}</div>
          <div className="kpi-note">真实标签 y = {activeSample.actualTarget}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">
            {winCls ? '测试集混淆矩阵 (TP/FP/TN/FN)' : '测试集 R² / RMSE'}
          </div>
          <div className="kpi-value">
            {winCls
              ? `${winCls.tp}/${winCls.fp}/${winCls.tn}/${winCls.fn}`
              : bundle.benchmarks[0].testRegression!.r2.toFixed(4)}
          </div>
          <div className="kpi-note">
            {winCls
              ? `Youden 冻结阈值 ${winCls.threshold.toFixed(3)}`
              : `RMSE ${bundle.benchmarks[0].testRegression!.rmse.toFixed(2)}`}
          </div>
        </div>
      </div>

      <div className="two-col-grid">
        <div className="panel-card">
          <div className="panel-title-row">
            <h3>全局特征重要度 Top-10（红=正相关推高 / 青=负相关降低）</h3>
          </div>
          <EChartBox option={globalBarOption} height={320} />
        </div>

        <div className="panel-card">
          <div className="panel-title-row">
            <h3>个案局部归因瀑布图</h3>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                className="prompt-btn"
                onClick={() => onSelectSample(explain.featuredLowRiskIndex)}
              >
                低风险典型
              </button>
              <button
                type="button"
                className="prompt-btn"
                onClick={() => onSelectSample(explain.featuredHighRiskIndex)}
              >
                高风险典型
              </button>
              <select
                className="select-control"
                style={{ height: 30 }}
                value={activeSample.sampleIndex}
                onChange={(e) => onSelectSample(Number(e.target.value))}
              >
                {explain.sampleExplanations.map((s) => (
                  <option key={s.sampleIndex} value={s.sampleIndex}>
                    样本 #{s.sampleIndex} (pred={s.predictedValue.toFixed(3)})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <EChartBox option={waterfallOption} height={320} />
        </div>
      </div>
    </>
  );
}

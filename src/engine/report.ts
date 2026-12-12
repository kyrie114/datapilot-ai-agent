import type {
  EdaReport,
  ExplainReport,
  PreprocessResult,
  TrainedBundle,
} from './types';

export function buildMarkdownReport(params: {
  datasetName: string;
  preprocess?: PreprocessResult;
  eda?: EdaReport;
  bundle?: TrainedBundle;
  explain?: ExplainReport;
}): string {
  const { datasetName, preprocess, eda, bundle, explain } = params;
  const lines: string[] = [];
  lines.push(`# DataPilot AI 自动数据分析与可解释建模报告`);
  lines.push(`- **数据集**：${datasetName}`);
  lines.push(`- **生成时间**：${new Date().toLocaleString('zh-CN')}`);
  lines.push('');

  if (preprocess) {
    lines.push('## 1. 数据审计与预处理');
    lines.push(
      `- 清洗前规模：${preprocess.beforeAudit.rowCount} 行 × ${preprocess.beforeAudit.columnCount} 列（缺失单元格 ${preprocess.beforeAudit.totalMissingCells} 个，重复行 ${preprocess.beforeAudit.duplicateRowCount} 条）`
    );
    lines.push(
      `- 清洗后规模：${preprocess.afterAudit.rowCount} 行 × ${preprocess.afterAudit.columnCount} 列（缺失单元格 ${preprocess.afterAudit.totalMissingCells} 个）`
    );
    lines.push('- 执行动作日志：');
    for (const act of preprocess.actionsLog) {
      lines.push(`  - ${act}`);
    }
    lines.push('');
  }

  if (eda) {
    lines.push('## 2. 探索性数据分析 (EDA)');
    lines.push(`- 目标列：\`${eda.targetCol}\`（任务类型：${eda.taskType === 'classification' ? '二分类' : '连续回归'}）`);
    if (eda.taskType === 'classification' && eda.targetSummary.positiveRate !== undefined) {
      lines.push(
        `- 正类分布：${eda.targetSummary.positiveCount} / ${eda.rowCount}（阳性率 ${eda.targetSummary.positiveRate.toFixed(2)}%）`
      );
    } else if (eda.targetSummary.mean !== undefined) {
      lines.push(
        `- 目标均值 ± 标准差：${eda.targetSummary.mean.toFixed(2)} ± ${eda.targetSummary.std?.toFixed(2)}，中位数 ${eda.targetSummary.median?.toFixed(2)}`
      );
    }
    lines.push(`- 高共线性特征对（|r| ≥ 0.60）：共 ${eda.collinearityPairs.length} 对`);
    for (const pair of eda.collinearityPairs.slice(0, 6)) {
      lines.push(`  - \`${pair.featureA}\` vs \`${pair.featureB}\`: r = ${pair.correlation.toFixed(3)}`);
    }
    lines.push('- 与目标相关性 Top-5 特征：');
    for (const item of eda.rankedAssociations.slice(0, 5)) {
      lines.push(`  - \`${item.feature}\`: |r| = ${item.score.toFixed(4)} (${item.direction})`);
    }
    lines.push('');
  }

  if (bundle) {
    lines.push('## 3. 零泄漏自动建模与交叉验证对比');
    lines.push(
      `- 划分策略：固定种子 seed=${bundle.config.seed}，分层划分训练集 ${bundle.trainTarget.length} 例 / 独立测试集 ${bundle.testTarget.length} 例，纳入 ${bundle.featureNames.length} 个特征。`
    );
    lines.push(`- CV 客观选定冠军模型：**${bundle.winnerDisplayName}**`);
    lines.push('');
    if (bundle.config.taskType === 'classification') {
      lines.push('| 模型 | 5-Fold CV AUC | 测试集 AUC | 灵敏度 | 特异性 | F1 | Brier |');
      lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: |');
      for (const b of bundle.benchmarks) {
        const tc = b.testClassification!;
        lines.push(
          `| ${b.displayName}${b.isWinner ? ' ★' : ''} | ${b.cvPrimaryMean.toFixed(4)} ± ${b.cvPrimaryStd.toFixed(4)} | ${tc.rocAuc.toFixed(4)} | ${tc.sensitivity.toFixed(4)} | ${tc.specificity.toFixed(4)} | ${tc.f1.toFixed(4)} | ${tc.brierScore.toFixed(4)} |`
        );
      }
    } else {
      lines.push('| 模型 | 5-Fold CV R² | 测试集 R² | 测试集 RMSE | 测试集 MAE |');
      lines.push('| :--- | :---: | :---: | :---: | :---: |');
      for (const b of bundle.benchmarks) {
        const tr = b.testRegression!;
        lines.push(
          `| ${b.displayName}${b.isWinner ? ' ★' : ''} | ${b.cvPrimaryMean.toFixed(4)} ± ${b.cvPrimaryStd.toFixed(4)} | ${tr.r2.toFixed(4)} | ${tr.rmse.toFixed(3)} | ${tr.mae.toFixed(3)} |`
        );
      }
    }
    lines.push('');
  }

  if (explain) {
    lines.push('## 4. 全局重要度与个体局部可解释性');
    lines.push(
      `- Top-${explain.topKFeatures.length} 关键特征：\`${explain.topKFeatures.join(', ')}\`（累计贡献度占 ${explain.topKCumulativeSharePct}%）`
    );
    const highCase = explain.sampleExplanations.find(
      (s) => s.sampleIndex === explain.featuredHighRiskIndex
    );
    if (highCase) {
      lines.push(
        `- 典型高风险测试样本 #${highCase.sampleIndex}：基准值 ${highCase.baseValue.toFixed(4)} → 预测输出 ${highCase.predictedValue.toFixed(4)}（加性校验误差 ${highCase.additivityError.toExponential(2)}）`
      );
      for (const c of highCase.contributions.slice(0, 5)) {
        lines.push(
          `  - \`${c.feature}\` = ${c.featureValue.toFixed(3)} → 归因 ${c.contribution >= 0 ? '+' : ''}${c.contribution.toFixed(4)}`
        );
      }
    }
  }

  return lines.join('\n');
}

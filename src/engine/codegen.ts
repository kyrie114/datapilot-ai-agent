import * as XLSX from 'xlsx';
import type { AuditSummary, CleaningStepRecord, DataRow } from './types';

export function generatePandasScript(datasetName: string, steps: CleaningStepRecord[]): string {
  const header = [
    '# ================================================================',
    `# CleanPilot AI 自动生成的数据清洗 Python 脚本`,
    `# 数据集：${datasetName}`,
    `# 清洗步骤数：${steps.length}`,
    '# ================================================================',
    'import numpy as np',
    'import pandas as pd',
    '',
    '# 请将 input_data.csv 替换为您的本地数据路径',
    'df = pd.read_csv("input_data.csv")',
    '',
  ];

  if (steps.length === 0) {
    header.push('# 尚未执行任何清洗步骤，请在左侧或顶部运行一键智能清洗。');
    return header.join('\n');
  }

  const body = steps.map((s) => s.pythonSnippet).join('\n\n');
  const footer = [
    '',
    '# 导出清洗完成后的规范数据表',
    'df.to_csv("cleaned_output.csv", index=False, encoding="utf-8-sig")',
    'print("清洗完成，最终规模:", df.shape)',
  ];

  return [...header, body, ...footer].join('\n');
}

export function generateCleaningReportMd(
  datasetName: string,
  initialAudit: AuditSummary,
  currentAudit: AuditSummary,
  steps: CleaningStepRecord[]
): string {
  const lines: string[] = [];
  lines.push('# CleanPilot AI 数据质量诊断与清洗审计报告');
  lines.push(`- **数据集**：${datasetName}`);
  lines.push(`- **生成时间**：${new Date().toLocaleString('zh-CN')}`);
  lines.push('');

  lines.push('## 1. 清洗前后数据质量对比');
  lines.push('| 质量维度 | 清洗前 | 清洗后 | 变化 |');
  lines.push('| :--- | :---: | :---: | :---: |');
  const rows: Array<[string, number, number]> = [
    ['综合质量评分 (0-100)', initialAudit.scores.overall, currentAudit.scores.overall],
    ['完整性 (Completeness)', initialAudit.scores.completeness, currentAudit.scores.completeness],
    ['唯一性 (Uniqueness)', initialAudit.scores.uniqueness, currentAudit.scores.uniqueness],
    ['一致性 (Consistency)', initialAudit.scores.consistency, currentAudit.scores.consistency],
    ['有效性 (Validity)', initialAudit.scores.validity, currentAudit.scores.validity],
    ['结构规范性 (Schema)', initialAudit.scores.schemaHygiene, currentAudit.scores.schemaHygiene],
    ['样本行数', initialAudit.rowCount, currentAudit.rowCount],
    ['字段列数', initialAudit.columnCount, currentAudit.columnCount],
    ['缺失单元格数', initialAudit.totalMissingCells, currentAudit.totalMissingCells],
    ['重复记录行数', initialAudit.duplicateRowCount, currentAudit.duplicateRowCount],
    ['IQR 离群异常值', initialAudit.outlierCells, currentAudit.outlierCells],
  ];
  for (const [label, b, a] of rows) {
    const diff = a - b;
    const diffStr = diff > 0 ? `+${diff}` : String(diff);
    lines.push(`| ${label} | ${b} | ${a} | ${diffStr} |`);
  }
  lines.push('');

  lines.push('## 2. 已执行清洗流水线日志');
  if (steps.length === 0) {
    lines.push('- 暂无已执行步骤。');
  } else {
    steps.forEach((s, idx) => {
      lines.push(
        `${idx + 1}. **${s.title}** (\`${s.toolName}\`)：${s.summary}（修改单元格 ${s.cellsChanged}，删除行 ${s.rowsRemoved}，移除列 ${s.colsRemoved}，重命名列 ${s.colsRenamed}）`
      );
    });
  }
  lines.push('');

  lines.push('## 3. 清洗后字段级统计摘要');
  lines.push('| 字段名 | 推断类型 | 缺失率 | 唯一值 | 异常值 | 均值 / 中位数 |');
  lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |');
  for (const c of currentAudit.columns) {
    const stat = c.mean !== undefined ? `${c.mean.toFixed(2)} / ${c.median?.toFixed(2)}` : '—';
    lines.push(
      `| ${c.name} | ${c.inferredType} | ${c.missingRatePct.toFixed(1)}% | ${c.uniqueCount} | ${c.outlierCount} | ${stat} |`
    );
  }

  return lines.join('\n');
}

export function exportRowsToCsv(columns: string[], rows: DataRow[]): string {
  const header = columns.join(',');
  const body = rows.map((r) =>
    columns
      .map((c) => {
        const val = r[c];
        if (val === null || val === undefined) return '';
        const s = String(val);
        return s.includes(',') || s.includes('"') || s.includes('\n')
          ? `"${s.replace(/"/g, '""')}"`
          : s;
      })
      .join(',')
  );
  return [header, ...body].join('\n');
}

export function exportRowsToXlsxBuffer(columns: string[], rows: DataRow[]): ArrayBuffer {
  const ordered = rows.map((r) => {
    const obj: Record<string, unknown> = {};
    for (const c of columns) obj[c] = r[c] ?? null;
    return obj;
  });
  const ws = XLSX.utils.json_to_sheet(ordered, { header: columns });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'CleanedData');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

import { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, FileJson, Table2 } from 'lucide-react';
import {
  buildAuditReportJson,
  generateStandalonePythonScript,
  matrixToCsv,
} from '../prep/codegen';
import type { PrepRunResult } from '../prep/types';

interface ExportViewProps {
  result: PrepRunResult;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportView({ result }: ExportViewProps) {
  const [copied, setCopied] = useState(false);

  const pythonScript = useMemo(() => generateStandalonePythonScript(result), [result]);
  const auditJson = useMemo(() => buildAuditReportJson(result), [result]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pythonScript);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <>
      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-title">
            <span>独立 Python 流水线</span>
            <FileCode2 size={15} color="var(--brand)" />
          </div>
          <div style={{ fontSize: '0.84rem', fontWeight: 700 }} className="mono">reproducible_pipeline.py</div>
          <div className="kpi-sub">零智能体依赖 · 内嵌分隔符/表头/空值/丢弃列与 sklearn 管线</div>
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={!result.success}
              onClick={() => triggerDownload(`reproducible_${result.datasetId}.py`, pythonScript, 'text/x-python;charset=utf-8')}
            >
              <Download size={14} /> 下载 .py 脚本
            </button>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>审计与契约报告</span>
            <FileJson size={15} color="var(--warn)" />
          </div>
          <div style={{ fontSize: '0.84rem', fontWeight: 700 }} className="mono">audit_report.json</div>
          <div className="kpi-sub">含 Train/Test 切分统计、泄露拦截依据、PSI/KS 与修复轨迹</div>
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn"
              style={{ width: '100%' }}
              onClick={() => triggerDownload(`audit_${result.datasetId}.json`, auditJson, 'application/json;charset=utf-8')}
            >
              <Download size={14} /> 下载审计 JSON
            </button>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>已变换训练集矩阵</span>
            <Table2 size={15} color="var(--ok)" />
          </div>
          <div style={{ fontSize: '0.84rem', fontWeight: 700 }} className="mono">
            X_train_clean.csv ({result.cleanTrainRowsCount}×{result.featureNamesOut.length})
          </div>
          <div className="kpi-sub">仅含训练集拟合输出 + 干净目标列 {result.targetCol}</div>
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn"
              style={{ width: '100%' }}
              disabled={!result.success}
              onClick={() =>
                triggerDownload(
                  `${result.datasetId}_X_train_clean.csv`,
                  matrixToCsv(result.featureNamesOut, result.XTrainClean, result.targetCol, result.yTrainClean),
                  'text/csv;charset=utf-8'
                )
              }
            >
              <Download size={14} /> 下载 Train CSV
            </button>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-title">
            <span>已变换测试集矩阵</span>
            <Table2 size={15} color="var(--ink-secondary)" />
          </div>
          <div style={{ fontSize: '0.84rem', fontWeight: 700 }} className="mono">
            X_test_clean.csv ({result.cleanTestRowsCount}×{result.featureNamesOut.length})
          </div>
          <div className="kpi-sub">严格 0 行丢失 · 由 Train 冻结 Pipeline 直接 transform</div>
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn"
              style={{ width: '100%' }}
              disabled={!result.success}
              onClick={() =>
                triggerDownload(
                  `${result.datasetId}_X_test_clean.csv`,
                  matrixToCsv(result.featureNamesOut, result.XTestClean, result.targetCol, result.yTestRaw),
                  'text/csv;charset=utf-8'
                )
              }
            >
              <Download size={14} /> 下载 Test CSV
            </button>
          </div>
        </div>
      </section>

      <section className="panel-card">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">可脱离智能体独立运行的 Python 代码预览</h2>
            <p className="panel-desc">仅依赖 numpy、pandas、scikit-learn，保留本次自修复探测出的全部规则与防泄露拟合边界</p>
          </div>
          <button type="button" className="btn" onClick={handleCopy}>
            {copied ? <Check size={14} color="var(--ok)" /> : <Copy size={14} />}
            {copied ? '已复制' : '复制代码'}
          </button>
        </div>

        <pre className="code-block">
          <code>{pythonScript}</code>
        </pre>
      </section>
    </>
  );
}

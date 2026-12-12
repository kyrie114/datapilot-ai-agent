import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runAgentTurn, type WorkspaceSnapshot } from '../src/agent/orchestrator';
import { runEda } from '../src/engine/eda';
import { runExplainability } from '../src/engine/explain';
import { trainAndBenchmarkModels } from '../src/engine/modeling';
import { auditDataset, runPreprocessing } from '../src/engine/preprocess';
import { buildMarkdownReport } from '../src/engine/report';
import type { DatasetPayload, LlmSettings } from '../src/engine/types';

function loadJsonDataset(filename: string): DatasetPayload {
  const p = path.resolve(process.cwd(), 'src', 'data', filename);
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as DatasetPayload;
}

async function main() {
  const aki = loadJsonDataset('aki_dataset.json');
  const house = loadJsonDataset('house_dataset.json');

  // 1. Test AKI End-to-End
  const akiAudit = auditDataset(aki.rows, aki.columns);
  assert.equal(akiAudit.rowCount, 256);
  assert.equal(akiAudit.columnCount, 47);
  assert.equal(akiAudit.totalMissingCells, 0);

  const akiPre = runPreprocessing(aki.rows, aki.columns, {
    dropDuplicates: true,
    dropIdAndConstant: true,
    imputeMethod: 'median',
    winsorizeIqr: false,
    encodeCategoricals: true,
    scalePreview: true,
    targetCol: 'y',
  });
  assert.equal(akiPre.afterAudit.rowCount, 256);

  const akiEda = runEda(akiPre.cleanedRows, akiPre.cleanedColumns, 'y', 'classification');
  assert.ok(akiEda.collinearityPairs.length >= 1, 'Expected collinearity pairs in AKI');

  const akiFeatures = akiPre.cleanedColumns.filter((c) => c !== 'y');
  const akiBundle = trainAndBenchmarkModels(akiPre.cleanedRows, {
    targetCol: 'y',
    taskType: 'classification',
    testRatio: 0.3,
    cvFolds: 5,
    seed: 42,
    selectedFeatures: akiFeatures,
  });

  const akiWinner = akiBundle.benchmarks[0];
  console.log('[AKI] Benchmarks:');
  for (const b of akiBundle.benchmarks) {
    console.log(
      `  - ${b.name}: CV_AUC=${b.cvPrimaryMean.toFixed(4)}, Test_AUC=${b.testClassification!.rocAuc.toFixed(4)}, Sens=${b.testClassification!.sensitivity.toFixed(4)}, Spec=${b.testClassification!.specificity.toFixed(4)}`
    );
    assert.ok(Number.isFinite(b.cvPrimaryMean), 'CV AUC finite');
    assert.ok(Number.isFinite(b.testClassification!.rocAuc), 'Test AUC finite');
  }
  assert.ok(
    akiWinner.testClassification!.rocAuc >= 0.8,
    `Expected AKI winner test AUC >= 0.80, got ${akiWinner.testClassification!.rocAuc}`
  );

  const akiExplain = runExplainability(akiBundle, 8);
  const maxAddErr = Math.max(...akiExplain.sampleExplanations.map((s) => s.additivityError));
  console.log(
    `[AKI] Explain Top-8: [${akiExplain.topKFeatures.join(', ')}] share=${akiExplain.topKCumulativeSharePct}% maxAddErr=${maxAddErr.toExponential(2)}`
  );
  assert.ok(maxAddErr < 1e-6, `Additivity error too high: ${maxAddErr}`);

  // 2. Test House Price End-to-End (Regression + Missing Values + Dates + ID)
  const houseAudit = auditDataset(house.rows, house.columns);
  assert.equal(houseAudit.rowCount, 400);
  assert.ok(houseAudit.totalMissingCells > 0, 'Expected missing cells in house dataset');

  const housePre = runPreprocessing(house.rows, house.columns, {
    dropDuplicates: true,
    dropIdAndConstant: true,
    imputeMethod: 'median',
    winsorizeIqr: true,
    encodeCategoricals: true,
    scalePreview: true,
    targetCol: 'price',
  });
  assert.equal(housePre.afterAudit.totalMissingCells, 0, 'Missing cells should be 0 after impute');
  assert.ok(!housePre.cleanedColumns.includes('id'), 'ID column should be dropped');

  const houseEda = runEda(housePre.cleanedRows, housePre.cleanedColumns, 'price', 'regression');
  assert.ok(houseEda.featureCount >= 5, 'Expected house EDA features');
  const houseFeatures = housePre.cleanedColumns.filter((c) => c !== 'price');
  const houseBundle = trainAndBenchmarkModels(housePre.cleanedRows, {
    targetCol: 'price',
    taskType: 'regression',
    testRatio: 0.3,
    cvFolds: 5,
    seed: 42,
    selectedFeatures: houseFeatures,
  });
  console.log('[House] Benchmarks:');
  for (const b of houseBundle.benchmarks) {
    console.log(
      `  - ${b.name}: CV_R2=${b.cvPrimaryMean.toFixed(4)}, Test_R2=${b.testRegression!.r2.toFixed(4)}, RMSE=${b.testRegression!.rmse.toFixed(2)}`
    );
    assert.ok(Number.isFinite(b.testRegression!.r2), 'House R2 finite');
  }

  const houseExplain = runExplainability(houseBundle, 5);
  const houseMaxErr = Math.max(...houseExplain.sampleExplanations.map((s) => s.additivityError));
  assert.ok(houseMaxErr < 1e-6, `House additivity error too high: ${houseMaxErr}`);

  // 3. Test ReAct Orchestrator with Natural Language Queries
  const initSnap: WorkspaceSnapshot = {
    datasetId: 'aki',
    datasetName: aki.name,
    columns: aki.columns,
    rows: aki.rows,
    targetCol: 'y',
    taskType: 'classification',
    preprocessConfig: {
      dropDuplicates: true,
      dropIdAndConstant: true,
      imputeMethod: 'median',
      winsorizeIqr: false,
      encodeCategoricals: true,
      scalePreview: true,
      targetCol: 'y',
    },
    modelConfig: {
      targetCol: 'y',
      taskType: 'classification',
      testRatio: 0.3,
      cvFolds: 5,
      seed: 42,
      selectedFeatures: akiFeatures,
    },
  };
  const llmDisabled: LlmSettings = {
    enabled: false,
    providerName: 'DeepSeek',
    baseUrl: '',
    apiKey: '',
    model: '',
  };

  const turn1 = await runAgentTurn({
    userQuery: '一键完成 AKI 全流程分析',
    snapshot: initSnap,
    llmSettings: llmDisabled,
  });
  assert.equal(turn1.toolCalls.length, 4);
  assert.ok(turn1.updatedState.trainedBundle);
  assert.ok(turn1.updatedState.explainReport);

  const md = buildMarkdownReport({
    datasetName: aki.name,
    preprocess: akiPre,
    eda: akiEda,
    bundle: akiBundle,
    explain: akiExplain,
  });
  assert.ok(md.includes('DataPilot AI'), 'Report should contain title');

  console.log('ALL ENGINE & AGENT INTEGRATION TESTS PASSED!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

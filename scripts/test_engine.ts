import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runLiveAdversarialLeakageCheck, runPrepAgent } from '../src/prep/engine';
import { generateStandalonePythonScript } from '../src/prep/codegen';
import type { WorkbenchDataset } from '../src/prep/types';

const dataPath = path.resolve(process.cwd(), 'src/data/workbench_datasets.json');
const datasets = JSON.parse(fs.readFileSync(dataPath, 'utf-8')) as WorkbenchDataset[];

let passed = 0;

for (const ds of datasets) {
  const sp = runPrepAgent(ds, 'single', 'robust_indicator');
  const ir = runPrepAgent(ds, 'iterative', 'robust_indicator');

  if (ds.group === 'dev') {
    assert.equal(sp.success, true, `Dev ${ds.id} should pass SinglePass`);
    assert.equal(ir.success, true, `Dev ${ds.id} should pass IterativeRepair`);
  } else if (ds.group === 'holdout') {
    assert.equal(sp.success, false, `Holdout ${ds.id} must fail SinglePass to prove real difficulty`);
    assert.equal(ir.success, true, `Holdout ${ds.id} must self-repair & pass IterativeRepair: ${ir.failureReason}`);
    assert.equal(ir.repairedFromFailure, true);
    assert.ok(ir.repairCount >= 1, `Holdout ${ds.id} must record >=1 repair`);
    assert.ok(
      ir.featureNamesOut.length <= 40,
      `Holdout ${ds.id} feature count (${ir.featureNamesOut.length}) unexpectedly high — check numeric downgrade!`
    );
  }

  // Test row preservation
  assert.equal(ir.cleanTestRowsCount, ir.rawTestRowsCount, `${ds.id} must never drop test rows`);

  // Adversarial zero-leakage check
  const adv = runLiveAdversarialLeakageCheck(ir);
  assert.equal(adv.passed, true, `Adversarial check failed on ${ds.id}: ${adv.sampleNote}`);
  assert.equal(adv.nanCountAfterMutation, 0);
  assert.equal(adv.infCountAfterMutation, 0);

  // Leakage interception checks
  const droppedNames = new Set(ir.droppedColumns.map((d) => d.column));
  if (ds.id === 'clinical_aki_dirty') {
    assert.ok(droppedNames.has('post_aki_dialysis_flag'), 'AKI leakage col must be dropped');
  } else if (ds.id === 'house_price_dirty') {
    assert.ok(droppedNames.has('closing_tax_10pct'), 'House leakage col must be dropped');
  } else if (ds.id === 'holdout_02_euro_churn') {
    assert.ok(droppedNames.has('refund_reason_after_churn'), 'Churn leakage col must be dropped');
  }

  // Standalone python export sanity
  const py = generateStandalonePythonScript(ir);
  assert.ok(py.includes('ColumnTransformer'), 'Exported Python must use sklearn ColumnTransformer');
  assert.ok(!py.includes('undefined'), 'Exported Python must not contain JS undefined');

  console.log(
    `[OK] ${ds.id} (${ds.group}): Single=${sp.success ? 'PASS' : `FAIL@${sp.failureStage}`} | Iter=PASS (repairs=${ir.repairCount}, out=${ir.featureNamesOut.length} dims, meanPSI=${ir.meanPsi}, adv=PASS)`
  );
  passed += 1;
}

console.log(`ALL ${passed}/${datasets.length} BROWSER PREPAGENT DATASETS VERIFIED!`);

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatumSnapshotEngine } from '../src/datum/snapshotEngine';
import type { GuardrailsConfig } from '../src/datum/types';
import { generateStandalonePythonScript } from '../src/prep/codegen';
import { runLiveAdversarialLeakageCheck, runPrepAgent } from '../src/prep/engine';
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

// --- Verify DatumSnapshotEngine end-to-end ---
const guardrails: GuardrailsConfig = {
  protectTarget: true,
  protectBinary: true,
  noTestRowDelete: true,
  interceptLeakage: true,
  skewThreshold: 1.5,
  maxSteps: 6,
};

const holdoutEr = datasets.find((d) => d.id === 'holdout_01_er_semicolon');
assert.ok(holdoutEr, 'holdout_01_er_semicolon must exist in workbench_datasets.json');

const engine = new DatumSnapshotEngine();
const loadRes = engine.loadFromRawCsv(
  `${holdoutEr.id}.csv`,
  holdoutEr.rawCsv,
  holdoutEr.targetCol,
  holdoutEr.taskType
);
assert.equal(loadRes.ok, true, `Holdout ER load failed: ${loadRes.error}`);
assert.equal(loadRes.ingestionRepaired, true, 'Holdout ER semicolon format must trigger ingestion auto-repair');

const profile = engine.inspectDataset(guardrails.skewThreshold);
assert.equal(profile.ok, true);
assert.ok(profile.trainRows > 0 && profile.testRows > 0, 'Train/Test split must populate both partitions');

const plan = engine.buildSuggestedPlan(profile, 'robust_indicator', guardrails);
assert.ok(plan.length >= 2, `Expected >=2 suggested plan steps, got ${plan.length}`);

let latestVer = 'v0';
for (const step of plan) {
  const execRes = engine.executePlanStep(step, guardrails, 'robust_indicator');
  assert.equal(execRes.ok, true, `Plan step ${step.id} failed: ${execRes.errorMsg}`);
  if (execRes.version) latestVer = execRes.version;
}
assert.notEqual(latestVer, 'v0', 'Executing plan must advance snapshot version beyond v0');

// Guardrail test: protectTarget must block dropping or mutating target column
const targetReject = engine.executeCustomPython(
  `df.drop(columns=['${holdoutEr.targetCol}'], inplace=True)`,
  'Illegal drop target',
  guardrails
);
assert.equal(targetReject.ok, false, 'protectTarget guardrail must reject dropping target column');

// Guardrail test: protectBinary must block scaling binary column if present
const metaAfterPlan = engine.getMetaBundle();
assert.ok(metaAfterPlan, 'MetaBundle must be available after plan execution');
if (metaAfterPlan.roles.binaryCols.length > 0) {
  const binCol = metaAfterPlan.roles.binaryCols[0];
  const binReject = engine.executeCustomPython(
    `df['${binCol}'] = StandardScaler().fit_transform(df[['${binCol}']])`,
    'Illegal scale binary',
    guardrails
  );
  assert.equal(binReject.ok, false, `protectBinary guardrail must reject scaling binary col ${binCol}`);
}

// Adversarial zero-leakage test on DatumSnapshotEngine
const datumAdv = engine.runAdversarialTest();
assert.equal(datumAdv.passed, true, `DatumSnapshotEngine adversarial test failed: ${datumAdv.note}`);
assert.equal(datumAdv.nanCount, 0);
assert.equal(datumAdv.infCount, 0);
assert.equal(datumAdv.trainParamsIntact, true);

// Viz, Diff, Script & Rollback checks
const targetVizCol = metaAfterPlan.hotCols[0]?.col || metaAfterPlan.numericCols[0];
assert.ok(targetVizCol, 'At least one numeric column must exist for viz');
const viz = engine.getColumnViz(targetVizCol);
assert.equal(viz.ok, true);
assert.equal(viz.after.empty, false);
const cleanBeforeCol = metaAfterPlan.roles.continuousCols.find((c) => !engine.getColumnViz(c).before.empty);
if (cleanBeforeCol) {
  assert.equal(engine.getColumnViz(cleanBeforeCol).before.empty, false);
}

const diff = engine.getDiffPage(0, 20, '', false, 'all');
assert.ok(diff.rows.length > 0, 'Diff page must return rows');

const standalonePy = engine.buildReproducibleScript('robust_indicator');
assert.ok(standalonePy.includes('train_test_split'), 'SnapshotEngine script must include train_test_split');

const rb = engine.rollbackSnapshot('v0');
assert.equal(rb.ok, true, 'Rollback to v0 must succeed');
assert.equal(engine.getMetaBundle()?.currentIdx, 0, 'After rollback to v0 currentIdx must be 0');

console.log(
  `[OK] DatumSnapshotEngine verified (${holdoutEr.id}: ingestionRepaired=true, plan=${plan.length} steps -> ${latestVer}, guardrails=PASS, adv=PASS, rollback=v0)`
);
console.log(`ALL ${passed}/${datasets.length} STATELESS DATASETS + SNAPSHOT ENGINE VERIFIED!`);

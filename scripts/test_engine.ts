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

// Verify ml_split categorical encoding + report.txt on holdout_02_euro_churn
const holdoutChurn = datasets.find((d) => d.id === 'holdout_02_euro_churn');
assert.ok(holdoutChurn, 'holdout_02_euro_churn must exist');
const mlEng = new DatumSnapshotEngine();
const mlLoad = mlEng.loadFromRawCsv(`${holdoutChurn.id}.csv`, holdoutChurn.rawCsv, holdoutChurn.targetCol, holdoutChurn.taskType, 'ml_split');
assert.equal(mlLoad.ok, true);
const mlProfile = mlEng.inspectDataset(guardrails.skewThreshold);
assert.ok(mlProfile.roles.categoricalCols.length > 0, 'Churn dataset should have categorical columns before encoding');
const mlPlan = mlEng.buildSuggestedPlan(mlProfile, 'robust_indicator', guardrails);
assert.ok(mlPlan.some((s) => s.stepKind === 'encode_categorical'), 'Plan must propose encode_categorical step');
for (const step of mlPlan) {
  const er = mlEng.executePlanStep(step, guardrails, 'robust_indicator');
  assert.equal(er.ok, true, `ML step ${step.id} failed: ${er.errorMsg}`);
}
const mlMeta = mlEng.getMetaBundle()!;
assert.equal(mlMeta.roles.categoricalCols.length, 0, 'After encode_categorical zero non-target categorical cols should remain');
assert.ok(mlMeta.decisionCount >= 3, 'Decision log must record multi-step rationales');
const mlAdv = mlEng.runAdversarialTest();
assert.equal(mlAdv.passed, true, `Encoded ML adversarial test failed: ${mlAdv.note}`);
const mlReportTxt = mlEng.buildPlainTextReport('robust_indicator');
assert.ok(mlReportTxt.includes('[二、为什么这样处理？逐步决策日志'), 'report.txt must include decision rationale section');

// Verify full_table direct cleaning mode WITHOUT targetCol + traditional IQR capping + One-Hot encoding
const syntheticCsv = [
  'name,city,age,spend,signup_date',
  'Alice,Beijing,25,120.5,2024-01-05',
  'Bob,Shanghai,29,140.0,2024/02/11',
  'Alice,Beijing,25,120.5,2024-01-05',
  'Charlie,Beijing,NA,999999.0,2024-03-19',
  'Diana,Shenzhen,31,135.2,2024-04-02',
  'Evan,Guangzhou,27,128.4,2024-05-10',
  'Frank,Chengdu,34,142.1,2024-06-15',
].join('\n');
const fullEng = new DatumSnapshotEngine();
const fullLoad = fullEng.loadFromRawCsv('synthetic_full.csv', syntheticCsv, '', 'classification', 'full_table');
assert.equal(fullLoad.ok, true, `full_table load failed: ${fullLoad.error}`);
const fullProfile = fullEng.inspectDataset(1.5);
assert.equal(fullProfile.testRows, 0, 'full_table mode must keep all rows in train/full pool');
assert.ok(fullProfile.trainDuplicates >= 1, 'Synthetic data duplicate row must be detected');
const fullPlan = fullEng.buildSuggestedPlan(fullProfile, 'traditional', guardrails);
assert.ok(fullPlan.some((s) => s.stepKind === 'encode_categorical'), 'full_table plan must include encode_categorical');
for (const step of fullPlan) {
  const er = fullEng.executePlanStep(step, guardrails, 'traditional');
  assert.equal(er.ok, true, `full_table step ${step.id} failed: ${er.errorMsg}`);
}
const fullMeta = fullEng.getMetaBundle()!;
assert.equal(fullMeta.splitMode, 'full_table');
assert.equal(fullMeta.roles.categoricalCols.length, 0, 'full_table must encode categoricals into numeric columns');
assert.equal(fullMeta.snapshots[fullMeta.currentIdx].shape[0], 6, 'full_table dedup must remove the 1 duplicate row (7 -> 6)');
assert.equal(fullEng.runAdversarialTest().passed, true);
const fullReportTxt = fullEng.buildPlainTextReport('traditional');
assert.ok(fullReportTxt.includes('整表直接清洗模式'), 'report.txt must identify full_table mode');
assert.ok(fullReportTxt.includes('IQR') || fullReportTxt.includes('封顶'), 'report.txt must explain outlier capping rationale');
assert.ok(fullEng.buildReproducibleScript('traditional').includes('cleaned_dataset.csv'), 'full_table script must write cleaned_dataset.csv');

console.log(
  `[OK] DatumSnapshotEngine verified (${holdoutEr.id}: plan=${plan.length} -> ${latestVer}; ${holdoutChurn.id}: encode_categorical + report.txt; full_table: 7->6 dedup + IQR capping + OHE)`
);

// Universal dataset adaptation checks on real external archive CSVs (if present)
const archiveDir = path.resolve(process.cwd(), '../archive');
const sleepCsvPath = path.join(archiveDir, 'Sleep_health_and_lifestyle_dataset.csv');
if (fs.existsSync(sleepCsvPath)) {
  const sleepRaw = fs.readFileSync(sleepCsvPath, 'utf-8');
  const sleepEng = new DatumSnapshotEngine();
  const sLoad = sleepEng.loadFromRawCsv('Sleep_health_and_lifestyle_dataset.csv', sleepRaw, '', 'classification', 'full_table');
  assert.equal(sLoad.ok, true, `Sleep CSV load failed: ${sLoad.error}`);
  const sProf = sleepEng.inspectDataset(1.5);
  assert.ok(sProf.compositePairCols.includes('Blood Pressure'), 'Sleep dataset must auto-detect Blood Pressure as composite_pair');
  assert.ok(sProf.roles.idCols.includes('Person ID'), 'Sleep dataset must auto-detect Person ID as id');
  const sPlan = sleepEng.buildSuggestedPlan(sProf, 'robust_indicator', guardrails);
  for (const st of sPlan) {
    const er = sleepEng.executePlanStep(st, guardrails, 'robust_indicator');
    assert.equal(er.ok, true, `Sleep step ${st.id} failed: ${er.errorMsg}`);
  }
  const sMeta = sleepEng.getMetaBundle()!;
  assert.ok(sMeta.columns.includes('blood_pressure__part1'), 'Composite Blood Pressure must split into blood_pressure__part1');
  assert.ok(sMeta.columns.includes('blood_pressure__part2'), 'Composite Blood Pressure must split into blood_pressure__part2');
  assert.ok(!sMeta.columns.includes('Person ID'), 'Person ID must be dropped');
  assert.equal(sMeta.roles.categoricalCols.length, 0, 'All categorical columns in Sleep CSV must be encoded');
  assert.equal(sleepEng.runAdversarialTest().passed, true);
  console.log(`[OK] Universal Sleep CSV verified (374 rows, composite split + ID drop + OHE -> ${sMeta.columns.length} cols)`);
}

const depCsvPath = path.join(archiveDir, 'Student_Depression_Dataset.csv');
if (fs.existsSync(depCsvPath)) {
  const depRaw = fs.readFileSync(depCsvPath, 'utf-8');
  const depEng = new DatumSnapshotEngine();
  const dLoad = depEng.loadFromRawCsv('Student_Depression_Dataset.csv', depRaw, 'Depression', 'classification', 'ml_split');
  assert.equal(dLoad.ok, true, `Student Depression CSV load failed: ${dLoad.error}`);
  const dProf = depEng.inspectDataset(1.5);
  assert.ok(dProf.trainRows > 3000 && dProf.testRows > 1000, '75/25 split must cover 4464 rows');
  const dPlan = depEng.buildSuggestedPlan(dProf, 'robust_indicator', guardrails);
  for (const st of dPlan) {
    const er = depEng.executePlanStep(st, guardrails, 'robust_indicator');
    assert.equal(er.ok, true, `Depression step ${st.id} failed: ${er.errorMsg}`);
  }
  const dMeta = depEng.getMetaBundle()!;
  assert.equal(dMeta.roles.categoricalCols.length, 0);
  const dAudit = depEng.getAuditBundle()!;
  assert.ok(dAudit.targetDriftAbs <= 0.05, 'String binary target Depression must have zero/minimal drift');
  assert.equal(depEng.runAdversarialTest().passed, true);
  console.log(`[OK] Universal Student Depression CSV verified (4464 rows, string target='Depression' -> ${dMeta.columns.length} cols, adv=PASS)`);
}

console.log(`ALL ${passed}/${datasets.length} STATELESS DATASETS + DUAL-MODE & UNIVERSAL ENGINE VERIFIED!`);

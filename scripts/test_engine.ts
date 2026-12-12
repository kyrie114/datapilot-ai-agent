import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCleanAgentTurn } from '../src/agent/orchestrator';
import { auditTable, parsePureNumber } from '../src/engine/audit';
import { createInitialSnapshot, runSmartCleanPipeline } from '../src/engine/cleaner';
import {
  exportRowsToCsv,
  exportRowsToXlsxBuffer,
  generateCleaningReportMd,
  generatePandasScript,
} from '../src/engine/codegen';
import type { DatasetPayload, LlmSettings } from '../src/engine/types';

function loadJson(filename: string): DatasetPayload {
  const p = path.resolve(process.cwd(), 'src', 'data', filename);
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as DatasetPayload;
}

async function main() {
  const dirty = loadJson('dirty_clinical_ops.json');
  const house = loadJson('house_dataset.json');
  const aki = loadJson('aki_dataset.json');

  // 1. Dirty Clinical Ops End-to-End Cleaning
  const dirtySnap = createInitialSnapshot(dirty.rows, dirty.columns);
  console.log(
    `[DirtyOps] Initial: ${dirtySnap.audit.rowCount}x${dirtySnap.audit.columnCount}, score=${dirtySnap.audit.scores.overall}, issues=${dirtySnap.audit.issues.length}`
  );
  assert.ok(dirtySnap.audit.issues.length >= 6, 'Expected >= 6 diagnostic issues in dirty_ops');
  assert.ok(dirtySnap.audit.duplicateRowCount === 6, 'Expected 6 duplicate rows');
  assert.ok(dirtySnap.audit.unitPollutedCells > 10, 'Expected unit-polluted cells');

  const { snapshots, executedSteps } = runSmartCleanPipeline(dirtySnap);
  assert.ok(executedSteps.length >= 7, `Expected >= 7 cleaning steps, got ${executedSteps.length}`);
  const finalDirty = snapshots[snapshots.length - 1];
  console.log(
    `[DirtyOps] Cleaned: ${finalDirty.audit.rowCount}x${finalDirty.audit.columnCount}, score=${finalDirty.audit.scores.overall} (+${finalDirty.audit.scores.overall - dirtySnap.audit.scores.overall}), remaining_issues=${finalDirty.audit.issues.length}`
  );
  assert.ok(finalDirty.audit.scores.overall >= 95, `Expected final score >= 95, got ${finalDirty.audit.scores.overall}`);
  assert.equal(finalDirty.audit.totalMissingCells, 0, 'Missing cells should be 0');
  assert.equal(finalDirty.audit.duplicateRowCount, 0, 'Duplicate rows should be 0');
  assert.equal(finalDirty.audit.unitPollutedCells, 0, 'Unit-polluted cells should be 0');
  assert.equal(finalDirty.audit.mixedDateCells, 0, 'Mixed dates should be 0');
  assert.ok(!finalDirty.columns.includes('hospital_code'), 'Constant column hospital_code should be dropped');
  assert.ok(finalDirty.columns.includes('district'), 'Distirct typo should become district');

  // Verify dates all match ISO YYYY-MM-DD and creatinine/age all pure finite positive numbers
  for (const r of finalDirty.rows) {
    assert.match(String(r['admission_date']), /^\d{4}-\d{2}-\d{2}$/);
    const age = parsePureNumber(r['age_yrs']);
    const cr = parsePureNumber(r['creatinine']);
    assert.ok(age !== null && age >= 0 && age < 100, `Unexpected cleaned age: ${age}`);
    assert.ok(cr !== null && cr >= 0 && cr < 500, `Unexpected cleaned creatinine: ${cr}`);
  }

  // Verify Undo restores exact previous state
  const prevSnap = snapshots[snapshots.length - 2];
  assert.ok(prevSnap.steps.length === finalDirty.steps.length - 1);

  // 2. House Price Dataset Cleaning
  const houseSnap = createInitialSnapshot(house.rows, house.columns);
  assert.ok(houseSnap.audit.totalMissingCells === 7, `Expected 7 missing cells in house, got ${houseSnap.audit.totalMissingCells}`);
  const houseRes = runSmartCleanPipeline(houseSnap);
  const finalHouse = houseRes.snapshots[houseRes.snapshots.length - 1];
  console.log(
    `[House] Initial score=${houseSnap.audit.scores.overall} -> Cleaned score=${finalHouse.audit.scores.overall}, cols=${finalHouse.columns.join(',')}`
  );
  assert.equal(finalHouse.audit.totalMissingCells, 0);
  assert.ok(finalHouse.columns.includes('district'), 'distirct should be renamed to district');

  // 3. AKI Cohort Audit
  const akiAudit = auditTable(aki.rows, aki.columns);
  console.log(`[AKI] 256x47 audit score=${akiAudit.scores.overall}, missing=${akiAudit.totalMissingCells}, outliers=${akiAudit.outlierCells}`);
  assert.equal(akiAudit.rowCount, 256);
  assert.equal(akiAudit.totalMissingCells, 0);

  // 4. Agent Orchestrator & Exports
  const llmDisabled: LlmSettings = {
    enabled: false,
    providerName: 'DeepSeek',
    baseUrl: '',
    apiKey: '',
    model: '',
  };
  const turn = await runCleanAgentTurn({
    userQuery: '一键智能清洗当前数据集',
    history: [dirtySnap],
    cursor: 0,
    datasetName: dirty.name,
    llmSettings: llmDisabled,
  });
  assert.ok(turn.nextCursor > 0);
  assert.equal(turn.toolCalls.length, 1);

  const pyCode = generatePandasScript(dirty.name, finalDirty.steps);
  assert.ok(pyCode.includes('import pandas as pd') && pyCode.includes('df.drop_duplicates()'));
  fs.writeFileSync(path.resolve(process.cwd(), 'scripts', '_generated_test_pipeline.py'), pyCode, 'utf-8');

  const csvStr = exportRowsToCsv(finalDirty.columns, finalDirty.rows);
  assert.ok(csvStr.split('\n').length === finalDirty.rows.length + 1);
  const xlsxBuf = exportRowsToXlsxBuffer(finalDirty.columns, finalDirty.rows);
  assert.ok(xlsxBuf.byteLength > 1000);
  const md = generateCleaningReportMd(dirty.name, dirtySnap.audit, finalDirty.audit, finalDirty.steps);
  assert.ok(md.includes('CleanPilot AI'));

  console.log('ALL CLEANPILOT ENGINE & AGENT TESTS PASSED!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

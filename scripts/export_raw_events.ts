import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createActor } from 'xstate';
import {
  buildPlanFromSnapshot,
  createCleanAgentMachine,
  createInitialAgentContext,
} from '../src/agent/machine';
import type { DatasetPayload } from '../src/engine/types';

function loadDataset(name: string): DatasetPayload {
  const p = path.resolve(process.cwd(), 'src', 'data', name);
  return JSON.parse(fs.readFileSync(p, 'utf-8')) as DatasetPayload;
}

function driveStep(actor: ReturnType<typeof createActor<ReturnType<typeof createCleanAgentMachine>>>) {
  const snap = actor.getSnapshot();
  if (snap.matches('planning')) {
    const plan = buildPlanFromSnapshot(snap.context.history[snap.context.cursor]);
    actor.send({ type: 'PLAN_READY', plan });
  } else if (snap.matches('tool_use')) {
    actor.send({ type: 'STEP_PROCEED' });
  } else if (snap.matches('streaming')) {
    actor.send({ type: 'STREAM_TICK', progress: 100 });
    actor.send({ type: 'STREAM_DONE' });
  }
}

function main() {
  const dirty = loadDataset('dirty_clinical_ops.json');
  const house = loadDataset('house_dataset.json');

  // Scenario 1: Happy path with human approval gates on destructive steps
  const ctx1 = createInitialAgentContext({
    datasetId: dirty.id,
    datasetName: dirty.name,
    columns: dirty.columns,
    rows: dirty.rows,
  });
  const actor1 = createActor(createCleanAgentMachine(ctx1)).start();
  actor1.send({ type: 'START' });
  let guard = 0;
  while (!actor1.getSnapshot().matches('success') && guard++ < 80) {
    const s = actor1.getSnapshot();
    if (s.matches('approval_gate')) {
      actor1.send({ type: 'APPROVE' });
    } else {
      driveStep(actor1);
    }
  }
  const final1 = actor1.getSnapshot();
  assert.equal(final1.value, 'success');
  assert.equal(final1.context.history[final1.context.cursor].audit.scores.overall, 100);

  // Scenario 2: Intervene & skip destructive gate (keep duplicates/constant column)
  const ctx2 = createInitialAgentContext({
    datasetId: dirty.id,
    datasetName: dirty.name,
    columns: dirty.columns,
    rows: dirty.rows,
  });
  const actor2 = createActor(createCleanAgentMachine(ctx2)).start();
  actor2.send({ type: 'START' });
  guard = 0;
  while (!actor2.getSnapshot().matches('success') && guard++ < 80) {
    const s = actor2.getSnapshot();
    if (s.matches('approval_gate')) {
      actor2.send({ type: 'SKIP_GATE' });
    } else {
      driveStep(actor2);
    }
  }
  assert.equal(actor2.getSnapshot().value, 'success');
  assert.equal(actor2.getSnapshot().context.history[actor2.getSnapshot().context.cursor].rows.length, 120);

  // Scenario 3: Fault injected mid-pipeline -> Error -> Retry -> Success
  const ctx3 = createInitialAgentContext({
    datasetId: house.id,
    datasetName: house.name,
    columns: house.columns,
    rows: house.rows,
  });
  const actor3 = createActor(createCleanAgentMachine(ctx3)).start();
  actor3.send({ type: 'START', simulateFault: true });
  let hitError = false;
  guard = 0;
  while (!actor3.getSnapshot().matches('success') && guard++ < 80) {
    const s = actor3.getSnapshot();
    if (s.matches('error')) {
      hitError = true;
      actor3.send({ type: 'RETRY' });
    } else if (s.matches('approval_gate')) {
      actor3.send({ type: 'APPROVE' });
    } else {
      driveStep(actor3);
    }
  }
  assert.ok(hitError, 'Should have visited error state');
  assert.equal(actor3.getSnapshot().value, 'success');

  // Scenario 4: Cancel at approval gate -> Resume -> Success
  const ctx4 = createInitialAgentContext({
    datasetId: dirty.id,
    datasetName: dirty.name,
    columns: dirty.columns,
    rows: dirty.rows,
  });
  const actor4 = createActor(createCleanAgentMachine(ctx4)).start();
  actor4.send({ type: 'START' });
  let cancelledOnce = false;
  guard = 0;
  while (!actor4.getSnapshot().matches('success') && guard++ < 80) {
    const s = actor4.getSnapshot();
    if (s.matches('approval_gate') && !cancelledOnce) {
      cancelledOnce = true;
      actor4.send({ type: 'CANCEL' });
    } else if (s.matches('cancelled')) {
      actor4.send({ type: 'RESUME' });
    } else if (s.matches('approval_gate')) {
      actor4.send({ type: 'APPROVE' });
    } else {
      driveStep(actor4);
    }
  }
  assert.ok(cancelledOnce, 'Should have visited cancelled state');
  assert.equal(actor4.getSnapshot().value, 'success');

  const outDir = path.resolve(process.cwd(), '..', '无文字智能体交互研究与测试包');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = {
    generatedAt: new Date().toISOString(),
    machineStates: ['idle', 'planning', 'tool_use', 'approval_gate', 'streaming', 'error', 'success', 'cancelled'],
    scenarios: {
      happy_path_approved: actor1.getSnapshot().context.events,
      gate_intervened_skipped: actor2.getSnapshot().context.events,
      error_and_retry_recovery: actor3.getSnapshot().context.events,
      cancel_and_resume: actor4.getSnapshot().context.events,
    },
  };
  fs.writeFileSync(path.join(outDir, 'raw_event_streams.json'), JSON.stringify(payload, null, 2), 'utf-8');
  console.log(
    `Exported raw event streams: S1=${payload.scenarios.happy_path_approved.length} events, ` +
      `S2=${payload.scenarios.gate_intervened_skipped.length} events, ` +
      `S3=${payload.scenarios.error_and_retry_recovery.length} events, ` +
      `S4=${payload.scenarios.cancel_and_resume.length} events.`
  );
}

main();

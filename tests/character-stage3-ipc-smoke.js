const assert = require('node:assert/strict');
const {
  EXECUTION_CONFIRMATION_PHRASE,
  createCharacterStage3IpcController,
  normalizeTaskId,
  normalizeViewMode,
  safeRuntimeOverrides
} = require('../src/agent/character-stage3-ipc');

async function main() {
  assert.equal(normalizeTaskId(), 'character-front-side-v1');
  assert.equal(normalizeTaskId(undefined, 'front_side_back_v1'), 'character-stage3-v1');
  assert.equal(normalizeViewMode('not-allowed'), 'front_side_v1');
  assert.throws(() => normalizeTaskId('../unsafe'), /TASK_ID_INVALID/);
  assert.deepEqual(
    safeRuntimeOverrides({
      characterStage3: { viewMode: 'front_side_v1', workflowPath: 'bad' },
      comfy: { baseUrl: 'http://127.0.0.1:8188/', timeoutMinutes: 999, command: 'bad' }
    }),
    { viewMode: 'front_side_v1', comfy: { baseUrl: 'http://127.0.0.1:8188', timeoutMinutes: 60 } }
  );
  assert.equal(safeRuntimeOverrides({ characterStage3: { viewMode: 'unsafe' } }).viewMode, 'front_side_v1');
  assert.equal(safeRuntimeOverrides({ characterStage3: { deliveryMode: 'front_side_back_v1' } }).viewMode, 'front_side_back_v1');
  assert.throws(
    () => safeRuntimeOverrides({ comfy: { baseUrl: 'https://example.com' } }),
    /COMFY_URL_REJECTED/
  );

  let receivedConfig;
  let releaseRun;
  const runWait = new Promise((resolve) => { releaseRun = resolve; });
  const controller = createCharacterStage3IpcController({
    loadRuntimeSettings: async () => ({
      caller: 'scene',
      workflowPath: 'C:\\unsafe.json',
      characterStage3: { viewMode: 'front_side_v1', workflowPath: 'C:\\unsafe-stage3.json' },
      comfy: { baseUrl: 'http://localhost:8188', timeoutMinutes: 12, executable: 'unsafe.exe' }
    }),
    defaultConfig: (config) => ({ ...config, caller: 'prop', injectedPath: 'should-not-change-owner' }),
    createRuntimeDependencies: (config) => {
      receivedConfig = config;
      return { fixed: true };
    },
    buildDryRunPlan: (config) => ({
      dryRun: true,
      owner: config.caller,
      taskId: config.taskId,
      lanes: { side: { stages: ['side critic'] }, back: { stages: ['back critic'] } },
      frozenInputs: ['side-source and back-pose SHA-256']
    }),
    runCharacterStage3Production: async ({ config, dependencies, signal }) => {
      assert.equal(dependencies.fixed, true);
      assert.equal(config.caller, 'character');
      if (typeof dependencies.onTransition === 'function') {
        await dependencies.onTransition({
          at: new Date().toISOString(),
          event: 'lane.attempt_started',
          data: {
            view: 'side', attempt: 1, repair: { kind: 'generate', path: 'E:\\must-not-leak.png' },
            workflowPath: 'E:\\must-not-leak.json'
          }
        }, {
          taskId: config.taskId,
          status: 'running',
          lanes: { side: { status: 'passed' }, back: { status: 'running', operationCount: 1 } }
        });
      }
      await Promise.race([
        runWait,
        new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
      ]);
      return signal.aborted ? { status: 'cancelled' } : { status: 'approved' };
    }
  });

  assert.deepEqual(await controller.plan({ taskId: 'character_001' }), {
    dryRun: true,
    owner: 'character',
    taskId: 'character_001',
    lanes: { side: { stages: ['side critic'] } },
    frozenInputs: ['side-source'],
    viewMode: 'front_side_v1',
    deliveryViews: ['front', 'side'],
    pausedViews: ['back']
  });
  await assert.rejects(() => controller.plan({ caller: 'scene' }), /FIELD_REJECTED/);
  await assert.rejects(
    () => controller.plan({ viewMode: 'front_side_back_v1' }),
    /FIELD_REJECTED/,
    'renderer must not override the saved character view mode per request'
  );
  await assert.rejects(
    () => controller.execute({ taskId: 'character_001', confirmed: false }),
    /EXECUTION_NOT_CONFIRMED/
  );
  await assert.rejects(
    () => controller.execute({
      taskId: 'character_001', confirmed: true, confirmationPhrase: `${EXECUTION_CONFIRMATION_PHRASE}。`
    }),
    /EXECUTION_NOT_CONFIRMED/
  );
  await assert.rejects(
    () => controller.execute({
      taskId: 'character_001', confirmed: true,
      confirmationPhrase: EXECUTION_CONFIRMATION_PHRASE,
      workflowPath: 'E:\\unsafe.json'
    }),
    /FIELD_REJECTED/
  );

  const transitions = [];
  const executing = controller.execute({
    taskId: 'character_001',
    confirmed: true,
    confirmationPhrase: EXECUTION_CONFIRMATION_PHRASE
  }, { onTransition: (transition) => transitions.push(transition) });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.status().active, true);
  assert.equal(receivedConfig.caller, 'character');
  assert.equal(receivedConfig.viewMode, 'front_side_v1');
  assert.equal(receivedConfig.comfy.baseUrl, 'http://localhost:8188');
  assert.equal(receivedConfig.comfy.timeoutMinutes, 12);
  assert.equal(receivedConfig.workflowPath, undefined);
  assert.equal(transitions.length, 1);
  assert.equal(transitions[0].data.repair.kind, 'generate');
  assert.deepEqual(transitions[0].deliveryViews, ['front', 'side']);
  assert.deepEqual(Object.keys(transitions[0].lanes), ['side']);
  assert.equal(JSON.stringify(transitions).includes('must-not-leak'), false, 'transition leaked a local path');
  await assert.rejects(
    () => controller.execute({
      taskId: 'character_002', confirmed: true, confirmationPhrase: EXECUTION_CONFIRMATION_PHRASE
    }),
    /EXECUTION_ACTIVE/
  );
  assert.deepEqual(controller.cancel(), { cancelled: true, taskId: 'character_001' });
  assert.deepEqual(await executing, {
    status: 'cancelled',
    viewMode: 'front_side_v1',
    deliveryViews: ['front', 'side'],
    pausedViews: ['back']
  });
  assert.equal(controller.status().active, false);
  await assert.rejects(
    () => controller.execute({
      taskId: 'character_001', confirmed: true, confirmationPhrase: EXECUTION_CONFIRMATION_PHRASE
    }),
    /PLAN_REQUIRED/,
    'a consumed plan must not authorize a second run'
  );
  releaseRun();

  console.log('character stage3 IPC smoke: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

const assert = require('node:assert/strict');
const {
  CONFIRM_EXECUTION_PHRASE,
  classifyCharacterStage3Dialogue,
  createCharacterStage3DialogueRouter,
  formatCharacterStage3Plan,
  formatCharacterStage3Result
} = require('../src/agent/character-stage3-dialogue');

const PLAN = Object.freeze({
  dryRun: true,
  taskId: 'character-front-side-v1',
  viewMode: 'front_side_v1',
  deliveryViews: ['front', 'side'],
  pausedViews: ['back'],
  threshold: 85,
  maxAttemptsPerTask: 3,
  frozenInputs: ['identity/front/style SHA-256', 'critic and ComfyUI fingerprints'],
  lanes: {
    side: { stages: ['generate', 'cutout', 'critic'] },
    back: { stages: ['generate/repair', 'cutout', 'critic'] }
  },
  repairRouting: ['boot-local-inpaint', 'hair', 'alpha'],
  infrastructurePolicy: 'retry same candidate without consuming quality failures'
});

async function main() {
  assert.equal(classifyCharacterStage3Dialogue([
    { role: 'user', content: '请开始规划人物第三阶段三视图' }
  ]).action, 'plan');
  assert.equal(classifyCharacterStage3Dialogue([
    { role: 'user', content: '人物先暂停背面，只用正面和侧面' }
  ]).action, 'plan');
  assert.equal(classifyCharacterStage3Dialogue([
    { role: 'user', content: CONFIRM_EXECUTION_PHRASE }
  ]).action, 'execute');
  assert.notEqual(classifyCharacterStage3Dialogue([
    { role: 'user', content: `${CONFIRM_EXECUTION_PHRASE}。` }
  ]).action, 'execute', 'confirmation must be the exact standalone phrase');
  assert.equal(classifyCharacterStage3Dialogue([
    { role: 'user', content: '帮我调整场景三视图' }
  ]).action, 'none');

  const calls = { plan: 0, execute: 0, cancel: 0 };
  const received = [];
  const controller = {
    async plan(request) {
      calls.plan += 1;
      assert.deepEqual(request, {});
      return PLAN;
    },
    async execute(request, options) {
      calls.execute += 1;
      assert.deepEqual(request, {
        taskId: PLAN.taskId,
        confirmed: true,
        confirmationPhrase: CONFIRM_EXECUTION_PHRASE
      });
      assert.equal(Object.hasOwn(request, 'path'), false);
      assert.equal(Object.hasOwn(request, 'workflow'), false);
      await options.onTransition({
        event: 'lane.attempt_started',
        viewMode: 'front_side_v1',
        data: { view: 'side', attempt: 1, repair: { kind: 'generate' } }
      });
      await options.onTransition({ event: 'lane.passed', viewMode: 'front_side_v1', data: { view: 'side', score: 91 } });
      return { status: 'approved', viewMode: 'front_side_v1' };
    },
    cancel() {
      calls.cancel += 1;
      return { cancelled: true, taskId: PLAN.taskId };
    }
  };
  const router = createCharacterStage3DialogueRouter({ controller, now: () => 1_000 });
  const onChunk = (content) => received.push(content);
  const planned = await router.route({
    scriptId: 'script-a',
    messages: [{ role: 'user', content: '我要制作人物三视图第三阶段' }],
    onChunk
  });
  assert.equal(planned.status, 'awaiting_confirmation');
  assert.equal(calls.plan, 1);
  assert.equal(calls.execute, 0);
  assert.match(received.join(''), /人物第三阶段执行计划/);
  assert.match(received.join(''), /背面：已暂停/);
  assert.match(received.join(''), new RegExp(CONFIRM_EXECUTION_PHRASE));

  const executed = await router.route({
    scriptId: 'script-a',
    messages: [{ role: 'user', content: CONFIRM_EXECUTION_PHRASE }],
    onChunk
  });
  assert.equal(executed.status, 'approved');
  assert.equal(calls.execute, 1);
  assert.match(received.join(''), /侧面第 1 次操作：generate/);
  assert.match(received.join(''), /侧面已通过，分数 91/);
  assert.match(received.join(''), /合格交付/);
  assert.match(received.join(''), /双视图联合一致性检查/);

  const fullPlanText = formatCharacterStage3Plan({ ...PLAN, viewMode: 'front_side_back_v1' });
  assert.match(fullPlanText, /背面独立链/);
  assert.doesNotMatch(fullPlanText, /背面：已暂停/);
  assert.match(formatCharacterStage3Result({ status: 'approved' }, 'front_side_back_v1'), /三视图联合一致性检查/);

  const replay = await router.route({
    scriptId: 'script-a',
    messages: [{ role: 'user', content: CONFIRM_EXECUTION_PHRASE }],
    onChunk
  });
  assert.equal(replay.action, 'plan', 'a confirmation must not be replayable');
  assert.equal(calls.execute, 1);
  assert.equal(calls.plan, 2);

  let finishCancelled;
  const cancellingController = {
    async plan() { return PLAN; },
    execute() {
      return new Promise((resolve) => { finishCancelled = () => resolve({ status: 'cancelled' }); });
    },
    cancel() {
      finishCancelled();
      return { cancelled: true, taskId: PLAN.taskId };
    }
  };
  const cancellingRouter = createCharacterStage3DialogueRouter({ controller: cancellingController });
  await cancellingRouter.route({
    scriptId: 'script-b',
    messages: [{ role: 'user', content: '规划角色第三阶段' }],
    onChunk() {}
  });
  const abortController = new AbortController();
  const running = cancellingRouter.route({
    scriptId: 'script-b',
    messages: [{ role: 'user', content: CONFIRM_EXECUTION_PHRASE }],
    signal: abortController.signal,
    onChunk() {}
  });
  await new Promise((resolve) => setImmediate(resolve));
  abortController.abort();
  const cancelled = await running;
  assert.equal(cancelled.status, 'cancelled');

  console.log('character stage3 dialogue route smoke: ok');
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});

const assert = require('node:assert/strict');
const { withNodeExecutionSlot } = require('../src/comfy/client');

async function main() {
  const active = { local: 0, remote: 0 };
  const peak = { local: 0, remote: 0 };
  const run = (nodeId, limit, delay) => withNodeExecutionSlot(nodeId, limit, null, async () => {
    active[nodeId] += 1;
    peak[nodeId] = Math.max(peak[nodeId], active[nodeId]);
    await new Promise((resolve) => setTimeout(resolve, delay));
    active[nodeId] -= 1;
  });
  await Promise.all([
    run('local', 2, 35),
    run('local', 2, 35),
    run('local', 2, 35),
    run('remote', 1, 35),
    run('remote', 1, 35)
  ]);
  assert.equal(peak.local, 2);
  assert.equal(peak.remote, 1);
  assert.deepEqual(active, { local: 0, remote: 0 });

  const controller = new AbortController();
  const first = withNodeExecutionSlot('cancel-node', 1, null, () =>
    new Promise((resolve) => setTimeout(resolve, 80))
  );
  const queued = withNodeExecutionSlot('cancel-node', 1, controller.signal, async () => {
    throw new Error('aborted queued work must not run');
  });
  controller.abort();
  await assert.rejects(queued, (error) => error.name === 'AbortError');
  await first;
  console.log('comfy-node-concurrency-smoke: ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

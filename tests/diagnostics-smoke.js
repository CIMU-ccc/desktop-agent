const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { collectDiagnostics, exportDiagnostics } = require('../src/diagnostics/service');

(async () => {
  const report = await collectDiagnostics({
    appInfo: { name: '剧本Agent', version: 'test' },
    backend: { ready: true, token: 'must-not-leak' },
    comfy: { enabled: false, apiKey: 'must-not-leak' },
    memory: { screenplays: 1 },
    conversations: { formal: 2, test: 1 },
    operations: [{ runId: 'run_test', status: 'interrupted', resumable: true }]
  });
  assert.equal(report.tasks.interrupted, 1);
  assert.equal(report.tasks.resumable, 1);
  assert.equal(report.services.backend.token, '[redacted]');
  assert.equal(report.services.comfy.apiKey, '[redacted]');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-agent-diagnostics-'));
  const filePath = await exportDiagnostics(report, root);
  const raw = await fs.readFile(filePath, 'utf8');
  assert.doesNotMatch(raw, /must-not-leak/);
  assert.match(raw, /剧本Agent/);
  const resolvedRoot = path.resolve(root);
  const resolvedTemp = path.resolve(os.tmpdir());
  assert.ok(resolvedRoot.startsWith(`${resolvedTemp}${path.sep}`), 'cleanup escaped the test temp directory');
  await fs.rm(resolvedRoot, { recursive: true, force: true });
  console.log(JSON.stringify({ ok: true, redacted: true, exported: true }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

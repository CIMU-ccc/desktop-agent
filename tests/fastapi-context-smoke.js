const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { FastApiManager } = require('../src/backend/fastapi-manager');

(async () => {
  const root = path.join(__dirname, '..', 'workspace', 'tests', `fastapi-smoke-${Date.now()}`);
  const api = new FastApiManager({ workspaceRoot: root });
  try {
    const health = await api.start();
    assert.equal(health.ok, true);
    assert.match(health.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const canonicalConversationId = crypto.randomUUID();
    const formal = await api.createSession({
      session_id: canonicalConversationId,
      mode: 'formal', project_id: 'project-a', screenplay_id: '天', retention_hours: 72
    });
    const test = await api.createSession({ mode: 'test', project_id: 'test-a', screenplay_id: '测试' });
    assert.equal(formal.expiresAt, null);
    assert.equal(formal.sessionId, canonicalConversationId);
    const idempotent = await api.createSession({
      session_id: canonicalConversationId,
      mode: 'formal', project_id: 'project-a', screenplay_id: '天'
    });
    assert.equal(idempotent.sessionId, canonicalConversationId);
    assert.ok(test.expiresAt);
    await api.uploadAttachment(test.sessionId, {
      bytes: Buffer.from('测试剧本'), name: '测试.txt', type: 'text/plain'
    });
    await api.addMessage(test.sessionId, {
      role: 'user', content: '仿真人电影风格', state: 'requirements_confirmed',
      style_bible: { medium: 'photorealistic' },
      category_facts: { character: { names: ['甲'] }, scene: { locations: ['城'] }, prop: { items: ['表'] } }
    });
    const character = await api.agentPacket(test.sessionId, 'character');
    assert.deepEqual(Object.keys(character.categoryFacts), ['character']);
    assert.equal(character.categoryFacts.scene, undefined);
    assert.equal(character.styleBible.medium, 'photorealistic');
    const stored = await api.getSession(test.sessionId);
    assert.equal(stored.screenplay.attachment.name, '测试.txt');
    assert.match(stored.screenplay.attachment.sha256, /^[a-f0-9]{64}$/);
    assert.equal(stored.screenplay.attachment.contentRetained, false);
    await assert.rejects(
      () => fs.access(path.join(root, 'context', 'test', test.sessionId, 'context.json')),
      /ENOENT/
    );
    console.log('FASTAPI_CONTEXT_SMOKE_OK', { formal: formal.sessionId, test: test.sessionId });
  } finally {
    api.stop();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

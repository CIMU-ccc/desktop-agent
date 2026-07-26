const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MemoryCipher } = require('../src/memory/crypto');
const { ConversationStore } = require('../src/conversations/store');
const { compactForModel, summarizeConversation } = require('../src/conversations/context-engine');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-agent-conversations-'));
  const formalRoot = path.join(root, 'formal');
  const testRoot = path.join(root, 'test');
  const cipher = new MemoryCipher(crypto.randomBytes(32));
  const store = new ConversationStore({ cipher, formalRoot, testRoot });
  await store.initialize();

  const formal = await store.create({ mode: 'formal', surface: 'script', title: '天' });
  assert.equal(formal.expiresAt, null, 'formal conversations must not expire after 72 hours');
  const messages = [
    { id: 'u1', role: 'user', content: '这个剧本必须使用仿真人风格。' },
    { id: 'a1', role: 'assistant', content: '已记录。' },
    { id: 'u2', role: 'user', content: '确认先读取剧本，再询问细节。' }
  ];
  await store.save(formal.id, {
    messages,
    draft: '还没有发送的文字',
    uiState: { resultTab: 'scenes' },
    script: { id: 'script-ui', name: '天.txt' },
    screenplayResult: { generatedAt: 'now' },
    runtime: { scriptId: 'script-private', script: { text: '秘密正文' } }
  });
  const restored = await store.get(formal.id, 'formal');
  assert.equal(restored.draft, '还没有发送的文字');
  assert.equal(restored.messages.length, 3);
  assert.equal(restored.screenplayResult.generatedAt, 'now');
  const privateRecord = await store.get(formal.id, 'formal', { includeRuntime: true });
  assert.equal(privateRecord.runtime.script.text, '秘密正文');
  const raw = await fs.readFile(path.join(formalRoot, `${formal.id}.json`), 'utf8');
  assert.doesNotMatch(raw, /秘密正文|还没有发送的文字|仿真人风格/, 'conversation payload must be encrypted at rest');

  await store.save(formal.id, {
    messages: [
      ...messages,
      {
        id: 'streaming-assistant',
        requestId: 'stream-request',
        role: 'assistant',
        content: '正在生成中的部分回复',
        pending: true
      }
    ]
  });
  const pendingRestored = await store.get(formal.id, 'formal');
  assert.equal(pendingRestored.messages.at(-1).pending, true);
  assert.equal(pendingRestored.messages.at(-1).content, '正在生成中的部分回复');

  const listed = await store.list({ mode: 'formal', surface: 'script' });
  assert.equal(listed[0].id, formal.id);
  assert.ok(listed[0].summary.hash);
  const packet = await store.modelContext(formal.id, { maxChars: 200, maxMessages: 2 });
  assert.ok(packet.messages.length >= 2);
  assert.ok(packet.compactedMessageCount >= 1);

  const test = await store.create({ mode: 'test', surface: 'script', title: '临时测试' });
  assert.ok(test.expiresAt);
  const testFile = path.join(testRoot, `${test.id}.json`);
  const testRecord = JSON.parse(await fs.readFile(testFile, 'utf8'));
  testRecord.expiresAt = new Date(Date.now() - 1_000).toISOString();
  await fs.writeFile(testFile, JSON.stringify(testRecord));
  const removed = await store.cleanupExpired();
  assert.deepEqual(removed, [test.id]);
  await assert.rejects(() => store.create({ id: '../escape', mode: 'formal' }), /CONVERSATION_ID_INVALID/);

  const summary = summarizeConversation(messages);
  const compact = compactForModel(messages, summary, { maxChars: 100, maxMessages: 1 });
  assert.equal(compact.messages[0].role, 'system');
  assert.match(compact.messages[0].content, /结构化摘要/);

  const earlySummary = summarizeConversation([
    { id: 'early', role: 'user', content: '必须保持仿真人风格，不允许改成动漫。' }
  ]);
  const longTail = Array.from({ length: 600 }, (_, index) => ({
    id: `tail-${index}`,
    role: 'user',
    content: `普通讨论 ${index}`
  }));
  const rollingSummary = summarizeConversation(longTail, earlySummary);
  assert.ok(
    rollingSummary.decisions.some((item) => item.includes('必须保持仿真人风格')),
    'rolling summary lost an earlier durable decision'
  );

  const resolvedRoot = path.resolve(root);
  const resolvedTemp = path.resolve(os.tmpdir());
  assert.ok(resolvedRoot.startsWith(`${resolvedTemp}${path.sep}`), 'cleanup escaped the test temp directory');
  await fs.rm(resolvedRoot, { recursive: true, force: true });
  console.log(JSON.stringify({
    ok: true,
    formalPersistent: true,
    testRetentionHours: 72,
    encryptedAtRest: true,
    contextCompaction: true
  }, null, 2));
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

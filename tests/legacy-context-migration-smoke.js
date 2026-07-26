const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MemoryCipher } = require('../src/memory/crypto');
const { migrateLegacyFastApiContext } = require('../src/backend/context-migration');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-agent-context-migration-'));
  const contextRoot = path.join(root, 'context');
  const sessionId = crypto.randomUUID();
  const sessionRoot = path.join(contextRoot, 'formal', sessionId);
  const attachmentRoot = path.join(sessionRoot, 'attachments');
  const archiveRoot = path.join(contextRoot, 'legacy-encrypted');
  await fs.mkdir(attachmentRoot, { recursive: true });
  await fs.writeFile(path.join(sessionRoot, 'context.json'), JSON.stringify({
    sessionId,
    mode: 'formal',
    conversation: [{ role: 'user', content: '商业剧本秘密内容' }]
  }), 'utf8');
  await fs.writeFile(path.join(attachmentRoot, 'screenplay.txt'), '需要加密归档的剧本附件', 'utf8');
  const cipher = new MemoryCipher(crypto.randomBytes(32));

  const report = await migrateLegacyFastApiContext({ cipher, contextRoot, archiveRoot });
  assert.equal(report.failed.length, 0);
  assert.equal(report.migrated.length, 1);
  await assert.rejects(() => fs.access(sessionRoot), /ENOENT/);
  const archivePath = path.join(archiveRoot, 'formal', `${sessionId}.json`);
  const raw = await fs.readFile(archivePath, 'utf8');
  assert.doesNotMatch(raw, /商业剧本秘密内容|需要加密归档的剧本附件/);
  const envelope = JSON.parse(raw);
  const restored = cipher.decrypt(envelope.payloadEncrypted);
  assert.equal(restored.context.conversation[0].content, '商业剧本秘密内容');
  assert.equal(restored.attachments.length, 1);

  await fs.rm(root, { recursive: true, force: true });
  console.log('LEGACY_CONTEXT_MIGRATION_SMOKE_OK');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

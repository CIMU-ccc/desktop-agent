const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WORKSPACE_PATHS, pathIsWithin, requirePathWithin } = require('../workspace');

const SESSION_ID_PATTERN = /^[a-f0-9-]{36}$/i;

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function readLegacySession(sessionRoot, mode, sessionId) {
  const contextPath = requirePathWithin(
    path.join(sessionRoot, 'context.json'),
    sessionRoot,
    'LEGACY_CONTEXT_PATH_INVALID'
  );
  const context = JSON.parse(await fs.readFile(contextPath, 'utf8'));
  const attachments = [];
  const attachmentRoot = requirePathWithin(
    path.join(sessionRoot, 'attachments'),
    sessionRoot,
    'LEGACY_ATTACHMENT_ROOT_INVALID'
  );
  const entries = await fs.readdir(attachmentRoot, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const source = requirePathWithin(
      path.join(attachmentRoot, entry.name),
      attachmentRoot,
      'LEGACY_ATTACHMENT_PATH_INVALID'
    );
    const bytes = await fs.readFile(source);
    attachments.push({
      name: entry.name,
      size: bytes.length,
      sha256: sha256(bytes),
      bytesBase64: bytes.toString('base64')
    });
  }
  return {
    schemaVersion: 1,
    source: 'legacy_fastapi_plaintext_context',
    mode,
    sessionId,
    context,
    attachments
  };
}

async function atomicWrite(filePath, value) {
  const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600
  });
  await fs.rename(temporary, filePath);
}

async function migrateLegacyFastApiContext({
  cipher,
  contextRoot = WORKSPACE_PATHS.context,
  archiveRoot = WORKSPACE_PATHS.legacyContextArchive
} = {}) {
  if (!cipher) throw new Error('LEGACY_CONTEXT_CIPHER_REQUIRED');
  const resolvedContextRoot = path.resolve(contextRoot);
  const resolvedArchiveRoot = path.resolve(archiveRoot);
  if (!pathIsWithin(resolvedArchiveRoot, resolvedContextRoot)) {
    throw new Error('LEGACY_CONTEXT_ARCHIVE_ROOT_INVALID');
  }
  const report = { migrated: [], skipped: [], failed: [] };
  for (const mode of ['formal', 'test']) {
    const modeRoot = requirePathWithin(
      path.join(resolvedContextRoot, mode),
      resolvedContextRoot,
      'LEGACY_CONTEXT_MODE_ROOT_INVALID'
    );
    const entries = await fs.readdir(modeRoot, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !SESSION_ID_PATTERN.test(entry.name)) {
        report.skipped.push({ mode, name: entry.name, reason: 'unsupported_entry' });
        continue;
      }
      const sessionRoot = requirePathWithin(
        path.join(modeRoot, entry.name),
        modeRoot,
        'LEGACY_CONTEXT_SESSION_PATH_INVALID'
      );
      try {
        const stat = await fs.lstat(sessionRoot);
        const real = await fs.realpath(sessionRoot);
        if (!stat.isDirectory() || stat.isSymbolicLink() || !pathIsWithin(real, modeRoot)) {
          throw new Error('LEGACY_CONTEXT_SESSION_UNSAFE');
        }
        const payload = await readLegacySession(sessionRoot, mode, entry.name);
        const destinationRoot = requirePathWithin(
          path.join(resolvedArchiveRoot, mode),
          resolvedArchiveRoot,
          'LEGACY_CONTEXT_ARCHIVE_MODE_INVALID'
        );
        await fs.mkdir(destinationRoot, { recursive: true });
        const destination = requirePathWithin(
          path.join(destinationRoot, `${entry.name}.json`),
          destinationRoot,
          'LEGACY_CONTEXT_ARCHIVE_PATH_INVALID'
        );
        const envelope = {
          schemaVersion: 1,
          mode,
          sessionId: entry.name,
          migratedAt: new Date().toISOString(),
          payloadEncrypted: cipher.encrypt(payload)
        };
        await atomicWrite(destination, envelope);
        const verification = JSON.parse(await fs.readFile(destination, 'utf8'));
        const restored = cipher.decrypt(verification.payloadEncrypted, null);
        if (!restored || restored.sessionId !== entry.name || restored.mode !== mode) {
          throw new Error('LEGACY_CONTEXT_ARCHIVE_VERIFICATION_FAILED');
        }
        for (const attachment of restored.attachments || []) {
          if (sha256(Buffer.from(attachment.bytesBase64, 'base64')) !== attachment.sha256) {
            throw new Error('LEGACY_CONTEXT_ATTACHMENT_VERIFICATION_FAILED');
          }
        }
        await fs.rm(sessionRoot, { recursive: true, force: false });
        report.migrated.push({
          mode,
          sessionId: entry.name,
          attachments: payload.attachments.length,
          destination
        });
      } catch (error) {
        report.failed.push({ mode, sessionId: entry.name, error: error.message });
      }
    }
  }
  return report;
}

module.exports = { migrateLegacyFastApiContext, readLegacySession };

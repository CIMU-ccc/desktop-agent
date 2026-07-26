const { app, safeStorage } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createPersistentMemoryCipher } = require('../src/memory/crypto');
const { MemoryStore } = require('../src/memory/store');
const { MemoryService } = require('../src/memory/service');

async function run() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-agent-electron-memory-'));
  app.setPath('userData', path.join(tempRoot, 'user-data'));
  await app.whenReady();
  let store;
  try {
    assert.equal(safeStorage.isEncryptionAvailable(), true);
    const cipher = await createPersistentMemoryCipher({
      keyPath: path.join(tempRoot, 'memory-key.json'),
      safeStorage
    });
    store = new MemoryStore({
      dbPath: path.join(tempRoot, 'memory.sqlite'),
      cipher
    });
    const service = new MemoryService({
      store,
      projectKey: 'electron-runtime',
      projectName: 'Electron 运行时测试'
    });
    const text = 'Electron 安全存储与 SQLite 运行时测试正文。';
    const archived = service.archiveScreenplay({
      filePath: path.join(tempRoot, '运行时测试.txt'),
      script: {
        text,
        size: Buffer.byteLength(text),
        extension: '.txt',
        name: '运行时测试.txt',
        title: '运行时测试',
        characters: text.length,
        lines: 1,
        estimatedChunks: 1,
        preview: text
      }
    });
    assert.match(archived.scriptRootId, /^script_/);
    assert.equal(service.listScreenplays().screenplays.length, 1);
    const raw = await fs.readFile(path.join(tempRoot, 'memory.sqlite'));
    assert.equal(raw.includes(Buffer.from(text)), false);
    console.log('ELECTRON_ENCRYPTED_MEMORY_RUNTIME_OK', {
      electron: process.versions.electron,
      node: process.versions.node,
      sqlite: process.versions.sqlite
    });
  } finally {
    try {
      store?.close();
    } catch {}
    await fs.rm(tempRoot, { recursive: true, force: true });
    app.quit();
  }
}

run().catch((error) => {
  console.error('ELECTRON_MEMORY_RUNTIME_FAILED', error);
  app.exit(1);
});

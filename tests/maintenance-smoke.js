const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  createMaintenanceBackup,
  listMaintenanceBackups
} = require('../src/maintenance/service');
const { MemoryStore } = require('../src/memory/store');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'script-agent-maintenance-'));
  const workspacePaths = {
    root,
    settings: path.join(root, 'settings'),
    context: path.join(root, 'context'),
    memory: path.join(root, 'memory')
  };
  const backupRoot = path.join(root, 'maintenance', 'backups');
  let memoryStore;
  try {
    await Promise.all(Object.values(workspacePaths).map((directory) =>
      fs.mkdir(directory, { recursive: true })
    ));
    await fs.mkdir(path.join(workspacePaths.context, 'formal', 'session', 'attachments'), { recursive: true });
    await fs.writeFile(
      path.join(workspacePaths.settings, 'settings.json'),
      JSON.stringify({ encryptedApiKey: 'ciphertext-only' })
    );
    await fs.writeFile(path.join(workspacePaths.context, 'formal', 'session', 'context.json'), '{"encrypted":"context"}');
    await fs.writeFile(path.join(workspacePaths.context, 'formal', 'session', 'attachments', 'script.txt'), 'private screenplay');
    await fs.writeFile(path.join(workspacePaths.memory, 'memory-key.json'), '{"protected":"key"}');
    await fs.writeFile(path.join(root, 'workspace-schema.json'), '{"version":3}');

    memoryStore = new MemoryStore({
      dbPath: path.join(workspacePaths.memory, 'desktop-agent-memory.sqlite'),
      cipher: {
        encrypt(value) { return JSON.stringify(value); },
        decrypt(value, fallback) {
          try { return JSON.parse(value); } catch { return fallback; }
        }
      }
    });
    for (let index = 0; index < 6; index += 1) {
      const result = await createMaintenanceBackup({
        memoryStore,
        appVersion: 'test',
        retention: 5,
        root: backupRoot,
        workspacePaths
      });
      assert.equal(result.restorableAutomatically, false);
      assert.ok(result.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)));
    }
    const snapshots = await listMaintenanceBackups(backupRoot);
    assert.equal(snapshots.length, 5);
    const latestFiles = await fs.readdir(snapshots[0].path, { recursive: true });
    assert.ok(latestFiles.includes(path.join('settings', 'settings.json')));
    assert.ok(latestFiles.includes(path.join('memory', 'desktop-agent-memory.sqlite')));
    assert.ok(!latestFiles.some((name) => name.includes('attachments')));
    const serialized = await fs.readFile(path.join(snapshots[0].path, 'settings', 'settings.json'), 'utf8');
    assert.ok(!serialized.includes('sk-'));
    console.log('maintenance-smoke: ok');
  } finally {
    memoryStore?.close();
    const checkedRoot = path.resolve(root);
    if (!checkedRoot.startsWith(path.resolve(os.tmpdir()))) throw new Error('unsafe test cleanup path');
    await fs.rm(checkedRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

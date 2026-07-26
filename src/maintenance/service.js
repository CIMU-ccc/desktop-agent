const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WORKSPACE_PATHS, requirePathWithin } = require('../workspace');

const SNAPSHOT_SCHEMA_VERSION = 1;
const DEFAULT_RETENTION = 5;
const MAX_CRITICAL_FILE_BYTES = 20 * 1024 * 1024;

function snapshotId(now = new Date()) {
  return `snapshot-${now.toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}`;
}

async function sha256File(filePath) {
  const content = await fs.readFile(filePath);
  return crypto.createHash('sha256').update(content).digest('hex');
}

async function copyCriticalTree(sourceRoot, destinationRoot, {
  include = () => true,
  files = []
} = {}) {
  const entries = await fs.readdir(sourceRoot, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  await fs.mkdir(destinationRoot, { recursive: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const source = requirePathWithin(
      path.join(sourceRoot, entry.name),
      sourceRoot,
      'MAINTENANCE_SOURCE_PATH_INVALID'
    );
    const destination = requirePathWithin(
      path.join(destinationRoot, entry.name),
      destinationRoot,
      'MAINTENANCE_DESTINATION_PATH_INVALID'
    );
    if (entry.isDirectory()) {
      if (['attachments', 'assets', 'cache', 'temp'].includes(entry.name.toLowerCase())) continue;
      await copyCriticalTree(source, destination, { include, files });
      continue;
    }
    if (!entry.isFile() || !include(source, entry.name)) continue;
    const stat = await fs.stat(source);
    if (stat.size > MAX_CRITICAL_FILE_BYTES) continue;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(source, destination);
    files.push(destination);
  }
  return files;
}

async function listMaintenanceBackups(root = WORKSPACE_PATHS.maintenanceBackups) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !entry.name.startsWith('snapshot-')) continue;
    const directory = requirePathWithin(path.join(root, entry.name), root, 'MAINTENANCE_BACKUP_PATH_INVALID');
    const manifestPath = requirePathWithin(
      path.join(directory, 'manifest.json'),
      directory,
      'MAINTENANCE_MANIFEST_PATH_INVALID'
    );
    try {
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      snapshots.push({
        id: entry.name,
        createdAt: manifest.createdAt,
        appVersion: manifest.appVersion,
        fileCount: manifest.files?.length || 0,
        totalBytes: manifest.totalBytes || 0,
        warnings: manifest.warnings || [],
        path: directory
      });
    } catch {
      snapshots.push({
        id: entry.name,
        createdAt: '',
        appVersion: '',
        fileCount: 0,
        totalBytes: 0,
        warnings: ['备份清单损坏或缺失'],
        path: directory
      });
    }
  }
  return snapshots.sort((a, b) => String(b.createdAt || b.id).localeCompare(String(a.createdAt || a.id)));
}

async function pruneBackups(root, retention) {
  const snapshots = await listMaintenanceBackups(root);
  const removed = [];
  for (const snapshot of snapshots.slice(retention)) {
    const target = requirePathWithin(snapshot.path, root, 'MAINTENANCE_PRUNE_PATH_INVALID');
    await fs.rm(target, { recursive: true, force: true });
    removed.push(snapshot.id);
  }
  return removed;
}

async function createMaintenanceBackup({
  memoryStore,
  appVersion = '',
  retention = DEFAULT_RETENTION,
  root = WORKSPACE_PATHS.maintenanceBackups,
  workspacePaths = WORKSPACE_PATHS
} = {}) {
  const keep = Math.max(1, Math.min(20, Math.round(Number(retention) || DEFAULT_RETENTION)));
  await fs.mkdir(root, { recursive: true });
  const id = snapshotId();
  const staging = requirePathWithin(path.join(root, `${id}.creating`), root, 'MAINTENANCE_STAGING_PATH_INVALID');
  const destination = requirePathWithin(path.join(root, id), root, 'MAINTENANCE_BACKUP_PATH_INVALID');
  const copiedFiles = [];
  const warnings = [];
  await fs.mkdir(staging, { recursive: false });
  try {
    await copyCriticalTree(workspacePaths.settings, path.join(staging, 'settings'), {
      include: (_source, name) => /\.(?:json|enc)$/i.test(name),
      files: copiedFiles
    });
    await copyCriticalTree(workspacePaths.context, path.join(staging, 'context'), {
      include: (_source, name) => /\.(?:json|enc)$/i.test(name),
      files: copiedFiles
    });

    const memoryRoot = path.join(staging, 'memory');
    await fs.mkdir(memoryRoot, { recursive: true });
    const memoryKeySource = path.join(workspacePaths.memory, 'memory-key.json');
    const memoryKeyDestination = path.join(memoryRoot, 'memory-key.json');
    await fs.copyFile(memoryKeySource, memoryKeyDestination)
      .then(() => copiedFiles.push(memoryKeyDestination))
      .catch((error) => warnings.push(`记忆密钥未备份：${error.code || error.message}`));
    if (memoryStore?.backupTo) {
      const databaseDestination = path.join(memoryRoot, 'desktop-agent-memory.sqlite');
      memoryStore.backupTo(databaseDestination);
      copiedFiles.push(databaseDestination);
    } else {
      warnings.push('项目记忆数据库当前不可用，快照未包含数据库。');
    }

    const schemaSource = path.join(workspacePaths.root, 'workspace-schema.json');
    const schemaDestination = path.join(staging, 'workspace-schema.json');
    await fs.copyFile(schemaSource, schemaDestination)
      .then(() => copiedFiles.push(schemaDestination))
      .catch((error) => warnings.push(`工作区版本清单未备份：${error.code || error.message}`));

    const files = [];
    let totalBytes = 0;
    for (const filePath of copiedFiles) {
      const stat = await fs.stat(filePath);
      totalBytes += stat.size;
      files.push({
        path: path.relative(staging, filePath).replaceAll('\\', '/'),
        bytes: stat.size,
        sha256: await sha256File(filePath)
      });
    }
    const manifest = {
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      product: '剧本Agent',
      appVersion,
      id,
      createdAt: new Date().toISOString(),
      scope: 'critical_metadata',
      restorableAutomatically: false,
      note: '包含加密设置、加密对话上下文和项目记忆；不包含图片、剧本附件、缓存或日志。',
      totalBytes,
      warnings,
      files
    };
    await fs.writeFile(
      path.join(staging, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      { encoding: 'utf8', mode: 0o600 }
    );
    await fs.rename(staging, destination);
    const removed = await pruneBackups(root, keep);
    return {
      ...manifest,
      path: destination,
      fileCount: files.length,
      removed
    };
  } catch (error) {
    const checkedStaging = requirePathWithin(staging, root, 'MAINTENANCE_CLEANUP_PATH_INVALID');
    await fs.rm(checkedStaging, { recursive: true, force: true }).catch(() => null);
    throw error;
  }
}

module.exports = {
  DEFAULT_RETENTION,
  SNAPSHOT_SCHEMA_VERSION,
  createMaintenanceBackup,
  listMaintenanceBackups
};

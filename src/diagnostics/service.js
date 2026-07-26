const fs = require('node:fs/promises');
const path = require('node:path');
const { WORKSPACE_PATHS, requirePathWithin } = require('../workspace');
const { redact } = require('../system-log');

async function pathStatus(target) {
  try {
    const stat = await fs.stat(target);
    return { ok: true, path: target, directory: stat.isDirectory(), bytes: stat.size };
  } catch (error) {
    return { ok: false, path: target, error: error.code || error.message };
  }
}

async function recentLogSummary(logRoot = WORKSPACE_PATHS.logs) {
  const entries = await fs.readdir(logRoot, { withFileTypes: true }).catch(() => []);
  const files = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith('.jsonl'))
    .map((entry) => entry.name)
    .sort()
    .slice(-7);
  const counts = { error: 0, warn: 0, info: 0, malformed: 0 };
  const recentErrors = [];
  for (const name of files) {
    const filePath = requirePathWithin(path.join(logRoot, name), logRoot, 'DIAGNOSTIC_LOG_PATH_INVALID');
    const content = await fs.readFile(filePath, 'utf8').catch(() => '');
    for (const line of content.split('\n').filter(Boolean).slice(-2_000)) {
      try {
        const record = JSON.parse(line);
        const level = ['error', 'warn', 'info'].includes(record.level) ? record.level : 'info';
        counts[level] += 1;
        if (level === 'error') {
          recentErrors.push({ timestamp: record.timestamp, event: record.event, data: redact(record.data) });
        }
      } catch { counts.malformed += 1; }
    }
  }
  return { files, counts, recentErrors: recentErrors.slice(-20) };
}

async function diskStatus(root = WORKSPACE_PATHS.root) {
  try {
    const stat = await fs.statfs(root);
    return {
      ok: true,
      availableBytes: Number(stat.bavail) * Number(stat.bsize),
      totalBytes: Number(stat.blocks) * Number(stat.bsize)
    };
  } catch (error) {
    return { ok: false, error: error.code || error.message };
  }
}

async function collectDiagnostics({
  appInfo = {},
  backend = {},
  comfy = {},
  models = {},
  memory = {},
  conversations = {},
  maintenance = {},
  operations = []
} = {}) {
  const [workspace, projects, context, logs, disk, logSummary] = await Promise.all([
    pathStatus(WORKSPACE_PATHS.root),
    pathStatus(WORKSPACE_PATHS.projects),
    pathStatus(WORKSPACE_PATHS.context),
    pathStatus(WORKSPACE_PATHS.logs),
    diskStatus(),
    recentLogSummary()
  ]);
  const activeOperations = operations.filter((item) => item.status === 'running');
  const interruptedOperations = operations.filter((item) => item.status === 'interrupted');
  return redact({
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    app: appInfo,
    services: { backend, comfy, models },
    storage: { workspace, projects, context, logs, disk },
    memory,
    maintenance,
    conversations,
    tasks: {
      total: operations.length,
      active: activeOperations.length,
      interrupted: interruptedOperations.length,
      resumable: interruptedOperations.filter((item) => item.resumable).length,
      recent: operations.slice(0, 30)
    },
    logs: logSummary,
    security: {
      rendererSandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      localFastApiOnly: true,
      runtimeDownloads: false,
      shellExecutionFromRenderer: false
    }
  });
}

async function exportDiagnostics(report, root = WORKSPACE_PATHS.diagnostics) {
  await fs.mkdir(root, { recursive: true });
  const safeStamp = new Date().toISOString().replace(/[:.]/g, '-');
  const destination = requirePathWithin(
    path.join(root, `diagnostic-${safeStamp}.json`),
    root,
    'DIAGNOSTIC_EXPORT_PATH_INVALID'
  );
  await fs.writeFile(destination, `${JSON.stringify(redact(report), null, 2)}\n`, {
    encoding: 'utf8', mode: 0o600
  });
  return destination;
}

module.exports = { collectDiagnostics, exportDiagnostics, recentLogSummary };

const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PACKAGED_ELECTRON = Boolean(process.versions.electron) && !process.defaultApp;
const DEFAULT_WORKSPACE_ROOT = PACKAGED_ELECTRON
  ? path.join(path.dirname(process.execPath), 'workspace')
  : path.join(PROJECT_ROOT, 'workspace');
const WORKSPACE_ROOT = process.env.DESKTOP_AGENT_WORKSPACE_DIR
  ? path.resolve(process.env.DESKTOP_AGENT_WORKSPACE_DIR)
  : DEFAULT_WORKSPACE_ROOT;

const WORKSPACE_PATHS = Object.freeze({
  root: WORKSPACE_ROOT,
  settings: path.join(WORKSPACE_ROOT, 'settings'),
  memory: path.join(WORKSPACE_ROOT, 'memory'),
  logs: path.join(WORKSPACE_ROOT, 'logs'),
  projects: path.join(WORKSPACE_ROOT, 'projects'),
  tests: path.join(WORKSPACE_ROOT, 'tests'),
  testScreenplays: path.join(WORKSPACE_ROOT, 'tests', 'screenplays'),
  testRuns: path.join(WORKSPACE_ROOT, 'tests', 'runs'),
  cache: path.join(WORKSPACE_ROOT, 'cache'),
  temp: path.join(WORKSPACE_ROOT, 'temp'),
  context: path.join(WORKSPACE_ROOT, 'context'),
  conversations: path.join(WORKSPACE_ROOT, 'context', 'conversations'),
  legacyContextArchive: path.join(WORKSPACE_ROOT, 'context', 'legacy-encrypted'),
  testConversations: path.join(WORKSPACE_ROOT, 'tests', 'conversations'),
  diagnostics: path.join(WORKSPACE_ROOT, 'logs', 'diagnostics'),
  maintenance: path.join(WORKSPACE_ROOT, 'maintenance'),
  maintenanceBackups: path.join(WORKSPACE_ROOT, 'maintenance', 'backups'),
  workflows: path.join(WORKSPACE_ROOT, 'settings', 'workflows')
});

function pathIsWithin(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function requirePathWithin(candidate, root, code = 'WORKSPACE_PATH_OUTSIDE_ROOT') {
  const resolved = path.resolve(candidate);
  if (!pathIsWithin(resolved, root)) {
    const error = new Error(`${code}: ${resolved}`);
    error.code = code;
    throw error;
  }
  return resolved;
}

function safeSegment(value, fallback = 'item', maxLength = 72) {
  const normalized = String(value || fallback)
    .normalize('NFKC')
    .replace(/[^a-z0-9_-]+/gi, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, maxLength);
  return normalized || fallback;
}

module.exports = {
  PROJECT_ROOT,
  PACKAGED_ELECTRON,
  WORKSPACE_PATHS,
  pathIsWithin,
  requirePathWithin,
  safeSegment
};

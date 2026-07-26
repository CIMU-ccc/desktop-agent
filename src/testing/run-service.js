const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { stableId, sha256 } = require('../memory/hash');
const {
  WORKSPACE_PATHS,
  pathIsWithin,
  requirePathWithin,
  safeSegment
} = require('../workspace');
const {
  incidentRecord,
  resultIncidents,
  summarizeIncidents
} = require('./error-summary');

const TERMINAL_STATUSES = new Set([
  'completed',
  'failed',
  'cancelled',
  'blocked',
  'interrupted'
]);
const RUN_ID_PATTERN = /^test_\d{8}T\d{6}Z_[a-f0-9]{8}$/;
const RETENTION_HOURS = 72;

function nowIso(now = Date.now()) {
  return new Date(now).toISOString();
}

function expiryFrom(now, retentionHours) {
  return new Date(now + retentionHours * 3_600_000).toISOString();
}

function testRunId(now = new Date()) {
  const timestamp = now.toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  return `test_${timestamp}_${crypto.randomBytes(4).toString('hex')}`;
}

function safeClone(value, key = '', depth = 0, seen = new WeakSet()) {
  if (depth > 32) return '[depth-limited]';
  if (/api.?key|authorization|encrypted.?key|client.?secret|access.?token|refresh.?token/i.test(key)) {
    return value ? '[redacted]' : value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      code: value.code || null,
      message: String(value.message || '').slice(0, 20_000),
      stack: String(value.stack || '').slice(0, 20_000)
    };
  }
  if (Buffer.isBuffer(value)) {
    return { type: 'buffer', bytes: value.length, sha256: sha256(value) };
  }
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value)) {
      return { type: 'image_data_url', characters: value.length, sha256: sha256(value) };
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => safeClone(item, key, depth + 1, seen));
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[circular]';
    seen.add(value);
    const cloned = Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
      childKey,
      safeClone(childValue, childKey, depth + 1, seen)
    ]));
    seen.delete(value);
    return cloned;
  }
  return value;
}

function jsonBytes(value) {
  return Buffer.from(`${JSON.stringify(safeClone(value), null, 2)}\n`, 'utf8');
}

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function fileRecord(filePath, relativePath, kind, extra = {}) {
  const bytes = await fs.readFile(filePath);
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`TEST_RUN_FILE_INVALID: ${filePath}`);
  }
  return {
    relativePath: relativePath.replace(/\\/g, '/'),
    kind,
    bytes: bytes.length,
    sha256: sha256(bytes),
    updatedAt: stat.mtime.toISOString(),
    ...extra
  };
}

class TestRunService {
  constructor({
    testRunsRoot = WORKSPACE_PATHS.testRuns,
    testScreenplaysRoot = WORKSPACE_PATHS.testScreenplays,
    retentionHours = RETENTION_HOURS
  } = {}) {
    this.testRunsRoot = path.resolve(testRunsRoot);
    this.testScreenplaysRoot = path.resolve(testScreenplaysRoot);
    this.retentionHours = Math.max(1, Math.min(24 * 30, Number(retentionHours) || RETENTION_HOURS));
    this.locks = new Map();
  }

  async initialize() {
    await fs.mkdir(this.testRunsRoot, { recursive: true });
    await fs.mkdir(this.testScreenplaysRoot, { recursive: true });
    await this.#assertRealDirectory(this.testRunsRoot, 'TEST_RUN_ROOT_INVALID');
    await this.#assertRealDirectory(this.testScreenplaysRoot, 'TEST_SCREENPLAY_ROOT_INVALID');
    await this.recoverInterruptedRuns();
    return this.cleanupExpired();
  }

  async #assertRealDirectory(directory, code) {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      const error = new Error(`${code}: ${directory}`);
      error.code = code;
      throw error;
    }
    const real = await fs.realpath(directory);
    if (!pathIsWithin(real, directory) || path.resolve(real) !== path.resolve(directory)) {
      const error = new Error(`${code}: linked directory rejected: ${directory}`);
      error.code = code;
      throw error;
    }
  }

  #runRoot(runId) {
    if (!RUN_ID_PATTERN.test(String(runId || ''))) {
      const error = new Error(`TEST_RUN_ID_INVALID: ${runId}`);
      error.code = 'TEST_RUN_ID_INVALID';
      throw error;
    }
    return requirePathWithin(path.join(this.testRunsRoot, runId), this.testRunsRoot, 'TEST_RUN_PATH_INVALID');
  }

  #ownedPath(runId, relativePath) {
    const normalized = String(relativePath || '').replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
      const error = new Error(`TEST_RUN_RELATIVE_PATH_INVALID: ${relativePath}`);
      error.code = 'TEST_RUN_RELATIVE_PATH_INVALID';
      throw error;
    }
    return requirePathWithin(
      path.join(this.#runRoot(runId), ...normalized.split('/')),
      this.#runRoot(runId),
      'TEST_RUN_FILE_OUTSIDE_ROOT'
    );
  }

  async #withLock(runId, callback) {
    const previous = this.locks.get(runId) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const chain = previous.then(() => gate);
    this.locks.set(runId, chain);
    await previous;
    try {
      return await callback();
    } finally {
      release();
      if (this.locks.get(runId) === chain) this.locks.delete(runId);
    }
  }

  async #ensureSafeParent(runId, filePath) {
    const root = this.#runRoot(runId);
    const relativeParent = path.relative(root, path.dirname(filePath));
    let current = root;
    for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
      const next = path.join(current, segment);
      try {
        const stat = await fs.lstat(next);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new Error(`TEST_RUN_PARENT_INVALID: ${next}`);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.mkdir(next);
      }
      const real = await fs.realpath(next);
      if (!pathIsWithin(real, root) || path.resolve(real) !== path.resolve(next)) {
        throw new Error(`TEST_RUN_PARENT_ESCAPED: ${next}`);
      }
      current = next;
    }
  }

  async #readManifest(runId) {
    return readJson(this.#ownedPath(runId, 'manifest.json'), {
      schemaVersion: 1,
      runId,
      mode: 'test',
      files: {},
      assets: {},
      createdAt: nowIso(),
      updatedAt: nowIso()
    });
  }

  async #writeDirect(runId, relativePath, bytes, kind, extra = {}, updateManifest = true) {
    const destination = this.#ownedPath(runId, relativePath);
    await this.#ensureSafeParent(runId, destination);
    await fs.writeFile(destination, bytes, { mode: 0o600 });
    const record = await fileRecord(destination, relativePath, kind, extra);
    if (updateManifest) {
      const manifest = await this.#readManifest(runId);
      manifest.files[record.relativePath] = record;
      if (record.assetId) manifest.assets[record.assetId] = record.relativePath;
      manifest.updatedAt = nowIso();
      await this.#writeDirect(
        runId,
        'manifest.json',
        jsonBytes(manifest),
        'manifest',
        {},
        false
      );
    }
    return record;
  }

  async #writeJsonDirect(runId, relativePath, value, kind, extra = {}, updateManifest = true) {
    return this.#writeDirect(runId, relativePath, jsonBytes(value), kind, extra, updateManifest);
  }

  async #appendJsonLineDirect(runId, relativePath, value, kind) {
    const destination = this.#ownedPath(runId, relativePath);
    await this.#ensureSafeParent(runId, destination);
    await fs.appendFile(destination, `${JSON.stringify(safeClone(value))}\n`, {
      encoding: 'utf8',
      mode: 0o600
    });
    const record = await fileRecord(destination, relativePath, kind);
    const manifest = await this.#readManifest(runId);
    manifest.files[record.relativePath] = record;
    manifest.updatedAt = nowIso();
    await this.#writeDirect(runId, 'manifest.json', jsonBytes(manifest), 'manifest', {}, false);
    return record;
  }

  async isTestSourcePath(filePath) {
    const resolved = path.resolve(filePath);
    const stat = await fs.lstat(resolved);
    if (!stat.isFile() || stat.isSymbolicLink()) return false;
    const [realFile, realRoot] = await Promise.all([
      fs.realpath(resolved),
      fs.realpath(this.testScreenplaysRoot)
    ]);
    return pathIsWithin(realFile, realRoot);
  }

  async createSession({ script, sourcePath }) {
    if (!await this.isTestSourcePath(sourcePath)) {
      const error = new Error(`测试剧本必须位于测试目录：${this.testScreenplaysRoot}`);
      error.code = 'TEST_SCREENPLAY_OUTSIDE_ROOT';
      throw error;
    }
    const runId = testRunId();
    const root = this.#runRoot(runId);
    await fs.mkdir(root);
    await this.#assertRealDirectory(root, 'TEST_RUN_DIRECTORY_INVALID');
    const createdAt = nowIso();
    const run = {
      schemaVersion: 1,
      mode: 'test',
      runId,
      status: 'imported',
      title: script.title,
      sourceName: script.name,
      sourcePath: path.resolve(sourcePath),
      contentSha256: sha256(script.text),
      createdAt,
      updatedAt: createdAt,
      completedAt: null,
      expiresAt: expiryFrom(Date.now(), this.retentionHours),
      retentionHours: this.retentionHours,
      phases: [],
      traceCount: 0,
      conversationCount: 0,
      incidentCount: 0
    };
    const manifest = {
      schemaVersion: 1,
      mode: 'test',
      runId,
      createdAt,
      updatedAt: createdAt,
      root,
      files: {},
      assets: {}
    };
    await this.#writeDirect(runId, 'manifest.json', jsonBytes(manifest), 'manifest', {}, false);
    await this.#writeJsonDirect(runId, 'run.json', run, 'run_state');
    const extension = /^\.[a-z0-9]{1,12}$/i.test(script.extension) ? script.extension.toLowerCase() : '.txt';
    const sourceBytes = await fs.readFile(path.resolve(sourcePath));
    await this.#writeDirect(runId, `screenplay/source${extension}`, sourceBytes, 'screenplay_source', {
      originalName: script.name
    });
    await this.#writeDirect(
      runId,
      'screenplay/normalized.txt',
      Buffer.from(script.text, 'utf8'),
      'screenplay_normalized'
    );
    await this.#writeJsonDirect(runId, 'screenplay/metadata.json', {
      title: script.title,
      name: script.name,
      extension: script.extension,
      size: script.size,
      characters: script.characters,
      lines: script.lines,
      estimatedChunks: script.estimatedChunks,
      preview: script.preview,
      contentSha256: run.contentSha256
    }, 'screenplay_metadata');
    await this.recordEvent(runId, {
      event: 'test.screenplay.imported',
      data: {
        title: script.title,
        sourceName: script.name,
        contentSha256: run.contentSha256
      }
    });
    return {
      runId,
      mode: 'test',
      rootPath: root,
      expiresAt: run.expiresAt,
      retentionHours: this.retentionHours,
      contentHash: run.contentSha256
    };
  }

  async getRun(runId) {
    return readJson(this.#ownedPath(runId, 'run.json'));
  }

  async updateRun(runId, update) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      if (!current) throw new Error(`TEST_RUN_NOT_FOUND: ${runId}`);
      const next = {
        ...current,
        ...safeClone(update),
        updatedAt: nowIso()
      };
      await this.#writeJsonDirect(runId, 'run.json', next, 'run_state');
      return next;
    });
  }

  async beginPhase(runId, { phase, requestId, styleBrief = '', settings = null }) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      if (!current) throw new Error(`TEST_RUN_NOT_FOUND: ${runId}`);
      const startedAt = nowIso();
      const phases = [
        ...(current.phases || []),
        { phase, requestId, status: 'running', startedAt, completedAt: null }
      ];
      const next = {
        ...current,
        status: 'running',
        activePhase: phase,
        activeRequestId: requestId,
        styleBrief,
        phases,
        updatedAt: startedAt
      };
      await this.#writeJsonDirect(runId, 'run.json', next, 'run_state');
      if (settings) {
        await this.#writeJsonDirect(
          runId,
          `settings/${safeSegment(phase)}-${safeSegment(requestId, 'request')}.json`,
          settings,
          'settings_snapshot'
        );
      }
      await this.#appendJsonLineDirect(runId, 'events.jsonl', {
        timestamp: startedAt,
        level: 'info',
        event: 'test.phase.started',
        data: { phase, requestId }
      }, 'event_log');
      return next;
    });
  }

  async completePhase(runId, { phase, requestId, status = 'completed' }) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      if (!current) return null;
      const completedAt = nowIso();
      const phases = (current.phases || []).map((item) =>
        item.phase === phase && item.requestId === requestId && item.status === 'running'
          ? { ...item, status, completedAt }
          : item
      );
      const next = {
        ...current,
        activePhase: null,
        activeRequestId: null,
        phases,
        updatedAt: completedAt
      };
      await this.#writeJsonDirect(runId, 'run.json', next, 'run_state');
      await this.#appendJsonLineDirect(runId, 'events.jsonl', {
        timestamp: completedAt,
        level: status === 'completed' ? 'info' : 'warn',
        event: 'test.phase.completed',
        data: { phase, requestId, status }
      }, 'event_log');
      return next;
    });
  }

  async recordJson(runId, relativePath, value, kind = 'data') {
    return this.#withLock(runId, () =>
      this.#writeJsonDirect(runId, relativePath, value, kind)
    );
  }

  async recordEvent(runId, { event, data = {}, level = 'info' }) {
    return this.#withLock(runId, async () => {
      const record = {
        timestamp: nowIso(),
        level,
        event,
        data: safeClone(data)
      };
      await this.#appendJsonLineDirect(runId, 'events.jsonl', record, 'event_log');
      return record;
    });
  }

  async recordTrace(runId, { event, data = {}, level = 'info' }) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      const sequence = Number(current?.traceCount || 0) + 1;
      const record = {
        sequence,
        timestamp: nowIso(),
        level,
        event,
        data: safeClone(data)
      };
      await this.#appendJsonLineDirect(runId, 'traces/agent-and-comfy.jsonl', record, 'trace_log');
      await this.#writeJsonDirect(runId, 'run.json', {
        ...current,
        traceCount: sequence,
        updatedAt: record.timestamp
      }, 'run_state');
      return record;
    });
  }

  async recordConversation(runId, { role, content, requestId = null, kind = 'script' }) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      const sequence = Number(current?.conversationCount || 0) + 1;
      const record = {
        sequence,
        timestamp: nowIso(),
        kind,
        requestId,
        role,
        content: String(content || '')
      };
      await this.#appendJsonLineDirect(runId, 'dialogue/messages.jsonl', record, 'dialogue');
      await this.#writeJsonDirect(runId, 'run.json', {
        ...current,
        conversationCount: sequence,
        updatedAt: record.timestamp
      }, 'run_state');
      return record;
    });
  }

  async recordError(runId, input) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      const incident = incidentRecord(input);
      await this.#appendJsonLineDirect(runId, 'errors/incidents.jsonl', incident, 'error_log');
      await this.#writeJsonDirect(runId, 'run.json', {
        ...current,
        incidentCount: Number(current?.incidentCount || 0) + 1,
        updatedAt: incident.timestamp
      }, 'run_state');
      return incident;
    });
  }

  assignStableIdentity(runId, result) {
    const groups = [
      ['character', result.characterAgent?.characters || [], (item) => item.name],
      ['scene', result.sceneAgent?.scenes || [], (item) => item.sceneId || item.heading],
      ['prop', result.propAgent?.props || [], (item) => item.name]
    ];
    for (const [category, items, identify] of groups) {
      for (const item of items) {
        item.entityId = stableId('test_entity', runId, category, identify(item));
      }
    }
    result.testMemory = { mode: 'test', runId, retentionHours: this.retentionHours };
    return result;
  }

  async registerArtifact(runId, {
    relativePath,
    bytes,
    contentType = 'image/png',
    category,
    entityId,
    attempt,
    view,
    source
  }) {
    return this.#withLock(runId, async () => {
      const assetId = stableId('test_asset', runId, relativePath, sha256(bytes));
      const record = await this.#writeDirect(runId, relativePath, bytes, 'generated_asset', {
        assetId,
        contentType,
        category,
        entityId,
        attempt,
        view,
        source: safeClone(source)
      });
      return record;
    });
  }

  async readAsset(runId, assetId) {
    const manifest = await this.#readManifest(runId);
    const relativePath = manifest.assets?.[String(assetId || '')];
    if (!relativePath) throw new Error('TEST_ASSET_NOT_FOUND');
    const record = manifest.files?.[relativePath];
    if (!record || record.assetId !== assetId) throw new Error('TEST_ASSET_MANIFEST_INVALID');
    const filePath = this.#ownedPath(runId, relativePath);
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 30 * 1024 * 1024) {
      throw new Error('TEST_ASSET_FILE_INVALID');
    }
    const bytes = await fs.readFile(filePath);
    if (sha256(bytes) !== record.sha256) throw new Error('TEST_ASSET_HASH_MISMATCH');
    return {
      bytes,
      contentType: record.contentType || 'application/octet-stream',
      relativePath
    };
  }

  async #readIncidentLines(runId) {
    try {
      const content = await fs.readFile(this.#ownedPath(runId, 'errors/incidents.jsonl'), 'utf8');
      return content.split(/\r?\n/).filter(Boolean).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async finalize(runId, {
    status = 'completed',
    result = null,
    error = null,
    requestId = null
  } = {}) {
    return this.#withLock(runId, async () => {
      const current = await this.getRun(runId);
      if (!current) throw new Error(`TEST_RUN_NOT_FOUND: ${runId}`);
      const completedAt = nowIso();
      const expiresAt = expiryFrom(Date.now(), this.retentionHours);
      const incidents = [
        ...await this.#readIncidentLines(runId),
        ...resultIncidents(result)
      ];
      if (error) {
        incidents.push(incidentRecord({
          stage: current.activePhase || 'run',
          error,
          severity: status === 'cancelled' ? 'warn' : 'error'
        }));
      }
      const errorSummary = summarizeIncidents(incidents);
      await this.#writeJsonDirect(runId, 'errors/summary.json', errorSummary, 'error_summary');
      const testRun = {
        mode: 'test',
        id: runId,
        status,
        rootPath: this.#runRoot(runId),
        resultPath: this.#ownedPath(runId, 'result/test-result.json'),
        manifestPath: this.#ownedPath(runId, 'manifest.json'),
        errorSummaryPath: this.#ownedPath(runId, 'errors/summary.json'),
        completedAt,
        expiresAt,
        retentionHours: this.retentionHours,
        allDataReturned: true,
        errorSummary: {
          totalIncidents: errorSummary.totalIncidents,
          uniqueProblems: errorSummary.uniqueProblems,
          byCategory: errorSummary.byCategory
        }
      };
      const finalizedResult = result ? { ...result, testRun } : null;
      if (finalizedResult) {
        await this.#writeJsonDirect(
          runId,
          'result/test-result.json',
          finalizedResult,
          'test_result'
        );
      }
      const report = {
        schemaVersion: 1,
        run: testRun,
        screenplay: {
          title: current.title,
          sourceName: current.sourceName,
          contentSha256: current.contentSha256
        },
        resultSummary: finalizedResult ? {
          chunkCount: finalizedResult.metadata?.chunkCount || 0,
          characters: finalizedResult.characterAgent?.characters?.length || 0,
          scenes: finalizedResult.sceneAgent?.scenes?.length || 0,
          props: finalizedResult.propAgent?.props?.length || 0,
          generated: finalizedResult.comfyGeneration?.completed || 0,
          generationFailed: finalizedResult.comfyGeneration?.failed || 0,
          criticPassed: finalizedResult.qualityReview?.passed?.length || 0,
          criticFailed: finalizedResult.qualityReview?.failed?.length || 0
        } : null,
        errorSummary,
        topLevelError: error ? safeClone(error) : null
      };
      await this.#writeJsonDirect(runId, 'report/test-report.json', report, 'test_report');
      const next = {
        ...current,
        status,
        activePhase: null,
        activeRequestId: null,
        completedAt,
        expiresAt,
        updatedAt: completedAt,
        finalRequestId: requestId
      };
      await this.#writeJsonDirect(runId, 'run.json', next, 'run_state');
      const manifest = await this.#readManifest(runId);
      const checksumLines = Object.values(manifest.files)
        .filter((record) => record.relativePath !== 'checksums.sha256')
        .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
        .map((record) => `${record.sha256} *${record.relativePath}`)
        .join('\n');
      await this.#writeDirect(
        runId,
        'checksums.sha256',
        Buffer.from(`${checksumLines}\n`, 'utf8'),
        'checksums',
        {},
        false
      );
      return { result: finalizedResult, report, testRun };
    });
  }

  async recoverInterruptedRuns() {
    const entries = await fs.readdir(this.testRunsRoot, { withFileTypes: true });
    let recovered = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
      const run = await readJson(path.join(this.testRunsRoot, entry.name, 'run.json'));
      if (!run || TERMINAL_STATUSES.has(run.status) || run.status === 'imported') continue;
      await this.updateRun(entry.name, {
        status: 'interrupted',
        completedAt: nowIso(),
        expiresAt: expiryFrom(Date.now(), this.retentionHours),
        activePhase: null,
        activeRequestId: null
      });
      await this.recordError(entry.name, {
        stage: run.activePhase || 'run',
        code: 'TEST_RUN_INTERRUPTED',
        retryable: true,
        message: '应用上次退出时测试任务仍在运行，已标记为中断。'
      });
      recovered += 1;
    }
    return recovered;
  }

  async cleanupExpired(now = Date.now()) {
    const entries = await fs.readdir(this.testRunsRoot, { withFileTypes: true });
    const removed = [];
    const failed = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
      const runRoot = this.#runRoot(entry.name);
      try {
        const run = await readJson(path.join(runRoot, 'run.json'));
        if (!run?.expiresAt || Date.parse(run.expiresAt) > now || run.status === 'running') continue;
        const stat = await fs.lstat(runRoot);
        const realRoot = await fs.realpath(runRoot);
        if (!stat.isDirectory() || stat.isSymbolicLink()
          || !pathIsWithin(realRoot, this.testRunsRoot)
          || path.resolve(realRoot) !== path.resolve(runRoot)) {
          throw new Error(`TEST_RUN_DELETE_TARGET_INVALID: ${runRoot}`);
        }
        await fs.rm(runRoot, { recursive: true, force: false });
        removed.push(entry.name);
      } catch (error) {
        failed.push({ runId: entry.name, message: error.message });
      }
    }
    return { removed, failed };
  }

  async listRuns() {
    const entries = await fs.readdir(this.testRunsRoot, { withFileTypes: true });
    const runs = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !RUN_ID_PATTERN.test(entry.name)) continue;
      const run = await readJson(path.join(this.testRunsRoot, entry.name, 'run.json'));
      if (run) runs.push({ ...run, rootPath: this.#runRoot(entry.name) });
    }
    return runs.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }
}

module.exports = {
  RETENTION_HOURS,
  RUN_ID_PATTERN,
  TestRunService,
  safeClone,
  testRunId
};

const fs = require('node:fs/promises');
const path = require('node:path');
const { stableId, sha256 } = require('../memory/hash');
const { safeClone } = require('../testing/run-service');
const {
  WORKSPACE_PATHS,
  pathIsWithin,
  requirePathWithin,
  safeSegment
} = require('../workspace');

function nowIso() {
  return new Date().toISOString();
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

function safeIdentity(value, fallback) {
  const segment = safeSegment(value, fallback, 120);
  if (!segment) throw new Error(`PROJECT_ID_INVALID: ${value}`);
  return segment;
}

class ProjectRunService {
  constructor({ projectsRoot = WORKSPACE_PATHS.projects } = {}) {
    this.projectsRoot = path.resolve(projectsRoot);
    this.runIndex = new Map();
    this.locks = new Map();
  }

  async initialize() {
    await fs.mkdir(this.projectsRoot, { recursive: true });
    const stat = await fs.lstat(this.projectsRoot);
    const real = await fs.realpath(this.projectsRoot);
    if (!stat.isDirectory() || stat.isSymbolicLink()
      || path.resolve(real) !== this.projectsRoot) {
      throw new Error(`PROJECT_ROOT_INVALID: ${this.projectsRoot}`);
    }
  }

  identityForScript(script) {
    const contentHash = script.contentHash || sha256(script.text || '');
    return {
      workspaceScriptId: safeIdentity(
        script.scriptRootId || stableId('workspace_script', script.title, contentHash),
        'script'
      ),
      workspaceRevisionId: safeIdentity(
        script.revisionId || stableId('workspace_revision', contentHash),
        'revision'
      ),
      contentHash
    };
  }

  #scriptRoot(workspaceScriptId) {
    return requirePathWithin(
      path.join(this.projectsRoot, safeIdentity(workspaceScriptId, 'script')),
      this.projectsRoot,
      'PROJECT_SCRIPT_PATH_INVALID'
    );
  }

  #revisionRoot(workspaceScriptId, workspaceRevisionId) {
    return requirePathWithin(
      path.join(
        this.#scriptRoot(workspaceScriptId),
        'revisions',
        safeIdentity(workspaceRevisionId, 'revision')
      ),
      this.#scriptRoot(workspaceScriptId),
      'PROJECT_REVISION_PATH_INVALID'
    );
  }

  #runRoot(identity, runId) {
    return requirePathWithin(
      path.join(
        this.#revisionRoot(identity.workspaceScriptId, identity.workspaceRevisionId),
        'runs',
        safeIdentity(runId, 'run')
      ),
      this.#revisionRoot(identity.workspaceScriptId, identity.workspaceRevisionId),
      'PROJECT_RUN_PATH_INVALID'
    );
  }

  #ownedPath(root, relativePath) {
    const normalized = String(relativePath || '').replace(/\\/g, '/');
    if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
      throw new Error(`PROJECT_RELATIVE_PATH_INVALID: ${relativePath}`);
    }
    return requirePathWithin(
      path.join(root, ...normalized.split('/')),
      root,
      'PROJECT_FILE_OUTSIDE_RUN'
    );
  }

  async #ensureSafeParent(root, filePath) {
    const relativeParent = path.relative(root, path.dirname(filePath));
    let current = root;
    for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
      const next = path.join(current, segment);
      try {
        const stat = await fs.lstat(next);
        if (!stat.isDirectory() || stat.isSymbolicLink()) {
          throw new Error(`PROJECT_PARENT_INVALID: ${next}`);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.mkdir(next);
      }
      const real = await fs.realpath(next);
      if (!pathIsWithin(real, root) || path.resolve(real) !== path.resolve(next)) {
        throw new Error(`PROJECT_PARENT_ESCAPED: ${next}`);
      }
      current = next;
    }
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

  #activeRun(runId) {
    const active = this.runIndex.get(runId);
    if (!active) throw new Error(`PROJECT_RUN_NOT_REGISTERED: ${runId}`);
    return active;
  }

  async #readManifest(root, runId) {
    return readJson(path.join(root, 'manifest.json'), {
      schemaVersion: 1,
      scope: 'project',
      runId,
      files: {},
      assets: {},
      createdAt: nowIso(),
      updatedAt: nowIso()
    });
  }

  async #writeFile(root, runId, relativePath, bytes, kind, extra = {}, updateManifest = true) {
    const destination = this.#ownedPath(root, relativePath);
    await this.#ensureSafeParent(root, destination);
    await fs.writeFile(destination, bytes, { mode: 0o600 });
    const stat = await fs.lstat(destination);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`PROJECT_FILE_INVALID: ${destination}`);
    }
    const record = {
      relativePath: relativePath.replace(/\\/g, '/'),
      kind,
      bytes: bytes.length,
      sha256: sha256(bytes),
      updatedAt: stat.mtime.toISOString(),
      ...safeClone(extra)
    };
    if (updateManifest) {
      const manifest = await this.#readManifest(root, runId);
      manifest.files[record.relativePath] = record;
      if (record.assetId) manifest.assets[record.assetId] = record.relativePath;
      manifest.updatedAt = nowIso();
      await this.#writeFile(
        root,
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

  async archiveScreenplay({ script, sourcePath }) {
    const identity = this.identityForScript(script);
    const scriptRoot = this.#scriptRoot(identity.workspaceScriptId);
    const revisionRoot = this.#revisionRoot(
      identity.workspaceScriptId,
      identity.workspaceRevisionId
    );
    await fs.mkdir(revisionRoot, { recursive: true });
    const sourceStat = await fs.lstat(path.resolve(sourcePath));
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('PROJECT_SCREENPLAY_SOURCE_INVALID');
    }
    const extension = /^\.[a-z0-9]{1,12}$/i.test(script.extension)
      ? script.extension.toLowerCase()
      : '.txt';
    const sourceBytes = await fs.readFile(path.resolve(sourcePath));
    const screenplayRoot = path.join(revisionRoot, 'screenplay');
    await fs.mkdir(screenplayRoot, { recursive: true });
    const sourceCopy = path.join(screenplayRoot, `source${extension}`);
    const normalizedCopy = path.join(screenplayRoot, 'normalized.txt');
    const metadataPath = path.join(screenplayRoot, 'metadata.json');
    await fs.writeFile(sourceCopy, sourceBytes, { mode: 0o600 });
    await fs.writeFile(normalizedCopy, Buffer.from(script.text, 'utf8'), { mode: 0o600 });
    const metadata = {
      schemaVersion: 1,
      scope: 'project',
      workspaceScriptId: identity.workspaceScriptId,
      workspaceRevisionId: identity.workspaceRevisionId,
      title: script.title,
      sourceName: script.name,
      sourceExtension: extension,
      contentSha256: identity.contentHash,
      sourceSha256: sha256(sourceBytes),
      importedAt: nowIso()
    };
    await fs.writeFile(metadataPath, jsonBytes(metadata), { mode: 0o600 });
    await fs.writeFile(path.join(scriptRoot, 'project.json'), jsonBytes({
      schemaVersion: 1,
      scope: 'project',
      workspaceScriptId: identity.workspaceScriptId,
      title: script.title,
      updatedAt: nowIso()
    }), { mode: 0o600 });
    await fs.writeFile(path.join(revisionRoot, 'checksums.sha256'), Buffer.from([
      `${sha256(sourceBytes)} *screenplay/source${extension}`,
      `${sha256(Buffer.from(script.text, 'utf8'))} *screenplay/normalized.txt`,
      `${sha256(await fs.readFile(metadataPath))} *screenplay/metadata.json`
    ].join('\n') + '\n', 'utf8'), { mode: 0o600 });
    return {
      ...identity,
      projectRoot: scriptRoot,
      revisionRoot,
      sourceCopy
    };
  }

  async beginRun({ script, runId, requestId, runType, styleBrief = '' }) {
    const identity = {
      ...this.identityForScript(script),
      workspaceScriptId: script.workspaceScriptId || this.identityForScript(script).workspaceScriptId,
      workspaceRevisionId: script.workspaceRevisionId || this.identityForScript(script).workspaceRevisionId
    };
    const root = this.#runRoot(identity, runId);
    await fs.mkdir(root, { recursive: true });
    const stat = await fs.lstat(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('PROJECT_RUN_DIRECTORY_INVALID');
    const run = {
      schemaVersion: 1,
      scope: 'project',
      runId,
      requestId,
      runType,
      status: 'running',
      styleBrief,
      workspaceScriptId: identity.workspaceScriptId,
      workspaceRevisionId: identity.workspaceRevisionId,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      completedAt: null
    };
    const manifest = {
      schemaVersion: 1,
      scope: 'project',
      runId,
      root,
      workspaceScriptId: identity.workspaceScriptId,
      workspaceRevisionId: identity.workspaceRevisionId,
      createdAt: run.createdAt,
      updatedAt: run.createdAt,
      files: {},
      assets: {}
    };
    await this.#writeFile(root, runId, 'manifest.json', jsonBytes(manifest), 'manifest', {}, false);
    this.runIndex.set(runId, { root, identity });
    await this.recordJson(runId, 'run.json', run, 'run_state');
    return {
      ...identity,
      runId,
      rootPath: root
    };
  }

  async recordJson(runId, relativePath, value, kind = 'data') {
    return this.#withLock(runId, async () => {
      const active = this.#activeRun(runId);
      return this.#writeFile(active.root, runId, relativePath, jsonBytes(value), kind);
    });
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
      const active = this.#activeRun(runId);
      const assetId = stableId('project_asset', runId, relativePath, sha256(bytes));
      return this.#writeFile(active.root, runId, relativePath, bytes, 'generated_asset', {
        assetId,
        contentType,
        category,
        entityId,
        attempt,
        view,
        source
      });
    });
  }

  async finalize(runId, { status = 'completed', result = null, error = null } = {}) {
    return this.#withLock(runId, async () => {
      const active = this.#activeRun(runId);
      const completedAt = nowIso();
      const projectRun = {
        scope: 'project',
        status,
        runId,
        rootPath: active.root,
        resultPath: path.join(active.root, 'result', 'project-result.json'),
        manifestPath: path.join(active.root, 'manifest.json'),
        completedAt
      };
      const finalizedResult = result ? { ...result, projectRun } : null;
      if (finalizedResult) {
        await this.#writeFile(
          active.root,
          runId,
          'result/project-result.json',
          jsonBytes(finalizedResult),
          'project_result'
        );
      }
      const runPath = path.join(active.root, 'run.json');
      const current = await readJson(runPath, {});
      await this.#writeFile(active.root, runId, 'run.json', jsonBytes({
        ...current,
        status,
        completedAt,
        updatedAt: completedAt,
        error: error ? safeClone(error) : null
      }), 'run_state');
      const manifest = await this.#readManifest(active.root, runId);
      const checksumLines = Object.values(manifest.files)
        .filter((record) => record.relativePath !== 'checksums.sha256')
        .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
        .map((record) => `${record.sha256} *${record.relativePath}`)
        .join('\n');
      await this.#writeFile(
        active.root,
        runId,
        'checksums.sha256',
        Buffer.from(`${checksumLines}\n`, 'utf8'),
        'checksums',
        {},
        false
      );
      return { result: finalizedResult, projectRun };
    });
  }

  async readAsset({ workspaceScriptId, workspaceRevisionId, runId, assetId }) {
    const identity = {
      workspaceScriptId: safeIdentity(workspaceScriptId, 'script'),
      workspaceRevisionId: safeIdentity(workspaceRevisionId, 'revision')
    };
    const root = this.#runRoot(identity, runId);
    const manifest = await this.#readManifest(root, runId);
    const relativePath = manifest.assets?.[String(assetId || '')];
    if (!relativePath) throw new Error('PROJECT_ASSET_NOT_FOUND');
    const record = manifest.files?.[relativePath];
    if (!record || record.assetId !== assetId) throw new Error('PROJECT_ASSET_MANIFEST_INVALID');
    const filePath = this.#ownedPath(root, relativePath);
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 30 * 1024 * 1024) {
      throw new Error('PROJECT_ASSET_FILE_INVALID');
    }
    const bytes = await fs.readFile(filePath);
    if (sha256(bytes) !== record.sha256) throw new Error('PROJECT_ASSET_HASH_MISMATCH');
    return {
      bytes,
      contentType: record.contentType || 'application/octet-stream',
      relativePath
    };
  }
}

module.exports = { ProjectRunService };

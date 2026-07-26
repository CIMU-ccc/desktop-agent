const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { hashCanonical, normalizeIdentity, stableId } = require('./hash');
const { evaluateResumePolicy } = require('./resume-policy');

const SCHEMA_VERSION = 1;

function nowIso() {
  return new Date().toISOString();
}

function json(value, fallback = null) {
  if (value === undefined) return fallback;
  return JSON.stringify(value);
}

function hydrateSummary(row, cipher) {
  const hydrated = {
    ...row,
    sourceHashes: JSON.parse(row.source_hashes_json || '[]'),
    tags: JSON.parse(row.tags_json || '[]'),
    summary: cipher.decrypt(row.summary_encrypted, {})
  };
  delete hydrated.source_hashes_json;
  delete hydrated.tags_json;
  delete hydrated.summary_encrypted;
  return hydrated;
}

class MemoryStore {
  constructor({ dbPath, cipher }) {
    if (!dbPath || !cipher) throw new Error('MEMORY_STORE_CONFIGURATION_REQUIRED');
    this.dbPath = path.resolve(dbPath);
    this.cipher = cipher;
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  close() {
    this.db.close();
  }

  backupTo(destination) {
    const resolved = path.resolve(destination);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    if (fs.existsSync(resolved)) throw new Error(`MEMORY_BACKUP_ALREADY_EXISTS:${resolved}`);
    this.db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    this.db.exec(`VACUUM INTO '${resolved.replace(/'/g, "''")}';`);
    return resolved;
  }

  migrate() {
    const version = Number(this.db.prepare('PRAGMA user_version').get().user_version || 0);
    if (version > SCHEMA_VERSION) throw new Error(`MEMORY_SCHEMA_TOO_NEW:${version}`);
    if (version < 1) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS projects (
          project_id TEXT PRIMARY KEY,
          project_key TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS screenplays (
          script_root_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          canonical_title TEXT NOT NULL,
          normalized_title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_screenplays_project_title
          ON screenplays(project_id, normalized_title, updated_at DESC);
        CREATE TABLE IF NOT EXISTS screenplay_aliases (
          script_root_id TEXT NOT NULL REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          alias TEXT NOT NULL,
          normalized_alias TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY (script_root_id, normalized_alias)
        );
        CREATE INDEX IF NOT EXISTS idx_screenplay_aliases_lookup
          ON screenplay_aliases(normalized_alias);
        CREATE TABLE IF NOT EXISTS script_revisions (
          revision_id TEXT PRIMARY KEY,
          script_root_id TEXT NOT NULL REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          revision_number INTEGER NOT NULL,
          content_sha256 TEXT NOT NULL,
          source_path_sha256 TEXT,
          source_name TEXT NOT NULL,
          extension TEXT NOT NULL,
          character_count INTEGER NOT NULL,
          line_count INTEGER NOT NULL,
          estimated_chunks INTEGER NOT NULL,
          preview_encrypted TEXT,
          content_encrypted TEXT NOT NULL,
          imported_at TEXT NOT NULL,
          UNIQUE (script_root_id, revision_number),
          UNIQUE (script_root_id, content_sha256)
        );
        CREATE INDEX IF NOT EXISTS idx_revisions_content
          ON script_revisions(content_sha256);
        CREATE INDEX IF NOT EXISTS idx_revisions_source_path
          ON script_revisions(source_path_sha256, imported_at DESC);
        CREATE TABLE IF NOT EXISTS production_runs (
          run_id TEXT PRIMARY KEY,
          script_root_id TEXT NOT NULL REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          revision_id TEXT NOT NULL REFERENCES script_revisions(revision_id) ON DELETE CASCADE,
          parent_run_id TEXT REFERENCES production_runs(run_id) ON DELETE SET NULL,
          request_id TEXT UNIQUE,
          run_type TEXT NOT NULL,
          status TEXT NOT NULL,
          started_at TEXT NOT NULL,
          completed_at TEXT,
          style_brief_encrypted TEXT,
          result_encrypted TEXT,
          error_encrypted TEXT,
          metadata_encrypted TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_runs_script
          ON production_runs(script_root_id, started_at DESC);
        CREATE TABLE IF NOT EXISTS entities (
          entity_id TEXT PRIMARY KEY,
          script_root_id TEXT NOT NULL REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          category TEXT NOT NULL,
          canonical_name TEXT NOT NULL,
          normalized_name TEXT NOT NULL,
          aliases_encrypted TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (script_root_id, category, normalized_name)
        );
        CREATE TABLE IF NOT EXISTS memory_events (
          event_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          script_root_id TEXT REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          revision_id TEXT REFERENCES script_revisions(revision_id) ON DELETE CASCADE,
          run_id TEXT REFERENCES production_runs(run_id) ON DELETE CASCADE,
          entity_id TEXT REFERENCES entities(entity_id) ON DELETE SET NULL,
          namespace TEXT NOT NULL,
          event_type TEXT NOT NULL,
          event_hash TEXT NOT NULL UNIQUE,
          payload_encrypted TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_scope
          ON memory_events(script_root_id, namespace, created_at DESC);
        CREATE TABLE IF NOT EXISTS memory_summaries (
          memory_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE CASCADE,
          script_root_id TEXT REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          revision_id TEXT REFERENCES script_revisions(revision_id) ON DELETE CASCADE,
          run_id TEXT REFERENCES production_runs(run_id) ON DELETE CASCADE,
          entity_id TEXT REFERENCES entities(entity_id) ON DELETE SET NULL,
          namespace TEXT NOT NULL,
          category TEXT NOT NULL,
          title TEXT NOT NULL,
          summary_hash TEXT NOT NULL UNIQUE,
          source_hashes_json TEXT NOT NULL,
          tags_json TEXT NOT NULL,
          summary_encrypted TEXT NOT NULL,
          supersedes_hash TEXT,
          status TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_summaries_scope
          ON memory_summaries(script_root_id, namespace, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_summaries_hash
          ON memory_summaries(summary_hash);
        CREATE TABLE IF NOT EXISTS short_term_memories (
          short_memory_id TEXT PRIMARY KEY,
          script_root_id TEXT NOT NULL REFERENCES screenplays(script_root_id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          category TEXT NOT NULL,
          importance INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          content_encrypted TEXT NOT NULL,
          status TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          promoted_memory_id TEXT REFERENCES memory_summaries(memory_id) ON DELETE SET NULL,
          UNIQUE (script_root_id, session_id, content_hash)
        );
        CREATE INDEX IF NOT EXISTS idx_short_term_active
          ON short_term_memories(script_root_id, status, expires_at DESC);
        PRAGMA user_version = 1;
        COMMIT;
      `);
    }
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const value = callback();
      this.db.exec('COMMIT;');
      return value;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {}
      throw error;
    }
  }

  ensureProject({ projectKey = 'default', name = '剧本Agent 项目' } = {}) {
    const existing = this.db.prepare('SELECT * FROM projects WHERE project_key = ?').get(projectKey);
    if (existing) return existing;
    const at = nowIso();
    const projectId = stableId('project', projectKey);
    this.db.prepare(`
      INSERT INTO projects(project_id, project_key, name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(projectId, projectKey, name, at, at);
    return this.db.prepare('SELECT * FROM projects WHERE project_id = ?').get(projectId);
  }

  findRevisionByContent(projectId, contentHash) {
    return this.db.prepare(`
      SELECT r.*, s.project_id, s.canonical_title, s.updated_at
      FROM script_revisions r
      JOIN screenplays s ON s.script_root_id = r.script_root_id
      WHERE s.project_id = ? AND r.content_sha256 = ?
      ORDER BY r.imported_at DESC
      LIMIT 1
    `).get(projectId, contentHash) || null;
  }

  findRevisionBySourcePath(projectId, sourcePathHash) {
    if (!sourcePathHash) return null;
    return this.db.prepare(`
      SELECT r.*, s.project_id, s.canonical_title, s.updated_at
      FROM script_revisions r
      JOIN screenplays s ON s.script_root_id = r.script_root_id
      WHERE s.project_id = ? AND r.source_path_sha256 = ?
      ORDER BY r.imported_at DESC
      LIMIT 1
    `).get(projectId, sourcePathHash) || null;
  }

  findScreenplaysByTitle(projectId, title) {
    const normalized = normalizeIdentity(title);
    return this.db.prepare(`
      SELECT DISTINCT s.*
      FROM screenplays s
      LEFT JOIN screenplay_aliases a ON a.script_root_id = s.script_root_id
      WHERE s.project_id = ?
        AND s.status = 'active'
        AND (s.normalized_title = ? OR a.normalized_alias = ?)
      ORDER BY s.updated_at DESC
      LIMIT 20
    `).all(projectId, normalized, normalized);
  }

  getScreenplay(scriptRootId) {
    return this.db.prepare('SELECT * FROM screenplays WHERE script_root_id = ?').get(scriptRootId) || null;
  }

  createScreenplay({ projectId, title }) {
    const at = nowIso();
    const scriptRootId = `script_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO screenplays(
        script_root_id, project_id, canonical_title, normalized_title, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'active', ?, ?)
    `).run(scriptRootId, projectId, title, normalizeIdentity(title), at, at);
    this.addAlias(scriptRootId, title);
    return this.getScreenplay(scriptRootId);
  }

  addAlias(scriptRootId, alias) {
    const cleanAlias = String(alias || '').trim();
    if (!cleanAlias) return;
    this.db.prepare(`
      INSERT OR IGNORE INTO screenplay_aliases(script_root_id, alias, normalized_alias, created_at)
      VALUES (?, ?, ?, ?)
    `).run(scriptRootId, cleanAlias, normalizeIdentity(cleanAlias), nowIso());
  }

  createRevision({ scriptRootId, contentHash, sourcePathHash, script }) {
    const existing = this.db.prepare(`
      SELECT * FROM script_revisions WHERE script_root_id = ? AND content_sha256 = ?
    `).get(scriptRootId, contentHash);
    if (existing) return existing;
    const next = this.db.prepare(`
      SELECT COALESCE(MAX(revision_number), 0) + 1 AS revision_number
      FROM script_revisions WHERE script_root_id = ?
    `).get(scriptRootId).revision_number;
    const revisionId = `revision_${crypto.randomUUID()}`;
    const at = nowIso();
    this.db.prepare(`
      INSERT INTO script_revisions(
        revision_id, script_root_id, revision_number, content_sha256, source_path_sha256,
        source_name, extension, character_count, line_count, estimated_chunks,
        preview_encrypted, content_encrypted, imported_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      revisionId,
      scriptRootId,
      next,
      contentHash,
      sourcePathHash || null,
      script.name,
      script.extension,
      script.characters,
      script.lines,
      script.estimatedChunks,
      this.cipher.encrypt(script.preview || ''),
      this.cipher.encrypt(script.text),
      at
    );
    this.db.prepare('UPDATE screenplays SET updated_at = ? WHERE script_root_id = ?')
      .run(at, scriptRootId);
    return this.getRevision(revisionId);
  }

  getRevision(revisionId, { includeContent = false } = {}) {
    const row = this.db.prepare('SELECT * FROM script_revisions WHERE revision_id = ?').get(revisionId);
    if (!row) return null;
    const result = {
      ...row,
      preview: this.cipher.decrypt(row.preview_encrypted, '')
    };
    if (includeContent) result.text = this.cipher.decrypt(row.content_encrypted, '');
    delete result.preview_encrypted;
    delete result.content_encrypted;
    return result;
  }

  startRun({
    scriptRootId,
    revisionId,
    parentRunId = null,
    requestId = null,
    runType,
    styleBrief = '',
    metadata = {}
  }) {
    if (requestId) {
      const existing = this.db.prepare('SELECT * FROM production_runs WHERE request_id = ?').get(requestId);
      if (existing) return existing;
    }
    const runId = `run_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO production_runs(
        run_id, script_root_id, revision_id, parent_run_id, request_id, run_type,
        status, started_at, style_brief_encrypted, metadata_encrypted
      ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
    `).run(
      runId,
      scriptRootId,
      revisionId,
      parentRunId,
      requestId,
      runType,
      nowIso(),
      this.cipher.encrypt(styleBrief),
      this.cipher.encrypt(metadata)
    );
    return this.db.prepare('SELECT * FROM production_runs WHERE run_id = ?').get(runId);
  }

  finishRun(runId, { status, result, error, metadata } = {}) {
    const completedAt = ['completed', 'failed', 'cancelled', 'blocked'].includes(status)
      ? nowIso()
      : null;
    this.db.prepare(`
      UPDATE production_runs
      SET status = ?,
          completed_at = COALESCE(?, completed_at),
          result_encrypted = COALESCE(?, result_encrypted),
          error_encrypted = COALESCE(?, error_encrypted),
          metadata_encrypted = COALESCE(?, metadata_encrypted)
      WHERE run_id = ?
    `).run(
      status,
      completedAt,
      result === undefined ? null : this.cipher.encrypt(result),
      error === undefined ? null : this.cipher.encrypt(error),
      metadata === undefined ? null : this.cipher.encrypt(metadata),
      runId
    );
  }

  getRun(runId, { includeResult = false } = {}) {
    const row = this.db.prepare('SELECT * FROM production_runs WHERE run_id = ?').get(runId);
    if (!row) return null;
    const hydrated = {
      ...row,
      styleBrief: this.cipher.decrypt(row.style_brief_encrypted, ''),
      error: this.cipher.decrypt(row.error_encrypted, null),
      metadata: this.cipher.decrypt(row.metadata_encrypted, {})
    };
    if (includeResult) hydrated.result = this.cipher.decrypt(row.result_encrypted, null);
    delete hydrated.style_brief_encrypted;
    delete hydrated.result_encrypted;
    delete hydrated.error_encrypted;
    delete hydrated.metadata_encrypted;
    return hydrated;
  }

  updateRunCheckpoint(runId, checkpoint) {
    const current = this.getRun(runId);
    if (!current) return null;
    const metadata = {
      ...(current.metadata || {}),
      lastCheckpoint: checkpoint,
      checkpointUpdatedAt: nowIso()
    };
    this.db.prepare(`
      UPDATE production_runs SET metadata_encrypted = ? WHERE run_id = ?
    `).run(this.cipher.encrypt(metadata), runId);
    return this.getRun(runId);
  }

  listOperations(projectId, { limit = 100 } = {}) {
    const rows = this.db.prepare(`
      SELECT pr.*, s.canonical_title, r.source_name, r.revision_number
      FROM production_runs pr
      JOIN screenplays s ON s.script_root_id = pr.script_root_id
      JOIN script_revisions r ON r.revision_id = pr.revision_id
      WHERE s.project_id = ?
      ORDER BY pr.started_at DESC
      LIMIT ?
    `).all(projectId, Math.max(1, Math.min(500, Number(limit) || 100)));
    return rows.map((row) => {
      const metadata = this.cipher.decrypt(row.metadata_encrypted, {});
      const error = this.cipher.decrypt(row.error_encrypted, null);
      const resumePolicy = evaluateResumePolicy({
        status: row.status,
        runType: row.run_type,
        lastCheckpoint: metadata.lastCheckpoint || null
      });
      return {
        runId: row.run_id,
        scriptRootId: row.script_root_id,
        revisionId: row.revision_id,
        parentRunId: row.parent_run_id,
        requestId: row.request_id,
        runType: row.run_type,
        status: row.status,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        title: row.canonical_title,
        sourceName: row.source_name,
        revisionNumber: row.revision_number,
        lastCheckpoint: metadata.lastCheckpoint || null,
        resumable: resumePolicy.resumable,
        resumeMode: resumePolicy.resumeMode,
        resumeReason: resumePolicy.resumeReason,
        error: error ? { name: error.name || 'Error', message: String(error.message || '').slice(0, 1_000) } : null
      };
    });
  }

  recoverInterruptedRuns() {
    const interruptedAt = nowIso();
    return this.db.prepare(`
      UPDATE production_runs
      SET status = 'interrupted',
          completed_at = ?,
          error_encrypted = COALESCE(error_encrypted, ?)
      WHERE status = 'running'
    `).run(
      interruptedAt,
      this.cipher.encrypt({
        name: 'InterruptedRun',
        message: '上一次应用退出时任务仍在运行，已标记为可检查的中断状态。'
      })
    );
  }

  expireShortTerm() {
    return this.db.prepare(`
      UPDATE short_term_memories
      SET status = 'expired'
      WHERE status = 'active' AND expires_at <= ?
    `).run(nowIso());
  }

  latestRun(scriptRootId, { completedOnly = false } = {}) {
    const row = this.db.prepare(`
      SELECT * FROM production_runs
      WHERE script_root_id = ?
        ${completedOnly ? "AND status = 'completed'" : ''}
      ORDER BY started_at DESC
      LIMIT 1
    `).get(scriptRootId);
    if (!row) return null;
    return this.getRun(row.run_id, { includeResult: true });
  }

  upsertEntity({ scriptRootId, category, name, aliases = [] }) {
    const normalizedName = normalizeIdentity(name);
    const existing = this.db.prepare(`
      SELECT * FROM entities
      WHERE script_root_id = ? AND category = ? AND normalized_name = ?
    `).get(scriptRootId, category, normalizedName);
    const at = nowIso();
    if (existing) {
      const previousAliases = this.cipher.decrypt(existing.aliases_encrypted, []);
      const nextAliases = [...new Set([...previousAliases, ...aliases].filter(Boolean))];
      this.db.prepare(`
        UPDATE entities SET canonical_name = ?, aliases_encrypted = ?, updated_at = ?
        WHERE entity_id = ?
      `).run(name, this.cipher.encrypt(nextAliases), at, existing.entity_id);
      return { ...existing, canonical_name: name, aliases: nextAliases, updated_at: at };
    }
    const entityId = stableId('entity', scriptRootId, category, normalizedName);
    this.db.prepare(`
      INSERT INTO entities(
        entity_id, script_root_id, category, canonical_name, normalized_name,
        aliases_encrypted, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entityId,
      scriptRootId,
      category,
      name,
      normalizedName,
      this.cipher.encrypt(aliases),
      at,
      at
    );
    return this.db.prepare('SELECT * FROM entities WHERE entity_id = ?').get(entityId);
  }

  appendEvent({
    projectId,
    scriptRootId = null,
    revisionId = null,
    runId = null,
    entityId = null,
    namespace,
    eventType,
    payload,
    createdAt = nowIso()
  }) {
    const eventHash = hashCanonical({
      projectId,
      scriptRootId,
      revisionId,
      runId,
      entityId,
      namespace,
      eventType,
      payload
    });
    const existing = this.db.prepare('SELECT * FROM memory_events WHERE event_hash = ?').get(eventHash);
    if (existing) return existing;
    const eventId = `event_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO memory_events(
        event_id, project_id, script_root_id, revision_id, run_id, entity_id,
        namespace, event_type, event_hash, payload_encrypted, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      eventId,
      projectId,
      scriptRootId,
      revisionId,
      runId,
      entityId,
      namespace,
      eventType,
      eventHash,
      this.cipher.encrypt(payload),
      createdAt
    );
    return this.db.prepare('SELECT * FROM memory_events WHERE event_id = ?').get(eventId);
  }

  writeSummary({
    projectId,
    scriptRootId = null,
    revisionId = null,
    runId = null,
    entityId = null,
    namespace,
    category,
    title,
    summary,
    sourceHashes = [],
    tags = [],
    createdAt = nowIso()
  }) {
    const normalizedSourceHashes = [...new Set(sourceHashes.filter(Boolean).map(String))].sort();
    const normalizedTags = [...new Set(tags.filter(Boolean).map(String))].sort();
    const summaryHash = hashCanonical({
      schemaVersion: SCHEMA_VERSION,
      projectId,
      scriptRootId,
      revisionId,
      runId,
      entityId,
      namespace,
      category,
      title,
      summary,
      sourceHashes: normalizedSourceHashes
    });
    const existing = this.db.prepare('SELECT * FROM memory_summaries WHERE summary_hash = ?').get(summaryHash);
    if (existing) return hydrateSummary(existing, this.cipher);
    const previous = this.db.prepare(`
      SELECT memory_id, summary_hash
      FROM memory_summaries
      WHERE project_id = ?
        AND COALESCE(script_root_id, '') = COALESCE(?, '')
        AND COALESCE(entity_id, '') = COALESCE(?, '')
        AND namespace = ?
        AND category = ?
        AND status = 'active'
      ORDER BY created_at DESC
      LIMIT 1
    `).get(projectId, scriptRootId, entityId, namespace, category);
    if (previous) {
      this.db.prepare(`UPDATE memory_summaries SET status = 'superseded' WHERE memory_id = ?`)
        .run(previous.memory_id);
    }
    const memoryId = `memory_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO memory_summaries(
        memory_id, project_id, script_root_id, revision_id, run_id, entity_id,
        namespace, category, title, summary_hash, source_hashes_json, tags_json,
        summary_encrypted, supersedes_hash, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(
      memoryId,
      projectId,
      scriptRootId,
      revisionId,
      runId,
      entityId,
      namespace,
      category,
      title,
      summaryHash,
      json(normalizedSourceHashes, '[]'),
      json(normalizedTags, '[]'),
      this.cipher.encrypt(summary),
      previous?.summary_hash || null,
      createdAt
    );
    return hydrateSummary(
      this.db.prepare('SELECT * FROM memory_summaries WHERE memory_id = ?').get(memoryId),
      this.cipher
    );
  }

  addShortTerm({
    scriptRootId,
    sessionId,
    category,
    importance,
    content,
    ttlDays = 7
  }) {
    const contentHash = hashCanonical({ scriptRootId, sessionId, category, content });
    const existing = this.db.prepare(`
      SELECT * FROM short_term_memories
      WHERE script_root_id = ? AND session_id = ? AND content_hash = ?
    `).get(scriptRootId, sessionId, contentHash);
    if (existing) return existing;
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + Math.max(1, ttlDays) * 86_400_000).toISOString();
    const shortMemoryId = `short_${crypto.randomUUID()}`;
    this.db.prepare(`
      INSERT INTO short_term_memories(
        short_memory_id, script_root_id, session_id, category, importance,
        content_hash, content_encrypted, status, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      shortMemoryId,
      scriptRootId,
      sessionId,
      category,
      Math.max(1, Math.min(5, Math.round(importance || 3))),
      contentHash,
      this.cipher.encrypt(content),
      expiresAt,
      createdAt
    );
    return this.db.prepare('SELECT * FROM short_term_memories WHERE short_memory_id = ?')
      .get(shortMemoryId);
  }

  activeShortTerm(scriptRootId, limit = 20) {
    const rows = this.db.prepare(`
      SELECT * FROM short_term_memories
      WHERE script_root_id = ?
        AND status = 'active'
        AND expires_at > ?
      ORDER BY importance DESC, created_at DESC
      LIMIT ?
    `).all(scriptRootId, nowIso(), Math.max(1, Math.min(100, limit)));
    return rows.map((row) => {
      const hydrated = {
        ...row,
        content: this.cipher.decrypt(row.content_encrypted, '')
      };
      delete hydrated.content_encrypted;
      return hydrated;
    });
  }

  activeSummaries(scriptRootId, namespaces, limit = 200) {
    const allowed = [...new Set(namespaces || [])];
    if (!allowed.length) return [];
    const placeholders = allowed.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT * FROM memory_summaries
      WHERE script_root_id = ?
        AND namespace IN (${placeholders})
        AND status = 'active'
      ORDER BY created_at DESC
      LIMIT ?
    `).all(scriptRootId, ...allowed, Math.max(1, Math.min(500, limit)));
    return rows.map((row) => hydrateSummary(row, this.cipher));
  }

  activeProjectSummaries(projectId, namespaces, limit = 50) {
    const allowed = [...new Set(namespaces || [])];
    if (!allowed.length) return [];
    const placeholders = allowed.map(() => '?').join(', ');
    const rows = this.db.prepare(`
      SELECT * FROM memory_summaries
      WHERE project_id = ?
        AND script_root_id IS NULL
        AND namespace IN (${placeholders})
        AND status = 'active'
      ORDER BY created_at DESC
      LIMIT ?
    `).all(projectId, ...allowed, Math.max(1, Math.min(200, limit)));
    return rows.map((row) => hydrateSummary(row, this.cipher));
  }

  findSummaryByHashPrefix(hashPrefix) {
    const prefix = String(hashPrefix || '').toLowerCase().replace(/[^a-f0-9]/g, '');
    if (prefix.length < 8) return [];
    const rows = this.db.prepare(`
      SELECT * FROM memory_summaries
      WHERE LOWER(summary_hash) LIKE ?
      ORDER BY created_at DESC
      LIMIT 20
    `).all(`${prefix}%`);
    return rows.map((row) => hydrateSummary(row, this.cipher));
  }

  listScreenplays(projectId) {
    return this.db.prepare(`
      SELECT
        s.*,
        (SELECT COUNT(*) FROM script_revisions r WHERE r.script_root_id = s.script_root_id) AS revision_count,
        (SELECT COUNT(*) FROM production_runs pr WHERE pr.script_root_id = s.script_root_id) AS run_count,
        (SELECT COUNT(*) FROM memory_summaries ms WHERE ms.script_root_id = s.script_root_id) AS memory_count,
        (SELECT status FROM production_runs pr WHERE pr.script_root_id = s.script_root_id ORDER BY started_at DESC LIMIT 1) AS latest_status,
        (SELECT started_at FROM production_runs pr WHERE pr.script_root_id = s.script_root_id ORDER BY started_at DESC LIMIT 1) AS latest_run_at
      FROM screenplays s
      WHERE s.project_id = ? AND s.status = 'active'
      ORDER BY s.updated_at DESC
    `).all(projectId);
  }

  screenplayDetail(scriptRootId) {
    const screenplay = this.getScreenplay(scriptRootId);
    if (!screenplay) return null;
    const revisions = this.db.prepare(`
      SELECT revision_id, revision_number, content_sha256, source_name, extension,
        character_count, line_count, estimated_chunks, imported_at
      FROM script_revisions WHERE script_root_id = ? ORDER BY revision_number DESC
    `).all(scriptRootId);
    const runs = this.db.prepare(`
      SELECT run_id, revision_id, parent_run_id, run_type, status, started_at, completed_at
      FROM production_runs WHERE script_root_id = ? ORDER BY started_at DESC LIMIT 100
    `).all(scriptRootId);
    const summaries = this.db.prepare(`
      SELECT * FROM memory_summaries
      WHERE script_root_id = ?
      ORDER BY created_at DESC
      LIMIT 300
    `).all(scriptRootId).map((row) => hydrateSummary(row, this.cipher));
    const shortTerm = this.activeShortTerm(scriptRootId, 100);
    return { screenplay, revisions, runs, summaries, shortTerm };
  }

  stats(projectId) {
    const scalar = (table, where = '', value) => {
      const query = `SELECT COUNT(*) AS count FROM ${table}${where}`;
      return Number(this.db.prepare(query).get(...(value === undefined ? [] : [value])).count || 0);
    };
    return {
      databasePath: this.dbPath,
      screenplays: scalar('screenplays', ' WHERE project_id = ?', projectId),
      revisions: scalar('script_revisions'),
      runs: scalar('production_runs'),
      summaries: scalar('memory_summaries'),
      shortTerm: scalar(
        'short_term_memories',
        " WHERE status = 'active' AND expires_at > ?",
        nowIso()
      )
    };
  }
}

module.exports = { MemoryStore, SCHEMA_VERSION };

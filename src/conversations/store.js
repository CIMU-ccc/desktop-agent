const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WORKSPACE_PATHS, pathIsWithin, requirePathWithin } = require('../workspace');
const { compactForModel, normalizeMessages, summarizeConversation, cleanText } = require('./context-engine');

const CONVERSATION_ID_PATTERN = /^[a-f0-9-]{36}$/i;
const MODE_VALUES = new Set(['formal', 'test']);
const SURFACE_VALUES = new Set(['script', 'chat']);

function nowIso() { return new Date().toISOString(); }

function clone(value, fallback = null) {
  if (value === undefined) return fallback;
  return JSON.parse(JSON.stringify(value));
}

class ConversationStore {
  constructor({ cipher, formalRoot = WORKSPACE_PATHS.conversations, testRoot = WORKSPACE_PATHS.testConversations } = {}) {
    if (!cipher) throw new Error('CONVERSATION_CIPHER_REQUIRED');
    this.cipher = cipher;
    this.roots = { formal: path.resolve(formalRoot), test: path.resolve(testRoot) };
    this.locks = new Map();
  }

  async initialize() {
    for (const root of Object.values(this.roots)) {
      await fs.mkdir(root, { recursive: true });
      const stat = await fs.lstat(root);
      const real = await fs.realpath(root);
      if (!stat.isDirectory() || stat.isSymbolicLink() || path.resolve(real) !== root) {
        throw new Error(`CONVERSATION_ROOT_INVALID:${root}`);
      }
    }
    await this.cleanupExpired();
  }

  #mode(mode) { return mode === 'test' ? 'test' : 'formal'; }

  #id(id) {
    if (!CONVERSATION_ID_PATTERN.test(String(id || ''))) throw new Error('CONVERSATION_ID_INVALID');
    return String(id).toLowerCase();
  }

  #file(mode, id) {
    const root = this.roots[this.#mode(mode)];
    return requirePathWithin(path.join(root, `${this.#id(id)}.json`), root, 'CONVERSATION_PATH_INVALID');
  }

  async #atomicWrite(filePath, value) {
    const root = path.dirname(filePath);
    if (!pathIsWithin(filePath, root)) throw new Error('CONVERSATION_WRITE_PATH_INVALID');
    const temporary = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporary, filePath);
  }

  async #withLock(id, callback) {
    const previous = this.locks.get(id) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const chain = previous.then(() => gate);
    this.locks.set(id, chain);
    await previous;
    try { return await callback(); }
    finally {
      release();
      if (this.locks.get(id) === chain) this.locks.delete(id);
    }
  }

  #hydrate(record) {
    const payload = this.cipher.decrypt(record.payloadEncrypted, {});
    const runtime = this.cipher.decrypt(record.runtimeEncrypted, {});
    const screenplayResult = record.resultEncrypted
      ? this.cipher.decrypt(record.resultEncrypted, null)
      : payload.screenplayResult || null;
    delete payload.screenplayResult;
    const summary = record.summaryEncrypted
      ? this.cipher.decrypt(record.summaryEncrypted, null)
      : record.summary || null;
    return {
      ...record,
      summary,
      payload,
      runtime,
      screenplayResult,
      summaryEncrypted: undefined,
      payloadEncrypted: undefined,
      resultEncrypted: undefined,
      runtimeEncrypted: undefined
    };
  }

  #public(record) {
    const hydrated = this.#hydrate(record);
    return {
      id: hydrated.id,
      mode: hydrated.mode,
      surface: hydrated.surface,
      title: hydrated.title,
      status: hydrated.status,
      createdAt: hydrated.createdAt,
      updatedAt: hydrated.updatedAt,
      expiresAt: hydrated.expiresAt,
      summary: hydrated.summary || null,
      ...hydrated.payload,
      screenplayResult: hydrated.screenplayResult
    };
  }

  async create({ id = crypto.randomUUID(), mode = 'formal', surface = 'script', title = '新对话' } = {}) {
    const normalizedMode = this.#mode(mode);
    const conversationId = this.#id(id);
    const existing = await this.get(conversationId, normalizedMode, { includeRuntime: true }).catch(() => null);
    if (existing) return existing;
    const at = nowIso();
    const expiresAt = normalizedMode === 'test'
      ? new Date(Date.now() + 72 * 3_600_000).toISOString()
      : null;
    const record = {
      schemaVersion: 1,
      id: conversationId,
      mode: normalizedMode,
      surface: SURFACE_VALUES.has(surface) ? surface : 'script',
      title: cleanText(title, 100) || '新对话',
      status: 'active',
      createdAt: at,
      updatedAt: at,
      expiresAt,
      summaryEncrypted: this.cipher.encrypt(summarizeConversation([])),
      payloadEncrypted: this.cipher.encrypt({ messages: [], draft: '', uiState: {}, script: null }),
      resultEncrypted: this.cipher.encrypt(null),
      runtimeEncrypted: this.cipher.encrypt({})
    };
    await this.#atomicWrite(this.#file(normalizedMode, conversationId), record);
    return this.#public(record);
  }

  async #readRecord(id, modeHint = null) {
    const modes = modeHint ? [this.#mode(modeHint)] : ['formal', 'test'];
    for (const mode of modes) {
      try {
        const record = JSON.parse(await fs.readFile(this.#file(mode, id), 'utf8'));
        if (record.id !== this.#id(id) || !MODE_VALUES.has(record.mode)) throw new Error('CONVERSATION_RECORD_INVALID');
        return record;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  async get(id, modeHint = null, { includeRuntime = false } = {}) {
    const record = await this.#readRecord(id, modeHint);
    if (!record) return null;
    const hydrated = this.#hydrate(record);
    if (includeRuntime) return hydrated;
    return this.#public(record);
  }

  async save(id, update = {}) {
    const conversationId = this.#id(id);
    return this.#withLock(conversationId, async () => {
      const current = await this.#readRecord(conversationId, update.mode);
      if (!current) throw new Error('CONVERSATION_NOT_FOUND');
      const currentPayload = this.cipher.decrypt(current.payloadEncrypted, {});
      const legacyResult = currentPayload.screenplayResult || null;
      delete currentPayload.screenplayResult;
      const currentSummary = current.summaryEncrypted
        ? this.cipher.decrypt(current.summaryEncrypted, null)
        : current.summary || null;
      const messages = update.messages === undefined
        ? normalizeMessages(currentPayload.messages)
        : normalizeMessages(update.messages);
      const summary = summarizeConversation(messages, currentSummary);
      const payload = {
        ...currentPayload,
        ...(update.payload && typeof update.payload === 'object' ? clone(update.payload, {}) : {}),
        messages,
        ...(update.draft !== undefined ? { draft: cleanText(update.draft, 20_000) } : {}),
        ...(update.uiState !== undefined ? { uiState: clone(update.uiState, {}) } : {}),
        ...(update.script !== undefined ? { script: clone(update.script) } : {}),
      };
      const resultEncrypted = update.screenplayResult === undefined
        ? current.resultEncrypted || this.cipher.encrypt(legacyResult)
        : this.cipher.encrypt(clone(update.screenplayResult));
      const runtimeEncrypted = update.runtime === undefined
        ? current.runtimeEncrypted
        : this.cipher.encrypt({
            ...this.cipher.decrypt(current.runtimeEncrypted, {}),
            ...clone(update.runtime, {})
          });
      const next = {
        ...current,
        title: cleanText(update.title ?? current.title, 100) || current.title,
        status: update.status === 'archived' ? 'archived' : current.status,
        updatedAt: nowIso(),
        summary: undefined,
        summaryEncrypted: this.cipher.encrypt(summary),
        payloadEncrypted: this.cipher.encrypt(payload),
        resultEncrypted,
        runtimeEncrypted
      };
      await this.#atomicWrite(this.#file(next.mode, conversationId), next);
      return this.#public(next);
    });
  }

  async archive(id, modeHint = null) {
    const current = await this.#readRecord(id, modeHint);
    if (!current) return false;
    await this.save(id, { mode: current.mode, status: 'archived' });
    return true;
  }

  async list({ mode = 'formal', surface = null, includeArchived = false, limit = 50 } = {}) {
    const normalizedMode = this.#mode(mode);
    const entries = await fs.readdir(this.roots[normalizedMode], { withFileTypes: true });
    const records = [];
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !/^[a-f0-9-]{36}\.json$/i.test(entry.name)) continue;
      try {
        const record = JSON.parse(await fs.readFile(path.join(this.roots[normalizedMode], entry.name), 'utf8'));
        if (!includeArchived && record.status !== 'active') continue;
        if (surface && record.surface !== surface) continue;
        if (record.expiresAt && new Date(record.expiresAt).getTime() <= Date.now()) continue;
        const summary = record.summaryEncrypted
          ? this.cipher.decrypt(record.summaryEncrypted, null)
          : record.summary || null;
        records.push({
          id: record.id, mode: record.mode, surface: record.surface, title: record.title,
          status: record.status, createdAt: record.createdAt, updatedAt: record.updatedAt,
          expiresAt: record.expiresAt, summary
        });
      } catch {}
    }
    return records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, Math.max(1, Math.min(200, Number(limit) || 50)));
  }

  async modelContext(id, options = {}) {
    const record = await this.#readRecord(id);
    if (!record) return { messages: [], summaryHash: '', compactedMessageCount: 0, approximateChars: 0 };
    const payload = this.cipher.decrypt(record.payloadEncrypted, {});
    const summary = record.summaryEncrypted
      ? this.cipher.decrypt(record.summaryEncrypted, null)
      : record.summary || null;
    return compactForModel(payload.messages, summary, options);
  }

  async messages(id, modeHint = null) {
    const record = await this.#readRecord(id, modeHint);
    if (!record) return [];
    const payload = this.cipher.decrypt(record.payloadEncrypted, {});
    return normalizeMessages(payload.messages);
  }

  async cleanupExpired(now = Date.now()) {
    const removed = [];
    const root = this.roots.test;
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || entry.isSymbolicLink() || !/^[a-f0-9-]{36}\.json$/i.test(entry.name)) continue;
      const filePath = requirePathWithin(path.join(root, entry.name), root, 'TEST_CONVERSATION_PATH_INVALID');
      try {
        const record = JSON.parse(await fs.readFile(filePath, 'utf8'));
        if (record.expiresAt && new Date(record.expiresAt).getTime() <= now) {
          await fs.unlink(filePath);
          removed.push(record.id);
        }
      } catch {}
    }
    return removed;
  }
}

module.exports = { CONVERSATION_ID_PATTERN, ConversationStore };

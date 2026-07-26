const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { PROJECT_ROOT, WORKSPACE_PATHS } = require('../workspace');

function pythonExecutable() {
  const configured = process.env.SCRIPT_AGENT_PYTHON || process.env.DESKTOP_AGENT_PYTHON;
  const bundledCandidate = path.join(
    process.env.LOCALAPPDATA || '', 'hermes', 'hermes-agent', 'venv', 'Scripts', 'python.exe'
  );
  const candidate = configured || (fs.existsSync(bundledCandidate) ? bundledCandidate : 'python');
  const base = path.basename(candidate).toLowerCase();
  if (!['python.exe', 'python'].includes(base)) throw new Error('FASTAPI_PYTHON_EXECUTABLE_REJECTED');
  return candidate;
}

class FastApiManager {
  constructor({ workspaceRoot = WORKSPACE_PATHS.root } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.child = null;
    this.baseUrl = '';
    this.token = '';
    this.status = { ready: false, api: 'FastAPI', error: '' };
  }

  async start({ timeoutMs = 15_000 } = {}) {
    if (this.status.ready) return this.health();
    this.token = crypto.randomBytes(32).toString('hex');
    const child = spawn(pythonExecutable(), [
      '-u', '-m', 'backend.app', '--workspace', this.workspaceRoot, '--token', this.token
    ], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    this.child = child;
    try {
      const ready = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('FASTAPI_START_TIMEOUT')), timeoutMs);
        const lines = readline.createInterface({ input: child.stdout });
        let stderr = '';
        child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-4000); });
        child.once('error', reject);
        child.once('exit', (code) => reject(new Error(`FASTAPI_EXIT_${code}: ${stderr}`)));
        lines.on('line', (line) => {
          try {
            const message = JSON.parse(line);
            if (message.event === 'ready' && Number.isInteger(message.port)) {
              clearTimeout(timer);
              lines.close();
              resolve(message);
            }
          } catch {}
        });
      });
      this.baseUrl = `http://127.0.0.1:${ready.port}`;
      const startedAt = Date.now();
      let health;
      while (!health && Date.now() - startedAt < timeoutMs) {
        try {
          health = await this.health();
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
      }
      if (!health) throw new Error('FASTAPI_HEALTH_TIMEOUT');
      this.status = { ...health, ready: true, api: 'FastAPI', error: '', baseUrl: this.baseUrl };
      return this.status;
    } catch (error) {
      this.status = { ready: false, api: 'FastAPI', error: error.message };
      this.stop();
      throw error;
    }
  }

  async request(route, { method = 'GET', body, form } = {}) {
    if (!this.baseUrl) throw new Error('FASTAPI_NOT_READY');
    const headers = { Authorization: `Bearer ${this.token}` };
    let requestBody;
    if (form) requestBody = form;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      requestBody = JSON.stringify(body);
    }
    const response = await fetch(`${this.baseUrl}${route}`, { method, headers, body: requestBody });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `FASTAPI_HTTP_${response.status}`);
    return data;
  }

  health() { return this.request('/health'); }
  createSession(body) { return this.request('/v1/context/sessions', { method: 'POST', body }); }
  getSession(id) { return this.request(`/v1/context/sessions/${encodeURIComponent(id)}`); }
  addMessage(id, body) { return this.request(`/v1/context/sessions/${encodeURIComponent(id)}/messages`, { method: 'POST', body }); }
  agentPacket(id, agent) { return this.request(`/v1/context/sessions/${encodeURIComponent(id)}/packet/${encodeURIComponent(agent)}`); }
  uploadAttachment(id, { bytes, name, type = 'application/octet-stream' }) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), name);
    return this.request(`/v1/context/sessions/${encodeURIComponent(id)}/attachments`, { method: 'POST', form });
  }

  publicStatus() { return { ...this.status, baseUrl: this.status.ready ? this.baseUrl : '' }; }

  stop() {
    if (this.child && !this.child.killed) this.child.kill();
    this.child = null;
    this.baseUrl = '';
    this.token = '';
    this.status = { ready: false, api: 'FastAPI', error: '' };
  }
}

module.exports = { FastApiManager, pythonExecutable };

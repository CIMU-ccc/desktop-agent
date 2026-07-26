const fs = require('node:fs');
const path = require('node:path');
const { WORKSPACE_PATHS } = require('./workspace');

const LOG_DIRECTORY = process.env.DESKTOP_AGENT_LOG_DIR
  ? path.resolve(process.env.DESKTOP_AGENT_LOG_DIR)
  : WORKSPACE_PATHS.logs;

function redactString(value) {
  return String(value)
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted-api-key]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}\b/gi, 'Bearer [redacted]')
    .replace(/([?&](?:api_?key|token|secret|authorization)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/((?:api_?key|token|secret|authorization)\s*[:=]\s*)[^\s,;]+/gi, '$1[redacted]');
}

function redact(value, key = '', depth = 0) {
  if (depth > 8) return '[depth-limited]';
  if (/api.?key|authorization|encrypted|secret|token/i.test(key)) {
    return value ? '[redacted]' : value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
      stack: redactString(String(value.stack || '')).slice(0, 8_000)
    };
  }
  if (typeof value === 'string') {
    if (/^data:image\//i.test(value)) return `[image-data-url:${value.length}]`;
    const safe = redactString(value);
    return safe.length > 12_000 ? `${safe.slice(0, 12_000)}…[truncated:${safe.length}]` : safe;
  }
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redact(item, key, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([childKey, child]) => [
      childKey,
      redact(child, childKey, depth + 1)
    ]));
  }
  return value;
}

function logFilePath(now = new Date()) {
  return path.join(LOG_DIRECTORY, `desktop-agent-${now.toISOString().slice(0, 10)}.jsonl`);
}

function logEvent(event, data = {}, level = 'info') {
  try {
    fs.mkdirSync(LOG_DIRECTORY, { recursive: true });
    const record = {
      timestamp: new Date().toISOString(),
      level,
      event,
      data: redact(data)
    };
    fs.appendFileSync(logFilePath(), `${JSON.stringify(record)}\n`, { encoding: 'utf8' });
  } catch (error) {
    console.error('Project log write failed:', error.message);
  }
}

module.exports = { LOG_DIRECTORY, logEvent, redact, redactString };

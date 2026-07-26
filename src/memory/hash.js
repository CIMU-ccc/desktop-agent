const crypto = require('node:crypto');

function normalizeUnicode(value) {
  return String(value ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n');
}

function canonicalize(value) {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value === 'string') return normalizeUnicode(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [normalizeUnicode(key), canonicalize(value[key])])
    );
  }
  return normalizeUnicode(value);
}

function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

function sha256(value) {
  const input = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return crypto.createHash('sha256').update(input).digest('hex');
}

function hashCanonical(value) {
  return sha256(canonicalJson(value));
}

function normalizeIdentity(value) {
  return normalizeUnicode(value)
    .trim()
    .toLocaleLowerCase('zh-CN')
    .replace(/\s+/g, ' ')
    .replace(/[“”"'`《》〈〉【】[\]()（）]/g, '');
}

function stableId(namespace, ...parts) {
  return `${namespace}_${sha256(parts.map(normalizeUnicode).join('\u001f')).slice(0, 24)}`;
}

module.exports = {
  canonicalJson,
  canonicalize,
  hashCanonical,
  normalizeIdentity,
  normalizeUnicode,
  sha256,
  stableId
};

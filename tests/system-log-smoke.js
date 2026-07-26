const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LOG_DIRECTORY, logEvent } = require('../src/system-log');

const marker = `log-smoke-${Date.now()}`;
const fakeKey = ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-');
logEvent('test.security.redaction', {
  marker,
  apiKey: 'must-not-appear',
  authorization: 'Bearer must-not-appear',
  embedded: `upstream failed for ${fakeKey}`,
  embeddedUrl: 'https://example.invalid/v1?api_key=abcdefghijklmnopqrstuvwxyz123456',
  image: 'data:image/png;base64,must-not-appear',
  usefulDiagnostic: 'workflow profile is visible'
});

const file = path.join(LOG_DIRECTORY, `desktop-agent-${new Date().toISOString().slice(0, 10)}.jsonl`);
const line = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).findLast((entry) => entry.includes(marker));
assert.ok(line, 'log record was not written to the project logs directory');
assert.doesNotMatch(line, /must-not-appear/);
assert.ok(!line.includes(fakeKey));
assert.ok(!line.includes('abcdefghijklmnopqrstuvwxyz123456'));
assert.match(line, /\[redacted\]/);
assert.match(line, /\[redacted-api-key\]/);
assert.match(line, /\[image-data-url:/);
assert.match(line, /workflow profile is visible/);
console.log('PROJECT_LOG_REDACTION_OK', { directory: LOG_DIRECTORY, file });

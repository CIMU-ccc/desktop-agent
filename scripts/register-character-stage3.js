const path = require('node:path');
const {
  APPROVED_FRONT_FULL_BODY_IMAGE,
  APPROVED_IDENTITY_IMAGE,
  CHARACTER_TOOL_IDS,
  characterToolManifest
} = require('../src/comfy/character-tools');
const {
  buildApprovedStage3Registry,
  loadApprovedStage3Registry,
  persistApprovedStage3Registry
} = require('../src/comfy/stage3-registry');
const { logEvent } = require('../src/system-log');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const LOG_ROOT = path.join(PROJECT_ROOT, 'logs');
const COMFY_ROOT = 'E:\\ComfyUI';

const DEFAULTS = Object.freeze({
  front: path.join(COMFY_ROOT, 'input', 'character_front_full_body_approved_v1.png'),
  side: path.join(COMFY_ROOT, 'input', 'character_side_full_body_approved_v1.png'),
  back: path.join(COMFY_ROOT, 'input', 'character_back_full_body_approved_v1.png'),
  frontReport: path.join(LOG_ROOT, 'character-stage2-final-review.json'),
  sideReport: path.join(LOG_ROOT, 'character-stage3-side-review.json'),
  backReport: path.join(LOG_ROOT, 'character-stage3-back-review.json'),
  jointReport: path.join(LOG_ROOT, 'character-stage3-joint-review.json'),
  output: path.join(LOG_ROOT, 'character-stage3-approved-registry.json')
});

function usage() {
  return [
    'Usage:',
    '  node scripts/register-character-stage3.js [options]',
    '',
    'Options:',
    '  --front PATH          approved front PNG',
    '  --side PATH           approved side PNG',
    '  --back PATH           approved back PNG',
    '  --front-report PATH   front critic JSON',
    '  --side-report PATH    side critic JSON',
    '  --back-report PATH    back critic JSON',
    '  --joint-report PATH   joint critic JSON',
    '  --asset-root PATH     allowed PNG root (repeatable)',
    '  --report-root PATH    allowed report root (repeatable)',
    '  --output PATH         immutable registry JSON destination',
    '  --verify PATH         verify an existing registry without writing',
    '  --help'
  ].join('\n');
}

function absolute(value) {
  return path.resolve(value);
}

function parseArgs(argv) {
  const values = { ...DEFAULTS, assetRoots: [], reportRoots: [], verify: '' };
  const scalar = new Map([
    ['--front', 'front'], ['--side', 'side'], ['--back', 'back'],
    ['--front-report', 'frontReport'], ['--side-report', 'sideReport'],
    ['--back-report', 'backReport'], ['--joint-report', 'jointReport'],
    ['--output', 'output'], ['--verify', 'verify']
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--help') return { help: true };
    if (flag === '--asset-root' || flag === '--report-root') {
      const value = argv[++index];
      if (!value) throw new Error(`${flag} requires a path.`);
      values[flag === '--asset-root' ? 'assetRoots' : 'reportRoots'].push(absolute(value));
      continue;
    }
    const key = scalar.get(flag);
    if (!key) throw new Error(`Unknown option: ${flag}`);
    const value = argv[++index];
    if (!value) throw new Error(`${flag} requires a path.`);
    values[key] = absolute(value);
  }
  if (!values.assetRoots.length) values.assetRoots = [path.join(COMFY_ROOT, 'input'), path.join(COMFY_ROOT, 'output')];
  if (!values.reportRoots.length) values.reportRoots = [LOG_ROOT];
  return values;
}

function pendingStage3Tool() {
  const inventory = {
    capabilities: {
      ipAdapter: { inputImages: [APPROVED_IDENTITY_IMAGE, APPROVED_FRONT_FULL_BODY_IMAGE] },
      controlNet: { models: [], preprocessors: [] },
      reactor: {}
    }
  };
  const tool = characterToolManifest(inventory)
    .find((candidate) => candidate.id === CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND);
  if (!tool || tool.dispatchable !== false) {
    throw new Error('CHARACTER_STAGE3_TOOL_TEMPLATE_INVALID: expected a read-only pending tool.');
  }
  return tool;
}

function conciseSummary(record, registryPath, written) {
  return {
    ok: true,
    registryPath,
    written,
    status: record.tool.status,
    dispatchable: record.tool.dispatchable,
    threshold: record.tool.approval.threshold,
    hashes: record.tool.approval.assetHashes,
    reports: Object.fromEntries(Object.entries(record.tool.approval.reports).map(([key, report]) => [
      key,
      { stage: (report.result || report).stage, score: (report.result || report).stageScore, passed: (report.result || report).passed }
    ]))
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  if (options.verify) {
    const record = loadApprovedStage3Registry({
      registryPath: options.verify,
      registryRoots: options.reportRoots,
      assetRoots: options.assetRoots,
      reportRoots: options.reportRoots
    });
    process.stdout.write(`${JSON.stringify(conciseSummary(record, options.verify, false), null, 2)}\n`);
    return;
  }
  const record = buildApprovedStage3Registry({
    tool: pendingStage3Tool(),
    assetPaths: { front: options.front, side: options.side, back: options.back },
    reportPaths: {
      front: options.frontReport,
      side: options.sideReport,
      back: options.backReport,
      joint: options.jointReport
    },
    assetRoots: options.assetRoots,
    reportRoots: options.reportRoots,
    threshold: 85
  });
  const persisted = persistApprovedStage3Registry(record, {
    outputPath: options.output,
    outputRoots: options.reportRoots
  });
  logEvent('character.stage3.registry.persisted', {
    registryPath: persisted.path,
    written: persisted.written,
    dispatchable: false,
    assetHashes: record.tool.approval.assetHashes,
    reportScores: Object.fromEntries(Object.entries(record.tool.approval.reports).map(([key, report]) => [
      key, (report.result || report).stageScore
    ]))
  });
  process.stdout.write(`${JSON.stringify(conciseSummary(persisted.record, persisted.path, persisted.written), null, 2)}\n`);
}

try {
  main();
} catch (error) {
  process.stderr.write(`${error.code || error.name || 'Error'}: ${error.message}\n`);
  process.exitCode = 1;
}

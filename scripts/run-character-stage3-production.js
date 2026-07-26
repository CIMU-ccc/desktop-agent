const fs = require('node:fs');
const path = require('node:path');
const {
  buildDryRunPlan,
  runCharacterStage3Production
} = require('../src/agent/character-stage3-production');
const {
  createRuntimeDependencies,
  defaultConfig
} = require('../src/agent/character-stage3-runtime');

function usage() {
  return [
    'Character stage-3 production runner',
    '',
    'Safe default (no ComfyUI queue, Photoshop, critic API, or file registration):',
    '  npm run character:stage3',
    '',
    'Execute the autonomous production state machine:',
    '  npm run character:stage3 -- --execute',
    '',
    'Options:',
    '  --config PATH   merge a local JSON config over the frozen project defaults',
    '  --execute       permit ComfyUI, Photoshop and critic execution',
    '  --help'
  ].join('\n');
}

function parseArgs(argv) {
  const options = { execute: false, configPath: '' };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--help') return { help: true };
    if (value === '--execute') options.execute = true;
    else if (value === '--config') {
      const configPath = argv[++index];
      if (!configPath) throw new Error('--config requires a JSON path.');
      options.configPath = path.resolve(configPath);
    } else throw new Error(`Unknown option: ${value}`);
  }
  return options;
}

function loadOverrides(configPath) {
  if (!configPath) return {};
  const stat = fs.lstatSync(configPath);
  if (!stat.isFile() || stat.isSymbolicLink() || path.extname(configPath).toLowerCase() !== '.json') {
    throw new Error('Config must be a regular local JSON file.');
  }
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

function summary(state) {
  const activeViews = Array.isArray(state.activeViews) ? state.activeViews : ['side', 'back'];
  return {
    taskId: state.taskId,
    viewMode: state.viewMode,
    activeViews,
    jointStage: state.jointStage,
    status: state.status,
    dispatchable: state.dispatchable,
    qualified: state.qualified,
    failed: state.failed,
    humanTakeover: state.humanTakeover,
    paused: state.paused,
    failures: {
      ...Object.fromEntries(activeViews.map((view) => [view, state.lanes?.[view]?.failureCount])),
      joint: state.jointFailureCount
    }
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const config = defaultConfig(loadOverrides(options.configPath));
  if (!options.execute) {
    process.stdout.write(`${JSON.stringify(buildDryRunPlan(config), null, 2)}\n`);
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const state = await runCharacterStage3Production({
      config,
      dependencies: createRuntimeDependencies(config),
      signal: controller.signal
    });
    process.stdout.write(`${JSON.stringify(summary(state), null, 2)}\n`);
    if (state.status !== 'approved') process.exitCode = 2;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

main().catch((error) => {
  process.stderr.write(`${error.code || error.name || 'Error'}: ${error.message}\n`);
  process.exitCode = 1;
});

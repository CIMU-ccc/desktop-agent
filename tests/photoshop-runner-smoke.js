const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  DEFAULT_PHOTOSHOP_JOBS,
  PhotoshopRunnerError,
  createPhotoshopRunner,
  createWindowsPhotoshopProcessController,
  runAllowlistedElectronHelper
} = require('../src/comfy/photoshop-runner');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-agent-photoshop-runner-'));
const scriptsRoot = path.join(tempRoot, 'project', 'scripts');
const stagingRoot = path.join(tempRoot, 'ComfyUI', 'input', 'desktop_agent_photoshop_runner');
const outputRoot = path.join(tempRoot, 'ComfyUI', 'output', 'DesktopAgent', 'Photoshop');
const photoshopExecutable = path.join(tempRoot, 'Adobe', 'Photoshop.exe');
const scriptFile = 'safe-character-cutout.jsx';
const outputNames = ['safe-character.png', 'safe-character.psd'];
const jobs = {
  safe_character_cutout: {
    scriptFile,
    expectedOutputs: outputNames
  }
};

fs.mkdirSync(scriptsRoot, { recursive: true });
fs.mkdirSync(outputRoot, { recursive: true });
fs.mkdirSync(path.dirname(photoshopExecutable), { recursive: true });
fs.writeFileSync(path.join(scriptsRoot, scriptFile), '#target photoshop\n// safe fixture\n');
fs.writeFileSync(photoshopExecutable, 'test-only executable placeholder');

function markerText(token, { status = 'OK', documentsBefore = 0, documentsAfter = 0, error = '' } = {}) {
  return [
    `token=${token}`,
    `status=${status}`,
    `documentsBefore=${documentsBefore}`,
    `documentsAfter=${documentsAfter}`,
    `error=${error}`
  ].join('\n');
}

function makeController({
  initiallyRunning = false,
  marker = {},
  writeOutputs = true,
  updateOutputs = true,
  omitMarker = false
} = {}) {
  let pids = initiallyRunning ? [7001] : [];
  const calls = { launchWithJsx: 0, stagedScript: null, wrapper: null };
  return {
    calls,
    async listPhotoshopProcessIds() {
      return [...pids];
    },
    async launchPhotoshopWithJsx({ jsxPath, markerPath, token, expectedOutputs }) {
      calls.launchWithJsx += 1;
      pids = [8001];
      calls.wrapper = fs.readFileSync(jsxPath, 'utf8');
      const stagedMatch = calls.wrapper.match(/var __runnerScript = new File\("([^"]+)"\)/);
      assert.ok(stagedMatch, 'wrapper contains one staged JSX path');
      calls.stagedScript = stagedMatch[1];
      assert.match(calls.stagedScript, /^[\x20-\x7e]+$/);
      assert.equal(fs.readFileSync(calls.stagedScript, 'utf8'), '#target photoshop\n// safe fixture\n');
      if (writeOutputs) {
        for (const outputPath of expectedOutputs) {
          if (updateOutputs || !fs.existsSync(outputPath)) {
            fs.writeFileSync(outputPath, `fresh-${path.extname(outputPath)}`);
          }
        }
      }
      if (!omitMarker) {
        fs.writeFileSync(markerPath, markerText(token, marker));
        const before = marker.documentsBefore ?? 0;
        const after = marker.documentsAfter ?? 0;
        if (/var __runnerQuitWhenBlank = true;/.test(calls.wrapper) && before === 0 && after === 0) {
          pids = [];
        }
      }
      return { pid: 8001 };
    }
  };
}

function makeRunner(processController, overrides = {}) {
  return createPhotoshopRunner({
    scriptsRoot,
    stagingRoot,
    outputRoot,
    photoshopExecutable,
    jobs,
    processController,
    platform: 'win32',
    logger() {},
    ...overrides
  });
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof PhotoshopRunnerError);
    assert.equal(error.code, code);
    return true;
  });
}

async function main() {
  assert.deepEqual(
    DEFAULT_PHOTOSHOP_JOBS.character_stage3_side_hair_mask,
    {
      scriptFile: 'photoshop-character-stage3-side-hair-mask.jsx',
      expectedOutputs: [
        'character_stage3_side_hair_mask.png',
        'character_stage3_side_hair_mask.psd'
      ]
    },
    'the local side-hair mask is an explicit Photoshop allowlisted job'
  );
  assert.deepEqual(
    DEFAULT_PHOTOSHOP_JOBS.character_stage3_side_hair_local_cutout,
    {
      scriptFile: 'photoshop-character-stage3-side-hair-local-cutout.jsx',
      expectedOutputs: [
        'character_stage3_side_hair_local_cutout.png',
        'character_stage3_side_hair_local_cutout.psd'
      ]
    },
    'the side-hair alpha update is a fixed ROI Photoshop allowlisted job'
  );
  const spawnCalls = [];
  const windowsController = createWindowsPhotoshopProcessController({
    spawnImpl(executablePath, args, options) {
      spawnCalls.push({ executablePath, args, options });
      const child = new EventEmitter();
      child.pid = 6111;
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
    execFileImpl(file, args, options, callback) {
      callback(null, 'INFO: No tasks are running which match the specified criteria.\r\n', '');
    }
  });
  const directLaunch = await windowsController.launchPhotoshopWithJsx({
    executablePath: 'D:\\PS\\Adobe Photoshop 2023\\Photoshop.exe',
    jsxPath: 'E:\\ComfyUI\\input\\desktop_agent_photoshop_runner\\safe-runner.jsx'
  });
  assert.equal(directLaunch.pid, 6111);
  assert.equal(spawnCalls.length, 1, 'a fresh run uses exactly one Photoshop launch');
  assert.deepEqual(spawnCalls[0].args, [
    '-r', 'E:\\ComfyUI\\input\\desktop_agent_photoshop_runner\\safe-runner.jsx'
  ]);
  assert.equal(spawnCalls[0].options.windowsHide, false, 'Photoshop -r keeps its required GUI launch mode');
  assert.equal(windowsController.launchPhotoshop, undefined, 'a naked Photoshop launch API is not exposed');
  assert.equal(windowsController.executeJsx, undefined, 'a second JSX-forwarding API is not exposed');
  assert.equal(windowsController.requestClose, undefined, 'closing is handled only inside the owned launch wrapper');

  await expectCode(runAllowlistedElectronHelper({ helperId: '../arbitrary-script' }), 'LOCAL_HELPER_NOT_ALLOWLISTED');
  await expectCode(runAllowlistedElectronHelper({
    helperId: 'character_stage3_alpha_check', args: ['unsafe\nargument']
  }), 'LOCAL_HELPER_ARGUMENT_INVALID');

  const dryController = makeController();
  const dryPlan = await makeRunner(dryController).run({ jobId: 'safe_character_cutout', dryRun: true });
  assert.equal(dryPlan.dryRun, true);
  assert.equal(dryController.calls.launchWithJsx, 0);
  assert.equal(fs.existsSync(stagingRoot), false, 'dry-run creates no staging files');
  assert.match(dryPlan.plan.stagedScriptPath, /^[\x20-\x7e]+$/);

  const ownedController = makeController();
  const ownedResult = await makeRunner(ownedController).run({
    jobId: 'safe_character_cutout', timeoutMs: 2_000, startupTimeoutMs: 2_000, pollIntervalMs: 10
  });
  assert.equal(ownedResult.ok, true);
  assert.equal(ownedResult.startedPhotoshop, true);
  assert.equal(ownedResult.reusedExistingPhotoshop, false);
  assert.equal(ownedResult.closeAttempted, true);
  assert.equal(ownedResult.closeConfirmed, true);
  assert.equal(ownedController.calls.launchWithJsx, 1);
  assert.match(ownedController.calls.wrapper, /__runnerBefore === 0 && __runnerAfter === 0\) \{ app\.quit\(\); \}/);
  assert.deepEqual(
    new Set(ownedResult.outputs.map((output) => path.extname(output.path))),
    new Set(['.png', '.psd'])
  );
  assert.deepEqual(fs.readdirSync(stagingRoot), [], 'runner deletes only its own staged control files');

  for (const outputName of outputNames) fs.unlinkSync(path.join(outputRoot, outputName));
  const existingController = makeController({ initiallyRunning: true });
  let existingSleepCalls = 0;
  await assert.rejects(makeRunner(existingController, {
    sleep: async () => { existingSleepCalls += 1; }
  }).run({
    jobId: 'safe_character_cutout', timeoutMs: 2_000, startupTimeoutMs: 2_000, pollIntervalMs: 10
  }), (error) => {
    assert.ok(error instanceof PhotoshopRunnerError);
    assert.equal(error.code, 'PHOTOSHOP_ALREADY_RUNNING_MANUAL_REQUIRED');
    assert.equal(error.details.reason, 'ALREADY_RUNNING');
    assert.equal(error.details.action, 'MANUAL_REQUIRED');
    return true;
  });
  assert.equal(existingController.calls.launchWithJsx, 0);
  assert.equal(existingSleepCalls, 0, 'an already-running Photoshop fails immediately without polling');

  const jsxErrorController = makeController({ marker: { status: 'ERROR', error: 'fixture JSX failed' } });
  await expectCode(makeRunner(jsxErrorController).run({
    jobId: 'safe_character_cutout', timeoutMs: 2_000, startupTimeoutMs: 2_000, pollIntervalMs: 10
  }), 'PHOTOSHOP_JSX_FAILED');

  for (const outputName of outputNames) {
    const outputPath = path.join(outputRoot, outputName);
    fs.writeFileSync(outputPath, 'old');
    fs.utimesSync(outputPath, new Date(1_000), new Date(1_000));
  }
  const unchangedController = makeController({ updateOutputs: false });
  await expectCode(makeRunner(unchangedController).run({
    jobId: 'safe_character_cutout', timeoutMs: 2_000, startupTimeoutMs: 2_000, pollIntervalMs: 10
  }), 'PHOTOSHOP_OUTPUT_NOT_UPDATED');

  let virtualNow = 0;
  const timeoutController = makeController({ omitMarker: true, writeOutputs: false });
  await expectCode(makeRunner(timeoutController, {
    now: () => virtualNow,
    sleep: async (milliseconds) => { virtualNow += milliseconds; }
  }).run({
    jobId: 'safe_character_cutout', timeoutMs: 1_000, startupTimeoutMs: 1_000, pollIntervalMs: 100
  }), 'PHOTOSHOP_RUN_TIMEOUT');
  assert.equal(timeoutController.calls.launchWithJsx, 1);

  await expectCode(makeRunner(makeController()).run({ jobId: '../unsafe', dryRun: true }), 'PHOTOSHOP_JOB_NOT_ALLOWLISTED');

  const fixedToken = 'ab'.repeat(16);
  const unknownCollisionPath = path.join(stagingRoot, `safe_character_cutout-${fixedToken}-runner.jsx`);
  fs.mkdirSync(stagingRoot, { recursive: true });
  fs.writeFileSync(unknownCollisionPath, 'unknown user-owned fixture');
  await expectCode(makeRunner(makeController(), {
    cryptoImpl: {
      randomBytes: () => Buffer.from(fixedToken, 'hex'),
      createHash: crypto.createHash
    }
  }).run({
    jobId: 'safe_character_cutout', timeoutMs: 2_000, startupTimeoutMs: 2_000, pollIntervalMs: 10
  }), 'PHOTOSHOP_STAGING_COLLISION');
  assert.equal(
    fs.readFileSync(unknownCollisionPath, 'utf8'),
    'unknown user-owned fixture',
    'a colliding file not created by the runner is never changed or deleted'
  );
  fs.unlinkSync(unknownCollisionPath);

  assert.throws(() => createPhotoshopRunner({
    scriptsRoot,
    stagingRoot,
    outputRoot,
    photoshopExecutable,
    jobs: {
      unsafe_job: {
        scriptFile: '../unknown.jsx',
        expectedOutputs: ['asset.png', 'asset.psd']
      }
    },
    processController: makeController(),
    platform: 'win32',
    logger() {}
  }), /PHOTOSHOP_SCRIPT_NOT_ALLOWLISTED/);

  console.log('photoshop runner smoke: ok');
}

main()
  .finally(() => fs.rmSync(tempRoot, { recursive: true, force: true }))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

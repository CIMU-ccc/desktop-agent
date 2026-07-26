const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { logEvent } = require('../system-log');

const DEFAULT_PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_SCRIPTS_ROOT = path.join(DEFAULT_PROJECT_ROOT, 'scripts');
const DEFAULT_STAGING_ROOT = 'E:\\ComfyUI\\input\\desktop_agent_photoshop_runner';
const DEFAULT_OUTPUT_ROOT = 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop';
const DEFAULT_PHOTOSHOP_EXECUTABLE = 'D:\\PS\\Adobe Photoshop 2023\\Photoshop.exe';
const MAX_JSX_BYTES = 1024 * 1024;
const DEFAULT_ELECTRON_EXECUTABLE = path.join(DEFAULT_PROJECT_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');

const ALLOWLISTED_ELECTRON_HELPERS = Object.freeze({
  character_stage3_alpha_check: 'scripts/check-character-stage3-alpha.js',
  character_stage2_front_review: 'scripts/character-review-front.js',
  character_stage3_side_review: 'scripts/character-review-side.js',
  character_stage3_back_preflight_review: 'scripts/character-review-back-preflight.js',
  character_stage3_back_final_review: 'scripts/character-review-back.js',
  character_stage3_front_side_joint_review: 'scripts/character-review-front-side.js',
  character_stage3_joint_review: 'scripts/character-review-joint.js'
});

const DEFAULT_PHOTOSHOP_JOBS = Object.freeze({
  character_front_stage2_cutout: Object.freeze({
    scriptFile: 'photoshop-character-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_front_body_stage2_final.png',
      'character_front_body_stage2_final.psd'
    ])
  }),
  character_stage3_side_cutout: Object.freeze({
    scriptFile: 'photoshop-character-stage3-side-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_side_stage3_final.png',
      'character_side_stage3_final.psd'
    ])
  }),
  character_stage3_back_cutout: Object.freeze({
    scriptFile: 'photoshop-character-stage3-back-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_back_stage3_final.png',
      'character_back_stage3_final.psd'
    ])
  }),
  character_stage3_back_tone: Object.freeze({
    scriptFile: 'photoshop-character-stage3-back-tone.jsx',
    expectedOutputs: Object.freeze([
      'character_back_stage3_tone_v1.png',
      'character_back_stage3_tone_v1.psd'
    ])
  }),
  character_stage3_production_side_cutout: Object.freeze({
    scriptFile: 'photoshop-character-stage3-production-side-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_stage3_side_production.png',
      'character_stage3_side_production.psd'
    ])
  }),
  character_stage3_side_hair_mask: Object.freeze({
    scriptFile: 'photoshop-character-stage3-side-hair-mask.jsx',
    expectedOutputs: Object.freeze([
      'character_stage3_side_hair_mask.png',
      'character_stage3_side_hair_mask.psd'
    ])
  }),
  character_stage3_side_hair_local_cutout: Object.freeze({
    scriptFile: 'photoshop-character-stage3-side-hair-local-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_stage3_side_hair_local_cutout.png',
      'character_stage3_side_hair_local_cutout.psd'
    ])
  }),
  character_stage3_production_back_cutout: Object.freeze({
    scriptFile: 'photoshop-character-stage3-production-back-cutout.jsx',
    expectedOutputs: Object.freeze([
      'character_stage3_back_production.png',
      'character_stage3_back_production.psd'
    ])
  }),
  character_stage3_back_boot_geometry_v10: Object.freeze({
    scriptFile: 'photoshop-character-stage3-back-boot-geometry-v10.jsx',
    expectedOutputs: Object.freeze([
      'character_back_stage3_boot_v10_geometry.png',
      'character_back_stage3_boot_v10_geometry.psd'
    ])
  })
});

class PhotoshopRunnerError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'PhotoshopRunnerError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new PhotoshopRunnerError(code, message, details);
}

function isWithinRoot(candidate, root, pathImpl = path) {
  const relative = pathImpl.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !pathImpl.isAbsolute(relative));
}

function isAscii(value) {
  return /^[\x20-\x7e]+$/.test(value);
}

function safeJsxString(value) {
  return JSON.stringify(String(value).replace(/\\/g, '/'));
}

function spawnAndDetach(executablePath, args, spawnImpl = childProcess.spawn) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawnImpl(executablePath, args, {
      detached: false,
      stdio: 'ignore',
      // Photoshop's -r automation entry point does not execute reliably when
      // its GUI process is created hidden. The wrapper still permits only the
      // allowlisted staged JSX and closes a task-owned blank session afterward.
      windowsHide: false
    });
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref?.();
      resolve({ pid: child.pid });
    });
  });
}

function execFileAsync(file, args, options, execFileImpl = childProcess.execFile) {
  return new Promise((resolve, reject) => {
    execFileImpl(file, args, options, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function runAllowlistedElectronHelper({
  helperId,
  args = [],
  signal,
  timeoutMs = 360_000,
  projectRoot = DEFAULT_PROJECT_ROOT,
  electronExecutable = DEFAULT_ELECTRON_EXECUTABLE,
  spawnImpl = childProcess.spawn
} = {}) {
  if (!Object.prototype.hasOwnProperty.call(ALLOWLISTED_ELECTRON_HELPERS, helperId)) {
    return Promise.reject(new PhotoshopRunnerError('LOCAL_HELPER_NOT_ALLOWLISTED', `Unknown local helper: ${helperId || 'missing'}`));
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string' || arg.length > 4_096 || /[\0\r\n]/.test(arg))) {
    return Promise.reject(new PhotoshopRunnerError('LOCAL_HELPER_ARGUMENT_INVALID', 'Local helper arguments must be short control-character-free strings.'));
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 15 * 60_000) {
    return Promise.reject(new PhotoshopRunnerError('LOCAL_HELPER_TIMEOUT_INVALID', 'Local helper timeout must be between 1 second and 15 minutes.'));
  }
  const root = path.resolve(projectRoot);
  const executable = path.resolve(electronExecutable);
  const scriptPath = path.resolve(root, ALLOWLISTED_ELECTRON_HELPERS[helperId]);
  try {
    if (path.basename(executable).toLowerCase() !== 'electron.exe') {
      fail('LOCAL_HELPER_EXECUTABLE_INVALID', 'Only the bundled Electron executable is allowed.');
    }
    assertRegularFile(fs, executable, 'LOCAL_HELPER_EXECUTABLE_INVALID', 'Bundled Electron executable');
    assertRegularFile(fs, scriptPath, 'LOCAL_HELPER_SCRIPT_INVALID', 'Allowlisted Electron helper');
    const realRoot = fs.realpathSync(root);
    const realScript = fs.realpathSync(scriptPath);
    if (!isWithinRoot(realScript, realRoot)) {
      fail('LOCAL_HELPER_SCRIPT_INVALID', 'Allowlisted helper resolved outside the project.');
    }
  } catch (error) {
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, [scriptPath, ...args], {
      cwd: root,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      callback(value);
    };
    const abort = () => {
      child.kill();
      finish(reject, Object.assign(new Error('Allowlisted local helper aborted.'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(reject, new PhotoshopRunnerError('LOCAL_HELPER_TIMEOUT', `${helperId} exceeded its timeout.`));
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 2 * 1024 * 1024) abort();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 2 * 1024 * 1024) abort();
    });
    child.once('error', (error) => finish(reject, error));
    child.once('exit', (code) => {
      if (signal?.aborted) return abort();
      if (code === 0) finish(resolve, { stdout, stderr });
      else finish(reject, new PhotoshopRunnerError(
        'LOCAL_HELPER_FAILED',
        `${helperId} exited ${code}: ${(stderr || stdout).slice(-4_000)}`
      ));
    });
  });
}

function createWindowsPhotoshopProcessController({
  spawnImpl = childProcess.spawn,
  execFileImpl = childProcess.execFile
} = {}) {
  return {
    async listPhotoshopProcessIds() {
      const { stdout } = await execFileAsync(
        'tasklist.exe',
        ['/FI', 'IMAGENAME eq Photoshop.exe', '/FO', 'CSV', '/NH'],
        { encoding: 'utf8', windowsHide: true, timeout: 10_000 },
        execFileImpl
      );
      const ids = [];
      for (const line of stdout.split(/\r?\n/)) {
        const match = line.match(/^"Photoshop\.exe","(\d+)"/i);
        if (match) ids.push(Number(match[1]));
      }
      return [...new Set(ids)].filter(Number.isSafeInteger).sort((a, b) => a - b);
    },

    launchPhotoshopWithJsx({ executablePath, jsxPath }) {
      return spawnAndDetach(executablePath, ['-r', jsxPath], spawnImpl);
    }
  };
}

function normalizeJobs(jobs, outputRoot, pathImpl = path) {
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    fail('PHOTOSHOP_JOB_REGISTRY_INVALID', 'The job registry must be an object.');
  }
  const normalized = {};
  for (const [jobId, job] of Object.entries(jobs)) {
    if (!/^[a-z0-9_]+$/.test(jobId)) {
      fail('PHOTOSHOP_JOB_ID_INVALID', `Unsafe job id: ${jobId}`);
    }
    const scriptFile = String(job?.scriptFile || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.jsx$/i.test(scriptFile)
      || pathImpl.basename(scriptFile) !== scriptFile) {
      fail('PHOTOSHOP_SCRIPT_NOT_ALLOWLISTED', `Unsafe JSX filename for ${jobId}.`);
    }
    const expected = Array.isArray(job?.expectedOutputs) ? job.expectedOutputs : [];
    const extensions = new Set(expected.map((item) => pathImpl.extname(String(item)).toLowerCase()));
    if (!expected.length || !extensions.has('.png') || !extensions.has('.psd')) {
      fail('PHOTOSHOP_OUTPUT_CONTRACT_INVALID', `${jobId} must declare PNG and PSD outputs.`);
    }
    const expectedOutputs = expected.map((item) => {
      const filename = String(item || '');
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\.(png|psd)$/i.test(filename)
        || pathImpl.basename(filename) !== filename) {
        fail('PHOTOSHOP_OUTPUT_CONTRACT_INVALID', `Unsafe output filename for ${jobId}.`);
      }
      return pathImpl.resolve(outputRoot, filename);
    });
    normalized[jobId] = Object.freeze({ scriptFile, expectedOutputs: Object.freeze(expectedOutputs) });
  }
  return Object.freeze(normalized);
}

function assertRegularFile(fsImpl, filePath, code, label) {
  let stat;
  try {
    stat = fsImpl.lstatSync(filePath);
  } catch (error) {
    fail(code, `${label} does not exist.`, { path: filePath, cause: error.message });
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    fail(code, `${label} must be a regular, non-symbolic-link file.`, { path: filePath });
  }
  return stat;
}

function parseMarker(content, expectedToken) {
  const values = {};
  for (const line of String(content || '').split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator > 0) values[line.slice(0, separator)] = line.slice(separator + 1);
  }
  if (values.token !== expectedToken) {
    fail('PHOTOSHOP_MARKER_INVALID', 'The completion marker token did not match this invocation.');
  }
  if (values.status !== 'OK' && values.status !== 'ERROR') {
    fail('PHOTOSHOP_MARKER_INVALID', 'The completion marker has no valid status.');
  }
  const documentsBefore = Number(values.documentsBefore);
  const documentsAfter = Number(values.documentsAfter);
  return {
    status: values.status,
    error: values.error || '',
    documentsBefore: Number.isSafeInteger(documentsBefore) ? documentsBefore : null,
    documentsAfter: Number.isSafeInteger(documentsAfter) ? documentsAfter : null
  };
}

function buildWrapper({ stagedScriptPath, markerPath, token, quitWhenBlank }) {
  return `#target photoshop\n`
    + `app.displayDialogs = DialogModes.NO;\n`
    + `var __runnerToken = ${safeJsxString(token)};\n`
    + `var __runnerScript = new File(${safeJsxString(stagedScriptPath)});\n`
    + `var __runnerMarker = new File(${safeJsxString(markerPath)});\n`
    + `var __runnerQuitWhenBlank = ${quitWhenBlank ? 'true' : 'false'};\n`
    + `var __runnerBefore = app.documents.length;\n`
    + `var __runnerAfter = __runnerBefore;\n`
    + `var __runnerStatus = 'OK';\n`
    + `var __runnerError = '';\n`
    + `try {\n`
    + `  if (!__runnerScript.exists) throw new Error('Staged JSX is missing.');\n`
    + `  $.evalFile(__runnerScript);\n`
    + `} catch (__runnerCaught) {\n`
    + `  __runnerStatus = 'ERROR';\n`
    + `  __runnerError = String(__runnerCaught && __runnerCaught.message ? __runnerCaught.message : __runnerCaught).replace(/[\\r\\n=]/g, ' ');\n`
    + `}\n`
    + `__runnerAfter = app.documents.length;\n`
    + `if (__runnerMarker.open('w')) {\n`
    + `  __runnerMarker.encoding = 'UTF8';\n`
    + `  __runnerMarker.write('token=' + __runnerToken + '\\nstatus=' + __runnerStatus + '\\ndocumentsBefore=' + __runnerBefore + '\\ndocumentsAfter=' + __runnerAfter + '\\nerror=' + __runnerError);\n`
    + `  __runnerMarker.close();\n`
    + `}\n`
    + `if (__runnerQuitWhenBlank && __runnerBefore === 0 && __runnerAfter === 0) { app.quit(); }\n`;
}

function createPhotoshopRunner(options = {}) {
  const fsImpl = options.fsImpl || fs;
  const pathImpl = options.pathImpl || path;
  const cryptoImpl = options.cryptoImpl || crypto;
  const now = options.now || (() => Date.now());
  const sleep = options.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const logger = options.logger || logEvent;
  const platform = options.platform || process.platform;
  const scriptsRoot = pathImpl.resolve(options.scriptsRoot || DEFAULT_SCRIPTS_ROOT);
  const stagingRoot = pathImpl.resolve(options.stagingRoot || DEFAULT_STAGING_ROOT);
  const outputRoot = pathImpl.resolve(options.outputRoot || DEFAULT_OUTPUT_ROOT);
  const photoshopExecutable = pathImpl.resolve(options.photoshopExecutable || DEFAULT_PHOTOSHOP_EXECUTABLE);
  const processController = options.processController || createWindowsPhotoshopProcessController(options.processDependencies);
  const jobs = normalizeJobs(options.jobs || DEFAULT_PHOTOSHOP_JOBS, outputRoot, pathImpl);

  function validateStaticRoots() {
    if (!pathImpl.isAbsolute(scriptsRoot) || !pathImpl.isAbsolute(stagingRoot) || !pathImpl.isAbsolute(outputRoot)) {
      fail('PHOTOSHOP_ROOT_INVALID', 'Scripts, staging and output roots must be absolute.');
    }
    if (!isAscii(stagingRoot)) {
      fail('PHOTOSHOP_STAGING_PATH_NOT_ASCII', 'The Photoshop staging path must contain ASCII characters only.', {
        path: stagingRoot
      });
    }
    if (pathImpl.basename(photoshopExecutable).toLowerCase() !== 'photoshop.exe') {
      fail('PHOTOSHOP_EXECUTABLE_INVALID', 'Only Photoshop.exe may be launched.', {
        path: photoshopExecutable
      });
    }
    assertRegularFile(fsImpl, photoshopExecutable, 'PHOTOSHOP_EXECUTABLE_INVALID', 'Photoshop executable');
  }

  function inspectJob(jobId) {
    validateStaticRoots();
    if (typeof jobId !== 'string' || !Object.prototype.hasOwnProperty.call(jobs, jobId)) {
      fail('PHOTOSHOP_JOB_NOT_ALLOWLISTED', 'The requested Photoshop job is not in the built-in allowlist.', {
        jobId
      });
    }
    const job = jobs[jobId];
    const sourcePath = pathImpl.resolve(scriptsRoot, job.scriptFile);
    if (!isWithinRoot(sourcePath, scriptsRoot, pathImpl)) {
      fail('PHOTOSHOP_SCRIPT_OUTSIDE_PROJECT', 'The JSX must stay inside the project scripts directory.');
    }
    const sourceStat = assertRegularFile(fsImpl, sourcePath, 'PHOTOSHOP_SCRIPT_INVALID', 'Allowlisted JSX');
    if (sourceStat.size <= 0 || sourceStat.size > MAX_JSX_BYTES) {
      fail('PHOTOSHOP_SCRIPT_INVALID', 'Allowlisted JSX must be non-empty and no larger than 1MB.', {
        path: sourcePath,
        size: sourceStat.size
      });
    }
    const scriptsRealRoot = fsImpl.realpathSync(scriptsRoot);
    const sourceRealPath = fsImpl.realpathSync(sourcePath);
    if (!isWithinRoot(sourceRealPath, scriptsRealRoot, pathImpl)) {
      fail('PHOTOSHOP_SCRIPT_OUTSIDE_PROJECT', 'The JSX resolved outside the project scripts directory.');
    }
    for (const outputPath of job.expectedOutputs) {
      if (!isWithinRoot(outputPath, outputRoot, pathImpl)) {
        fail('PHOTOSHOP_OUTPUT_OUTSIDE_ROOT', 'Expected outputs must stay in the Photoshop asset directory.');
      }
      if (fsImpl.existsSync(outputPath) && fsImpl.lstatSync(outputPath).isSymbolicLink()) {
        fail('PHOTOSHOP_OUTPUT_INVALID', 'Symbolic-link output targets are rejected.', { path: outputPath });
      }
    }
    return { job, sourcePath: sourceRealPath };
  }

  async function waitFor(predicate, { timeoutMs, pollIntervalMs }) {
    const deadline = now() + timeoutMs;
    while (now() <= deadline) {
      const value = await predicate();
      if (value) return value;
      await sleep(pollIntervalMs);
    }
    return null;
  }

  function outputSnapshot(outputPaths) {
    return Object.fromEntries(outputPaths.map((outputPath) => {
      if (!fsImpl.existsSync(outputPath)) return [outputPath, { exists: false, mtimeMs: null }];
      const stat = fsImpl.lstatSync(outputPath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        fail('PHOTOSHOP_OUTPUT_INVALID', 'Expected output is not a regular file.', { path: outputPath });
      }
      return [outputPath, { exists: true, mtimeMs: stat.mtimeMs }];
    }));
  }

  function validateOutputs(outputPaths, before, startedAt) {
    return outputPaths.map((outputPath) => {
      const stat = assertRegularFile(fsImpl, outputPath, 'PHOTOSHOP_OUTPUT_MISSING', 'Expected Photoshop output');
      if (stat.isSymbolicLink() || stat.size <= 0) {
        fail('PHOTOSHOP_OUTPUT_INVALID', 'Expected Photoshop output is empty or a symbolic link.', {
          path: outputPath
        });
      }
      const previous = before[outputPath];
      const updated = previous?.exists
        ? stat.mtimeMs > previous.mtimeMs
        : stat.mtimeMs >= startedAt - 2_000;
      if (!updated) {
        fail('PHOTOSHOP_OUTPUT_NOT_UPDATED', 'Photoshop did not update an expected output during this run.', {
          path: outputPath,
          previousMtimeMs: previous?.mtimeMs,
          currentMtimeMs: stat.mtimeMs
        });
      }
      return { path: fsImpl.realpathSync(outputPath), size: stat.size, mtimeMs: stat.mtimeMs };
    });
  }

  async function run({
    jobId,
    dryRun = false,
    timeoutMs = 180_000,
    startupTimeoutMs = 30_000,
    pollIntervalMs = 500,
    closeAfterRun = true
  } = {}) {
    const inspected = inspectJob(jobId);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 15 * 60_000) {
      fail('PHOTOSHOP_TIMEOUT_INVALID', 'Timeout must be between 1 second and 15 minutes.');
    }
    if (!Number.isFinite(startupTimeoutMs) || startupTimeoutMs < 1_000 || startupTimeoutMs > 2 * 60_000) {
      fail('PHOTOSHOP_TIMEOUT_INVALID', 'Startup timeout must be between 1 second and 2 minutes.');
    }
    if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 10 || pollIntervalMs > 5_000) {
      fail('PHOTOSHOP_POLL_INTERVAL_INVALID', 'Poll interval must be between 10ms and 5 seconds.');
    }

    const token = cryptoImpl.randomBytes(16).toString('hex');
    const stagedScriptPath = pathImpl.join(stagingRoot, `${jobId}-${token}.jsx`);
    const wrapperPath = pathImpl.join(stagingRoot, `${jobId}-${token}-runner.jsx`);
    const markerPath = pathImpl.join(stagingRoot, `${jobId}-${token}.done.txt`);
    for (const stagedPath of [stagedScriptPath, wrapperPath, markerPath]) {
      if (!isAscii(stagedPath) || !isWithinRoot(stagedPath, stagingRoot, pathImpl)) {
        fail('PHOTOSHOP_STAGING_PATH_INVALID', 'All generated control files must stay in the ASCII staging directory.');
      }
    }

    const plan = {
      jobId,
      sourcePath: inspected.sourcePath,
      stagedScriptPath,
      wrapperPath,
      markerPath,
      expectedOutputs: [...inspected.job.expectedOutputs],
      photoshopExecutable,
      closePolicy: 'owned_launch_wrapper_quits_only_when_documents_before_and_after_are_zero'
    };
    if (dryRun) return { dryRun: true, plan };
    if (platform !== 'win32') {
      fail('PHOTOSHOP_PLATFORM_UNSUPPORTED', 'Photoshop automation is enabled on Windows only.');
    }

    fsImpl.mkdirSync(stagingRoot, { recursive: true });
    fsImpl.mkdirSync(outputRoot, { recursive: true });
    for (const stagedPath of [stagedScriptPath, wrapperPath, markerPath]) {
      if (fsImpl.existsSync(stagedPath)) {
        fail('PHOTOSHOP_STAGING_COLLISION', 'Refusing to overwrite an existing staging file.', {
          path: stagedPath
        });
      }
    }
    const sourceBytes = fsImpl.readFileSync(inspected.sourcePath);
    const sourceHash = cryptoImpl.createHash('sha256').update(sourceBytes).digest('hex');
    const before = outputSnapshot(inspected.job.expectedOutputs);
    const startedAt = now();
    let initialProcessIds = [];
    let launchedPid = null;
    let marker = null;
    let closeAttempted = false;
    let closeConfirmed = false;
    let runError = null;
    let successfulResult = null;
    const ownedFiles = new Set();

    try {
      fsImpl.writeFileSync(stagedScriptPath, sourceBytes, { flag: 'wx', mode: 0o600 });
      ownedFiles.add(stagedScriptPath);
      const stagedBytes = fsImpl.readFileSync(stagedScriptPath);
      const stagedHash = cryptoImpl.createHash('sha256').update(stagedBytes).digest('hex');
      if (stagedHash !== sourceHash) {
        fail('PHOTOSHOP_STAGING_COPY_INVALID', 'The staged JSX hash differs from its allowlisted source.');
      }
      fsImpl.writeFileSync(wrapperPath, buildWrapper({
        stagedScriptPath, markerPath, token, quitWhenBlank: closeAfterRun
      }), {
        encoding: 'utf8', flag: 'wx', mode: 0o600
      });
      ownedFiles.add(wrapperPath);

      initialProcessIds = await processController.listPhotoshopProcessIds();
      if (!Array.isArray(initialProcessIds) || initialProcessIds.some((id) => !Number.isSafeInteger(id))) {
        fail('PHOTOSHOP_PROCESS_STATE_INVALID', 'Could not establish a trustworthy Photoshop process state.');
      }
      if (initialProcessIds.length > 0) {
        fail(
          'PHOTOSHOP_ALREADY_RUNNING_MANUAL_REQUIRED',
          'Photoshop is already running. Close it manually, then retry so the allowlisted JSX can be launched safely.',
          { reason: 'ALREADY_RUNNING', action: 'MANUAL_REQUIRED', processIds: initialProcessIds }
        );
      }

      const launched = await processController.launchPhotoshopWithJsx({
        executablePath: photoshopExecutable,
        jsxPath: wrapperPath,
        markerPath,
        token,
        expectedOutputs: [...inspected.job.expectedOutputs]
      });
      launchedPid = Number(launched?.pid);
      if (!Number.isSafeInteger(launchedPid) || launchedPid <= 0) {
        fail('PHOTOSHOP_START_FAILED', 'Photoshop did not return a valid process id.');
      }
      logger('photoshop_runner_started', {
        jobId, sourceHash, initialProcessIds, launchedPid, expectedOutputs: inspected.job.expectedOutputs
      });
      marker = await waitFor(() => {
        if (!fsImpl.existsSync(markerPath)) return null;
        const stat = fsImpl.lstatSync(markerPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 64 * 1024) {
          fail('PHOTOSHOP_MARKER_INVALID', 'Completion marker must be a small regular file.');
        }
        const parsed = parseMarker(fsImpl.readFileSync(markerPath, 'utf8'), token);
        ownedFiles.add(markerPath);
        return parsed;
      }, { timeoutMs, pollIntervalMs });
      if (!marker) fail('PHOTOSHOP_RUN_TIMEOUT', 'Photoshop did not produce a completion marker before timeout.');
      if (marker.status === 'ERROR') {
        fail('PHOTOSHOP_JSX_FAILED', marker.error || 'The allowlisted JSX reported an error.');
      }
      const outputs = validateOutputs(inspected.job.expectedOutputs, before, startedAt);
      successfulResult = {
        ok: true,
        jobId,
        sourceHash,
        reusedExistingPhotoshop: false,
        startedPhotoshop: true,
        launchedPid,
        marker,
        outputs,
        closeAttempted: false,
        closeConfirmed: false
      };
      return successfulResult;
    } catch (error) {
      runError = error;
      logger('photoshop_runner_failed', {
        jobId,
        code: error.code || 'PHOTOSHOP_RUNNER_FAILED',
        message: error.message,
        initialProcessIds,
        launchedPid
      }, 'error');
      throw error;
    } finally {
      if (closeAfterRun && initialProcessIds.length === 0 && Number.isSafeInteger(launchedPid)) {
        try {
          const documentStateIsBlank = marker?.documentsBefore === 0 && marker?.documentsAfter === 0;
          if (documentStateIsBlank) {
            closeAttempted = true;
            closeConfirmed = Boolean(await waitFor(async () => {
              const ids = await processController.listPhotoshopProcessIds();
              return ids.includes(launchedPid) ? null : true;
            }, { timeoutMs: 10_000, pollIntervalMs }));
          } else if (runError) {
            logger('photoshop_runner_manual_cleanup_required', {
              jobId,
              launchedPid,
              reason: marker ? 'documents_not_blank' : 'no_trusted_completion_marker'
            }, 'warn');
          }
        } catch (closeError) {
          logger('photoshop_runner_close_skipped', {
            jobId, launchedPid, message: closeError.message
          }, 'warn');
        }
      }
      if (successfulResult) {
        successfulResult.closeAttempted = closeAttempted;
        successfulResult.closeConfirmed = closeConfirmed;
        logger('photoshop_runner_completed', successfulResult);
      }
      logger('photoshop_runner_cleanup', { jobId, launchedPid, closeAttempted, closeConfirmed });
      for (const ownedPath of ownedFiles) {
        try {
          if (fsImpl.existsSync(ownedPath)
            && isWithinRoot(ownedPath, stagingRoot, pathImpl)
            && !fsImpl.lstatSync(ownedPath).isSymbolicLink()) {
            fsImpl.unlinkSync(ownedPath);
          }
        } catch (cleanupError) {
          logger('photoshop_runner_cleanup_failed', {
            jobId, path: ownedPath, message: cleanupError.message
          }, 'warn');
        }
      }
    }
  }

  return {
    inspectJob,
    listJobs() {
      return Object.entries(jobs).map(([jobId, job]) => ({
        jobId,
        scriptFile: job.scriptFile,
        expectedOutputs: [...job.expectedOutputs]
      }));
    },
    run
  };
}

async function runCharacterPhotoshopJob(jobId, options = {}) {
  const { runnerOptions = {}, ...runOptions } = options;
  return createPhotoshopRunner(runnerOptions).run({ jobId, ...runOptions });
}

module.exports = {
  ALLOWLISTED_ELECTRON_HELPERS,
  DEFAULT_ELECTRON_EXECUTABLE,
  DEFAULT_PHOTOSHOP_EXECUTABLE,
  DEFAULT_PHOTOSHOP_JOBS,
  DEFAULT_STAGING_ROOT,
  PhotoshopRunnerError,
  createPhotoshopRunner,
  createWindowsPhotoshopProcessController,
  runAllowlistedElectronHelper,
  runCharacterPhotoshopJob
};

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const REVIEW_TIMEOUT_MS = 90_000;

class CriticReviewTimeoutError extends Error {
  constructor(timeoutMs) {
    super(`Critic review exceeded the ${Math.round(timeoutMs / 1_000)} second limit.`);
    this.name = 'CriticReviewTimeoutError';
    this.code = 'CRITIC_REVIEW_TIMEOUT';
    this.timeoutMs = timeoutMs;
  }
}

function errorRecord(error) {
  return {
    code: error?.code || (error?.name === 'AbortError' ? 'CRITIC_REVIEW_ABORTED' : 'CRITIC_REVIEW_FAILED'),
    name: error?.name || 'Error',
    message: String(error?.message || error || 'Unknown critic review failure'),
    timeoutMs: Number.isFinite(error?.timeoutMs) ? error.timeoutMs : undefined
  };
}

async function replaceFile(tempFile, targetFile) {
  try {
    await fs.rename(tempFile, targetFile);
    return;
  } catch (error) {
    if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
  }

  const backupFile = `${targetFile}.previous-${process.pid}-${Date.now()}`;
  let backedUp = false;
  try {
    await fs.rename(targetFile, backupFile);
    backedUp = true;
    await fs.rename(tempFile, targetFile);
    await fs.rm(backupFile, { force: true });
  } catch (error) {
    if (backedUp) {
      try {
        await fs.rename(backupFile, targetFile);
      } catch {
        // Preserve the original error; the backup remains recoverable beside the report.
      }
    }
    throw error;
  }
}

async function atomicWriteJson(targetFile, value) {
  const resolved = path.resolve(targetFile);
  const directory = path.dirname(resolved);
  await fs.mkdir(directory, { recursive: true });
  const json = `${JSON.stringify(value, null, 2)}\n`;
  JSON.parse(json);
  const tempFile = path.join(
    directory,
    `.${path.basename(resolved)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  let handle;
  try {
    handle = await fs.open(tempFile, 'wx');
    await handle.writeFile(json, { encoding: 'utf8' });
    await handle.sync();
    await handle.close();
    handle = undefined;
    await replaceFile(tempFile, resolved);
  } finally {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(tempFile, { force: true }).catch(() => {});
  }
}

async function runCriticReview(execute, { signal, timeoutMs = REVIEW_TIMEOUT_MS } = {}) {
  if (typeof execute !== 'function') throw new TypeError('execute must be a function.');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new TypeError('timeoutMs must be positive.');
  const controller = new AbortController();
  let settled = false;
  let timer;
  let abortParent;

  const operation = Promise.resolve().then(() => execute(controller.signal));
  // Keep a handler attached even if an implementation ignores AbortSignal and settles later.
  operation.catch(() => {});

  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) return;
      const error = new CriticReviewTimeoutError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
    abortParent = () => {
      if (settled) return;
      const error = Object.assign(new Error('Critic review was cancelled.'), {
        name: 'AbortError',
        code: 'CRITIC_REVIEW_ABORTED'
      });
      controller.abort(error);
      reject(error);
    };
    signal?.addEventListener('abort', abortParent, { once: true });
    if (signal?.aborted) abortParent();
  });

  try {
    return await Promise.race([operation, deadline]);
  } finally {
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortParent);
  }
}

async function sha256IfPresent(filePath) {
  try {
    return crypto.createHash('sha256').update(await fs.readFile(filePath)).digest('hex');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeReviewFailure(failureFile, { stage, reportFile, candidates, error, timeoutMs = REVIEW_TIMEOUT_MS }) {
  const resolvedReport = path.resolve(reportFile);
  const failure = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    status: 'failed',
    stage,
    candidates,
    failure: errorRecord(error),
    reportPreservation: {
      path: resolvedReport,
      previousReportSha256: await sha256IfPresent(resolvedReport),
      overwritten: false
    },
    configuredTimeoutMs: timeoutMs
  };
  await atomicWriteJson(failureFile, failure);
  return failure;
}

module.exports = {
  REVIEW_TIMEOUT_MS,
  CriticReviewTimeoutError,
  atomicWriteJson,
  errorRecord,
  runCriticReview,
  writeReviewFailure
};

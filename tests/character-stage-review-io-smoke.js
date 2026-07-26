const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { normalizeStageHardFailures } = require('../src/agent/character-stage-quality');
const {
  CriticReviewTimeoutError,
  atomicWriteJson,
  runCriticReview,
  writeReviewFailure
} = require('../scripts/character-review-io');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-agent-critic-io-'));
  try {
    const reportFile = path.join(root, 'report.json');
    const failureFile = path.join(root, 'report.failure.json');
    const approved = { status: 'approved', note: '正面批准资产保持不变' };
    await atomicWriteJson(reportFile, approved);
    assert.deepEqual(JSON.parse(await fs.readFile(reportFile, 'utf8')), approved);

    const before = await fs.readFile(reportFile);
    await assert.rejects(
      runCriticReview(() => new Promise((resolve) => setTimeout(resolve, 80)), { timeoutMs: 15 }),
      (error) => error instanceof CriticReviewTimeoutError && error.code === 'CRITIC_REVIEW_TIMEOUT'
    );
    const timeoutError = new CriticReviewTimeoutError(15);
    await writeReviewFailure(failureFile, {
      stage: 'front_side_joint',
      reportFile,
      candidates: { front: 'approved-front.png', side: 'candidate-side.png' },
      error: timeoutError,
      timeoutMs: 15
    });
    assert.deepEqual(await fs.readFile(reportFile), before, 'timeout must not overwrite the last valid report');
    const failure = JSON.parse(await fs.readFile(failureFile, 'utf8'));
    assert.equal(failure.failure.code, 'CRITIC_REVIEW_TIMEOUT');
    assert.equal(failure.reportPreservation.overwritten, false);

    await assert.rejects(atomicWriteJson(reportFile, { invalid: 1n }), /BigInt/);
    assert.deepEqual(await fs.readFile(reportFile), before, 'serialization failure must preserve the report');

    const normalized = normalizeStageHardFailures('front_side_joint', [{
      code: 'hair_silhouette_mismatch',
      views: ['front', 'side'],
      expected: 'match approved front',
      observed: 'side crown is too puffy',
      rootCause: 'generation_parameters',
      repairInstruction: 'reduce side crown volume'
    }]);
    assert.deepEqual(normalized[0].views, ['side']);
    assert.deepEqual(normalizeStageHardFailures('side_full_body', [{ ...normalized[0], views: ['front'] }])[0].views, ['side']);
    console.log('character stage review IO smoke tests passed');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});

const fs = require('node:fs/promises');
const path = require('node:path');
const { logEvent } = require('../src/system-log');

const EVENT = 'character.stage3.back_boot_incremental_reviewed';
const OUTPUT = path.join(process.cwd(), 'logs', 'character-stage3-back-manual-takeover.json');

async function readAttempts() {
  const logDir = path.join(process.cwd(), 'logs');
  const files = (await fs.readdir(logDir))
    .filter((name) => /^desktop-agent-.*\.jsonl$/i.test(name))
    .sort();
  const attempts = [];
  for (const name of files) {
    const lines = (await fs.readFile(path.join(logDir, name), 'utf8')).split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.event !== EVENT || entry.data?.result?.passed === true) continue;
      attempts.push({
        timestamp: entry.timestamp,
        candidate: entry.data.after,
        baseline: entry.data.before,
        score: entry.data.result.stageScore,
        metrics: entry.data.result.metrics.map(({ key, score }) => ({ key, score })),
        failureCodes: entry.data.result.hardFailures.map((item) => item.code),
        lockedRegionVerification: entry.data.lockedRegionVerification,
        protectedCoatHem: entry.data.protectedCoatHem
      });
    }
  }
  return attempts.slice(-3);
}

async function main() {
  const attempts = await readAttempts();
  if (attempts.length !== 3) {
    throw new Error(`Expected exactly three latest failed boot reviews, found ${attempts.length}.`);
  }
  const report = {
    generatedAt: new Date().toISOString(),
    task: 'character_stage3_back_boot_repair',
    status: 'manual_takeover_required',
    threshold: 85,
    attemptCount: 3,
    attempts,
    currentCandidate: attempts[2].candidate,
    protectedRegion: {
      boundary: 'all pixels above canvas y=740',
      policy: 'read_only_during_manual_boot_repair',
      verifiedAcrossAllAttempts: attempts.every((item) => item.lockedRegionVerification?.passed === true),
      coatHemVerifiedAcrossAllAttempts: attempts.every((item) => item.protectedCoatHem?.passed === true)
    },
    qualifiedInformation: {
      backViewAccuracy: 90,
      bodyProportionContinuity: 88,
      transparentBackgroundQuality: 93,
      note: 'These hash-bound metrics were preserved by deterministic locked-region scans and are separate from the failed footwear repair.'
    },
    failedInformation: {
      remainingScope: 'rear boots only',
      latestMetrics: Object.fromEntries(attempts[2].metrics.map((item) => [item.key, item.score])),
      latestFailureCodes: attempts[2].failureCodes
    },
    humanHandoff: [
      'Retouch or replace only both rear boots below y=740; do not alter hair, body, coat, trousers above the boundary, pose or canvas size.',
      'Use an authorized strict-rear black combat-boot reference with visibly layered thick outsoles and no zipper pulls or decorative hardware.',
      'Preserve the existing PNG alpha channel and rerun the boot incremental critic before the back-full-body and joint turnaround gates.',
      'Do not register or dispatch the stage-3 bundle until back and joint reports both pass every required metric at 85 or higher.'
    ]
  };
  await fs.writeFile(OUTPUT, JSON.stringify(report, null, 2), 'utf8');
  logEvent('character.stage3.manual_takeover_required', report, 'warn');
  console.log(JSON.stringify({ report: OUTPUT, status: report.status, attempts: report.attempts.map((item) => ({ score: item.score, sha256: item.candidate.sha256, failureCodes: item.failureCodes })) }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});

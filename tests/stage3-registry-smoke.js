const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  APPROVED_FRONT_FULL_BODY_IMAGE,
  APPROVED_IDENTITY_IMAGE,
  CHARACTER_TOOL_IDS,
  STAGE3_REQUIRED_METRICS,
  characterToolManifest,
  readApprovedFrontSideAssets,
  readApprovedStage3Assets
} = require('../src/comfy/character-tools');
const {
  FRONT_SIDE_REGISTRY_KIND,
  buildApprovedFrontSideRegistry,
  buildApprovedStage3Registry,
  installApprovedFrontSideTool,
  installApprovedStage3Tool,
  loadApprovedFrontSideRegistry,
  loadApprovedStage3Registry,
  persistApprovedFrontSideRegistry,
  persistApprovedStage3Registry
} = require('../src/comfy/stage3-registry');

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function hash(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function passedResult(stage, score = 90) {
  const requiredMetrics = STAGE3_REQUIRED_METRICS[stage];
  return {
    stage,
    threshold: 85,
    requiredMetrics,
    stageScore: score,
    passed: true,
    missingMetrics: [],
    metrics: requiredMetrics.map((key) => ({ key, score, evidence: ['smoke fixture'] })),
    hardFailures: []
  };
}

function stage3Tool() {
  const inventory = {
    capabilities: {
      ipAdapter: { inputImages: [APPROVED_IDENTITY_IMAGE, APPROVED_FRONT_FULL_BODY_IMAGE] },
      controlNet: { models: [], preprocessors: [] },
      reactor: {}
    }
  };
  return characterToolManifest(inventory)
    .find((tool) => tool.id === CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND);
}

function frontSideTool() {
  const inventory = {
    capabilities: {
      ipAdapter: { inputImages: [APPROVED_IDENTITY_IMAGE, APPROVED_FRONT_FULL_BODY_IMAGE] },
      controlNet: { models: [], preprocessors: [] },
      reactor: {}
    }
  };
  return characterToolManifest(inventory)
    .find((tool) => tool.id === CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-agent-stage3-registry-'));
const assetRoot = path.join(tempRoot, 'assets');
const reportRoot = path.join(tempRoot, 'reports');
fs.mkdirSync(assetRoot);
fs.mkdirSync(reportRoot);

try {
  const assetPaths = {};
  const candidates = {};
  for (const [index, view] of ['front', 'side', 'back'].entries()) {
    const bytes = Buffer.concat([tinyPng, Buffer.from([index])]);
    candidates[view] = path.join(assetRoot, `${view}-reviewed.png`);
    assetPaths[view] = path.join(assetRoot, `${view}-approved.png`);
    fs.writeFileSync(candidates[view], bytes);
    fs.writeFileSync(assetPaths[view], bytes);
  }
  const hashes = Object.fromEntries(Object.entries(assetPaths).map(([view, filePath]) => [view, hash(filePath)]));
  const reportPaths = {
    front: path.join(reportRoot, 'front.json'),
    side: path.join(reportRoot, 'side.json'),
    back: path.join(reportRoot, 'back.json'),
    joint: path.join(reportRoot, 'joint.json')
  };
  fs.writeFileSync(reportPaths.front, JSON.stringify({ candidate: candidates.front, result: passedResult('front_full_body', 85) }));
  fs.writeFileSync(reportPaths.side, JSON.stringify({ candidate: candidates.side, assetSha256: hashes.side, result: passedResult('side_full_body', 87) }));
  fs.writeFileSync(reportPaths.back, JSON.stringify({ candidate: candidates.back, assetSha256: hashes.back, result: passedResult('back_full_body', 88) }));
  fs.writeFileSync(reportPaths.joint, JSON.stringify({ candidates, assetHashes: hashes, result: passedResult('turnaround_joint', 86) }));

  const common = {
    tool: stage3Tool(), assetPaths, reportPaths,
    assetRoots: [assetRoot], reportRoots: [reportRoot], threshold: 85,
    now: new Date('2026-07-13T00:00:00.000Z')
  };
  const record = buildApprovedStage3Registry(common);
  assert.equal(record.dispatchable, false);
  assert.equal(record.tool.dispatchable, false);
  assert.equal(record.tool.approval.reports.front.result.stageScore, 85);
  assert.equal(record.tool.approval.reports.front.assetSha256, hashes.front);
  assert.equal(record.tool.approval.reports.front.localFileBinding.sourceReportPath, reportPaths.front);

  const registryPath = path.join(reportRoot, 'approved-registry.json');
  const persisted = persistApprovedStage3Registry(record, { outputPath: registryPath, outputRoots: [reportRoot] });
  assert.equal(persisted.written, true);
  const secondPersist = persistApprovedStage3Registry(record, { outputPath: registryPath, outputRoots: [reportRoot] });
  assert.equal(secondPersist.written, false);

  const loaded = loadApprovedStage3Registry({
    registryPath,
    registryRoots: [reportRoot],
    assetRoots: [assetRoot],
    reportRoots: [reportRoot]
  });
  assert.deepEqual(readApprovedStage3Assets(loaded.tool), loaded.tool.approvedAssets);
  const installed = installApprovedStage3Tool([stage3Tool()], loaded);
  assert.equal(installed[0].status, 'approved');
  assert.equal(installed[0].dispatchable, false);

  const frontSideAssetPaths = { front: assetPaths.front, side: assetPaths.side };
  const frontSideCandidates = { front: candidates.front, side: candidates.side };
  const frontSideHashes = { front: hashes.front, side: hashes.side };
  const frontSideReportPaths = {
    front: path.join(reportRoot, 'front-side-front.json'),
    side: path.join(reportRoot, 'front-side-side.json'),
    joint: path.join(reportRoot, 'front-side-joint.json')
  };
  fs.writeFileSync(frontSideReportPaths.front, JSON.stringify({
    candidate: frontSideCandidates.front,
    assetSha256: frontSideHashes.front,
    result: passedResult('front_full_body', 87)
  }));
  fs.writeFileSync(frontSideReportPaths.side, JSON.stringify({
    candidate: frontSideCandidates.side,
    assetSha256: frontSideHashes.side,
    result: passedResult('side_full_body', 88)
  }));
  fs.writeFileSync(frontSideReportPaths.joint, JSON.stringify({
    candidates: frontSideCandidates,
    assetHashes: frontSideHashes,
    result: passedResult('front_side_joint', 86)
  }));
  const frontSideCommon = {
    tool: frontSideTool(),
    assetPaths: frontSideAssetPaths,
    reportPaths: frontSideReportPaths,
    assetRoots: [assetRoot],
    reportRoots: [reportRoot],
    threshold: 85,
    now: new Date('2026-07-14T00:00:00.000Z')
  };
  const frontSideRecord = buildApprovedFrontSideRegistry(frontSideCommon);
  assert.equal(frontSideRecord.kind, FRONT_SIDE_REGISTRY_KIND);
  assert.equal(frontSideRecord.bundleProfile, 'front_side_v1');
  assert.deepEqual(frontSideRecord.coverage.approvedViews, ['front', 'side']);
  assert.deepEqual(frontSideRecord.coverage.pendingViews, ['back']);
  assert.deepEqual(Object.keys(frontSideRecord.tool.approvedAssets).sort(), ['front', 'side']);

  const frontSideRegistryPath = path.join(reportRoot, 'approved-front-side-registry.json');
  const persistedFrontSide = persistApprovedFrontSideRegistry(frontSideRecord, {
    outputPath: frontSideRegistryPath,
    outputRoots: [reportRoot]
  });
  assert.equal(persistedFrontSide.written, true);
  assert.equal(persistApprovedFrontSideRegistry(frontSideRecord, {
    outputPath: frontSideRegistryPath,
    outputRoots: [reportRoot]
  }).written, false);
  const loadedFrontSide = loadApprovedFrontSideRegistry({
    registryPath: frontSideRegistryPath,
    registryRoots: [reportRoot],
    assetRoots: [assetRoot],
    reportRoots: [reportRoot]
  });
  assert.deepEqual(readApprovedFrontSideAssets(loadedFrontSide.tool), loadedFrontSide.tool.approvedAssets);
  const dualManifest = installApprovedFrontSideTool([frontSideTool(), stage3Tool()], loadedFrontSide);
  assert.equal(dualManifest[0].status, 'approved');
  assert.equal(dualManifest[1].status, 'pending', 'front-side install must not approve the legacy three-view tool');
  assert.throws(() => loadApprovedStage3Registry({
    registryPath: frontSideRegistryPath,
    registryRoots: [reportRoot], assetRoots: [assetRoot], reportRoots: [reportRoot]
  }), /REGISTRY_SCHEMA_INVALID/);
  assert.throws(() => loadApprovedFrontSideRegistry({
    registryPath,
    registryRoots: [reportRoot], assetRoots: [assetRoot], reportRoots: [reportRoot]
  }), /REGISTRY_SCHEMA_INVALID/);
  assert.throws(() => persistApprovedStage3Registry(frontSideRecord, {
    outputPath: path.join(reportRoot, 'wrong-kind-registry.json'), outputRoots: [reportRoot]
  }), /REGISTRY_SCHEMA_INVALID/);

  const oldJointStagePath = path.join(reportRoot, 'front-side-old-joint-stage.json');
  fs.writeFileSync(oldJointStagePath, JSON.stringify({
    candidates: frontSideCandidates,
    assetHashes: frontSideHashes,
    result: passedResult('turnaround_joint', 90)
  }));
  assert.throws(() => buildApprovedFrontSideRegistry({
    ...frontSideCommon,
    reportPaths: { ...frontSideReportPaths, joint: oldJointStagePath }
  }), /REPORT_STAGE_MISMATCH/);

  const extraBackJointPath = path.join(reportRoot, 'front-side-extra-back-joint.json');
  fs.writeFileSync(extraBackJointPath, JSON.stringify({
    candidates,
    assetHashes: hashes,
    result: passedResult('front_side_joint', 90)
  }));
  assert.throws(() => buildApprovedFrontSideRegistry({
    ...frontSideCommon,
    reportPaths: { ...frontSideReportPaths, joint: extraBackJointPath }
  }), /JOINT_VIEW_SET_MISMATCH/);
  const lowFrontSideJointPath = path.join(reportRoot, 'front-side-low-joint.json');
  fs.writeFileSync(lowFrontSideJointPath, JSON.stringify({
    candidates: frontSideCandidates,
    assetHashes: frontSideHashes,
    result: passedResult('front_side_joint', 84)
  }));
  assert.throws(() => buildApprovedFrontSideRegistry({
    ...frontSideCommon,
    reportPaths: { ...frontSideReportPaths, joint: lowFrontSideJointPath }
  }), /FRONT_SIDE_APPROVAL_INCOMPLETE/);
  assert.throws(() => buildApprovedFrontSideRegistry({
    ...frontSideCommon,
    tool: stage3Tool()
  }), /FRONT_SIDE_TOOL_REQUIRED/);
  assert.throws(() => buildApprovedFrontSideRegistry({
    ...frontSideCommon,
    assetPaths: assetPaths
  }), /FRONT_SIDE_VIEW_SET_MISMATCH/);

  const frontSideJointBytes = fs.readFileSync(frontSideReportPaths.joint);
  fs.appendFileSync(frontSideReportPaths.joint, Buffer.from('\n'));
  assert.throws(() => loadApprovedFrontSideRegistry({
    registryPath: frontSideRegistryPath,
    registryRoots: [reportRoot], assetRoots: [assetRoot], reportRoots: [reportRoot]
  }), /REGISTRY_REPORT_CHANGED/);
  fs.writeFileSync(frontSideReportPaths.joint, frontSideJointBytes);

  const missingFront = { ...common, reportPaths: { ...reportPaths, front: path.join(reportRoot, 'missing.json') } };
  assert.throws(() => buildApprovedStage3Registry(missingFront));

  const wrongCandidate = path.join(assetRoot, 'wrong-front.png');
  fs.writeFileSync(wrongCandidate, Buffer.concat([tinyPng, Buffer.from([99])]));
  const wrongFrontReport = path.join(reportRoot, 'wrong-front.json');
  fs.writeFileSync(wrongFrontReport, JSON.stringify({ candidate: wrongCandidate, result: passedResult('front_full_body') }));
  assert.throws(() => buildApprovedStage3Registry({
    ...common, reportPaths: { ...reportPaths, front: wrongFrontReport }
  }), /REPORT_ASSET_MISMATCH/);

  const lowSideReport = path.join(reportRoot, 'low-side.json');
  fs.writeFileSync(lowSideReport, JSON.stringify({ candidate: candidates.side, assetSha256: hashes.side, result: passedResult('side_full_body', 84) }));
  assert.throws(() => buildApprovedStage3Registry({
    ...common, reportPaths: { ...reportPaths, side: lowSideReport }
  }), /APPROVAL_INCOMPLETE/);

  const wrongJointReport = path.join(reportRoot, 'wrong-joint.json');
  fs.writeFileSync(wrongJointReport, JSON.stringify({
    candidates, assetHashes: { ...hashes, back: '0'.repeat(64) }, result: passedResult('turnaround_joint')
  }));
  assert.throws(() => buildApprovedStage3Registry({
    ...common, reportPaths: { ...reportPaths, joint: wrongJointReport }
  }), /JOINT_HASH_MISMATCH/);

  const tamperedRegistryPath = path.join(reportRoot, 'tampered-registry.json');
  const tampered = structuredClone(record);
  tampered.tool.dispatchable = true;
  fs.writeFileSync(tamperedRegistryPath, JSON.stringify(tampered));
  assert.throws(() => loadApprovedStage3Registry({
    registryPath: tamperedRegistryPath,
    registryRoots: [reportRoot], assetRoots: [assetRoot], reportRoots: [reportRoot]
  }), /REGISTRY_INTEGRITY_FAILED/);

  fs.appendFileSync(assetPaths.back, Buffer.from([1]));
  assert.throws(() => loadApprovedStage3Registry({
    registryPath,
    registryRoots: [reportRoot], assetRoots: [assetRoot], reportRoots: [reportRoot]
  }), /REGISTRY_ASSET_CHANGED/);

  console.log('stage3 registry smoke: ok');
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

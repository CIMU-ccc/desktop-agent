const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  CHARACTER_TOOL_IDS,
  STAGE3_APPROVAL_PROFILES,
  frontSideApprovalComplete,
  inspectApprovedStage3Asset,
  readApprovedFrontSideAssets,
  readApprovedStage3Assets,
  registerApprovedFrontSideBundle,
  registerApprovedStage3Bundle,
  stage3ApprovalComplete
} = require('./character-tools');

const REGISTRY_SCHEMA_VERSION = 1;
const REGISTRY_KIND = 'character_stage3_readonly_asset_registry';
const FRONT_SIDE_REGISTRY_SCHEMA_VERSION = 1;
const FRONT_SIDE_REGISTRY_KIND = 'character_stage3_front_side_readonly_asset_registry';
const MAX_REPORT_BYTES = 10 * 1024 * 1024;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function pathIsWithinRoot(filePath, rootPath) {
  const relative = path.relative(rootPath, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function realAllowedRoots(allowedRoots, errorCode) {
  const roots = (Array.isArray(allowedRoots) ? allowedRoots : [])
    .filter((root) => typeof root === 'string' && path.isAbsolute(root))
    .map((root) => fs.realpathSync(path.resolve(root)));
  if (!roots.length) throw new Error(`${errorCode}: at least one existing absolute allowed root is required.`);
  return roots;
}

function inspectJsonFile(filePath, allowedRoots, label) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.json') {
    throw new Error(`CHARACTER_STAGE3_${label}_INVALID: an absolute JSON path is required.`);
  }
  const resolved = path.resolve(filePath);
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2 || stat.size > MAX_REPORT_BYTES) {
    throw new Error(`CHARACTER_STAGE3_${label}_INVALID: symbolic links, non-files, empty files and files over 10MB are rejected.`);
  }
  const realPath = fs.realpathSync(resolved);
  const roots = realAllowedRoots(allowedRoots, `CHARACTER_STAGE3_${label}_ROOT_REQUIRED`);
  if (!roots.some((root) => pathIsWithinRoot(realPath, root))) {
    throw new Error(`CHARACTER_STAGE3_${label}_OUTSIDE_ALLOWED_ROOT: ${realPath}`);
  }
  const bytes = fs.readFileSync(realPath);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error(`CHARACTER_STAGE3_${label}_INVALID_JSON: ${error.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`CHARACTER_STAGE3_${label}_INVALID: the JSON root must be an object.`);
  }
  return { path: realPath, sha256: sha256(bytes), value };
}

function resultOf(report) {
  return report?.result || report;
}

function bindViewReport({ view, expectedStage, reportFile, asset, assetRoots }) {
  const report = structuredClone(reportFile.value);
  if (resultOf(report)?.stage !== expectedStage) {
    throw new Error(`CHARACTER_STAGE3_REPORT_STAGE_MISMATCH: ${view} must contain ${expectedStage}.`);
  }
  const candidatePath = report.candidate || report.assetPath || report.approvedAssetPath;
  if (!candidatePath) {
    throw new Error(`CHARACTER_STAGE3_REPORT_CANDIDATE_MISSING: ${view} report must identify the reviewed PNG path.`);
  }
  const candidate = inspectApprovedStage3Asset(candidatePath, assetRoots);
  if (candidate.sha256 !== asset.sha256) {
    throw new Error(`CHARACTER_STAGE3_REPORT_ASSET_MISMATCH: reviewed ${view} PNG does not match the approved ${view} PNG.`);
  }
  const declaredHash = String(report.assetSha256 || report.assetHash || '').toLowerCase();
  if (declaredHash && (!SHA256_PATTERN.test(declaredHash) || declaredHash !== asset.sha256)) {
    throw new Error(`CHARACTER_STAGE3_REPORT_HASH_MISMATCH: declared ${view} hash does not match the approved PNG.`);
  }
  // Older front-stage reports predate embedded hashes. The binding below is computed
  // from the reviewed candidate; critic scores and verdicts are preserved verbatim.
  report.assetSha256 = asset.sha256;
  report.localFileBinding = {
    reviewedCandidatePath: candidate.path,
    approvedAssetPath: asset.path,
    sha256: asset.sha256,
    sourceReportPath: reportFile.path,
    sourceReportSha256: reportFile.sha256
  };
  return report;
}

function exactObjectKeys(value, expectedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).sort().join('|') === [...expectedKeys].sort().join('|');
}

function exactStringSet(value, expectedValues) {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'string')
    && [...new Set(value)].sort().join('|') === [...expectedValues].sort().join('|');
}

function bindJointReport({
  reportFile,
  assets,
  assetRoots,
  expectedStage = 'turnaround_joint',
  views = ['front', 'side', 'back'],
  requireExactViews = false
}) {
  const report = structuredClone(reportFile.value);
  if (resultOf(report)?.stage !== expectedStage) {
    throw new Error(`CHARACTER_STAGE3_REPORT_STAGE_MISMATCH: joint report must contain ${expectedStage}.`);
  }
  const declared = report.assetHashes;
  if (!declared || typeof declared !== 'object') {
    throw new Error(`CHARACTER_STAGE3_JOINT_HASHES_MISSING: joint review must bind ${views.join(', ')} hashes.`);
  }
  const candidatePaths = report.candidates;
  if (!candidatePaths || typeof candidatePaths !== 'object') {
    throw new Error(`CHARACTER_STAGE3_JOINT_CANDIDATES_MISSING: joint review must identify ${views.join(', ')} reviewed PNG paths.`);
  }
  if (requireExactViews
    && (!exactObjectKeys(declared, views) || !exactObjectKeys(candidatePaths, views))) {
    throw new Error(`CHARACTER_STAGE3_JOINT_VIEW_SET_MISMATCH: joint review must contain exactly ${views.join(', ')}.`);
  }
  const verifiedCandidatePaths = {};
  for (const view of views) {
    if (String(declared[view] || '').toLowerCase() !== assets[view].sha256) {
      throw new Error(`CHARACTER_STAGE3_JOINT_HASH_MISMATCH: joint ${view} hash does not match the approved PNG.`);
    }
    const candidate = inspectApprovedStage3Asset(candidatePaths[view], assetRoots);
    if (candidate.sha256 !== assets[view].sha256) {
      throw new Error(`CHARACTER_STAGE3_JOINT_ASSET_MISMATCH: reviewed joint ${view} PNG does not match the approved PNG.`);
    }
    verifiedCandidatePaths[view] = candidate.path;
  }
  report.localFileBinding = {
    sourceReportPath: reportFile.path,
    sourceReportSha256: reportFile.sha256,
    reviewedCandidatePaths: verifiedCandidatePaths
  };
  return report;
}

function registryPayloadDigest(payload) {
  return sha256(Buffer.from(JSON.stringify(payload), 'utf8'));
}

function assertRegistryEnvelope(record, expectedKind = REGISTRY_KIND) {
  const frontSide = expectedKind === FRONT_SIDE_REGISTRY_KIND;
  const expectedVersion = frontSide ? FRONT_SIDE_REGISTRY_SCHEMA_VERSION : REGISTRY_SCHEMA_VERSION;
  if (!record || record.schemaVersion !== expectedVersion || record.kind !== expectedKind) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_SCHEMA_INVALID: unsupported registry format.');
  }
  const { integrity, ...payload } = record;
  if (integrity?.algorithm !== 'sha256'
    || !SHA256_PATTERN.test(String(integrity.payloadSha256 || ''))
    || registryPayloadDigest(payload) !== String(integrity.payloadSha256).toLowerCase()) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_INTEGRITY_FAILED: persisted registry content changed after registration.');
  }
  const expectedToolId = frontSide
    ? CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE
    : CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND;
  const approvalPassed = frontSide
    ? frontSideApprovalComplete(record.tool)
    : stage3ApprovalComplete(record.tool);
  const profileMatches = frontSide
    ? record.bundleProfile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE.id
      && record.tool?.approval?.profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE.id
    : (record.bundleProfile === undefined
      || record.bundleProfile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.id);
  const frontSideCoverageMatches = !frontSide || (
    exactStringSet(record.coverage?.approvedViews, STAGE3_APPROVAL_PROFILES.FRONT_SIDE.views)
    && exactStringSet(record.coverage?.pendingViews, STAGE3_APPROVAL_PROFILES.FRONT_SIDE.pendingViews)
    && record.coverage?.upgradeTarget === STAGE3_APPROVAL_PROFILES.FRONT_SIDE.upgradeTarget
    && exactObjectKeys(record.evidence?.reportFiles, STAGE3_APPROVAL_PROFILES.FRONT_SIDE.reportKeys)
  );
  if (record.tool?.id !== expectedToolId
    || !profileMatches
    || !frontSideCoverageMatches
    || record.dispatchable !== false
    || record.tool?.dispatchable !== false
    || !approvalPassed) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_APPROVAL_FAILED: registry is incomplete or dispatchable.');
  }
  return record;
}

function buildApprovedStage3Registry({
  tool,
  assetPaths,
  reportPaths,
  assetRoots,
  reportRoots,
  threshold = 85,
  now = new Date()
}) {
  if (tool?.id !== CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND) {
    throw new Error('CHARACTER_STAGE3_TOOL_REQUIRED: registry construction requires the stage-3 manifest entry.');
  }
  if (Number(threshold) < 85 || !Number.isFinite(Number(threshold))) {
    throw new Error('CHARACTER_STAGE3_THRESHOLD_INVALID: the approval threshold cannot be below 85.');
  }
  const assets = Object.fromEntries(['front', 'side', 'back'].map((view) => [
    view,
    inspectApprovedStage3Asset(assetPaths?.[view], assetRoots)
  ]));
  const reportFiles = Object.fromEntries(['front', 'side', 'back', 'joint'].map((key) => [
    key,
    inspectJsonFile(reportPaths?.[key], reportRoots, 'REPORT')
  ]));
  const reports = {
    front: bindViewReport({ view: 'front', expectedStage: 'front_full_body', reportFile: reportFiles.front, asset: assets.front, assetRoots }),
    side: bindViewReport({ view: 'side', expectedStage: 'side_full_body', reportFile: reportFiles.side, asset: assets.side, assetRoots }),
    back: bindViewReport({ view: 'back', expectedStage: 'back_full_body', reportFile: reportFiles.back, asset: assets.back, assetRoots }),
    joint: bindJointReport({ reportFile: reportFiles.joint, assets, assetRoots })
  };
  const registeredTool = registerApprovedStage3Bundle({
    tool,
    assetPaths,
    reports,
    allowedRoots: assetRoots,
    threshold
  });
  if (registeredTool.dispatchable !== false || !stage3ApprovalComplete(registeredTool)) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_GUARD_FAILED: a read-only, fully approved tool was not produced.');
  }
  const payload = {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    kind: REGISTRY_KIND,
    bundleProfile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.id,
    registeredAt: now.toISOString(),
    dispatchable: false,
    policy: 'approval_gated_read_only_asset_bundle',
    tool: registeredTool,
    evidence: {
      reportFiles: Object.fromEntries(Object.entries(reportFiles).map(([key, file]) => [key, {
        path: file.path,
        sha256: file.sha256
      }]))
    }
  };
  return {
    ...payload,
    integrity: { algorithm: 'sha256', payloadSha256: registryPayloadDigest(payload) }
  };
}

function buildApprovedFrontSideRegistry({
  tool,
  assetPaths,
  reportPaths,
  assetRoots,
  reportRoots,
  threshold = 85,
  now = new Date()
}) {
  const profile = STAGE3_APPROVAL_PROFILES.FRONT_SIDE;
  if (tool?.id !== CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE) {
    throw new Error('CHARACTER_FRONT_SIDE_TOOL_REQUIRED: registry construction requires the front-side manifest entry.');
  }
  if (Number(threshold) < 85 || !Number.isFinite(Number(threshold))) {
    throw new Error('CHARACTER_FRONT_SIDE_THRESHOLD_INVALID: the approval threshold cannot be below 85.');
  }
  const assets = Object.fromEntries(profile.views.map((view) => [
    view,
    inspectApprovedStage3Asset(assetPaths?.[view], assetRoots)
  ]));
  if (!exactObjectKeys(assetPaths, profile.views) || !exactObjectKeys(reportPaths, profile.reportKeys)) {
    throw new Error('CHARACTER_FRONT_SIDE_VIEW_SET_MISMATCH: front-side registration accepts exactly front and side assets plus front, side and joint reports.');
  }
  const reportFiles = Object.fromEntries(profile.reportKeys.map((key) => [
    key,
    inspectJsonFile(reportPaths?.[key], reportRoots, 'REPORT')
  ]));
  const reports = {
    front: bindViewReport({
      view: 'front', expectedStage: profile.viewStages.front,
      reportFile: reportFiles.front, asset: assets.front, assetRoots
    }),
    side: bindViewReport({
      view: 'side', expectedStage: profile.viewStages.side,
      reportFile: reportFiles.side, asset: assets.side, assetRoots
    }),
    joint: bindJointReport({
      reportFile: reportFiles.joint,
      assets,
      assetRoots,
      expectedStage: profile.jointStage,
      views: profile.views,
      requireExactViews: true
    })
  };
  const registeredTool = registerApprovedFrontSideBundle({
    tool,
    assetPaths,
    reports,
    allowedRoots: assetRoots,
    threshold
  });
  if (registeredTool.dispatchable !== false || !frontSideApprovalComplete(registeredTool)) {
    throw new Error('CHARACTER_FRONT_SIDE_REGISTRY_GUARD_FAILED: a read-only, fully approved front-side tool was not produced.');
  }
  const payload = {
    schemaVersion: FRONT_SIDE_REGISTRY_SCHEMA_VERSION,
    kind: FRONT_SIDE_REGISTRY_KIND,
    bundleProfile: profile.id,
    registeredAt: now.toISOString(),
    dispatchable: false,
    policy: 'approval_gated_read_only_asset_bundle',
    coverage: {
      approvedViews: [...profile.views],
      pendingViews: [...profile.pendingViews],
      upgradeTarget: profile.upgradeTarget
    },
    tool: registeredTool,
    evidence: {
      reportFiles: Object.fromEntries(Object.entries(reportFiles).map(([key, file]) => [key, {
        path: file.path,
        sha256: file.sha256
      }]))
    }
  };
  return {
    ...payload,
    integrity: { algorithm: 'sha256', payloadSha256: registryPayloadDigest(payload) }
  };
}

function registryFingerprint(record) {
  return JSON.stringify({
    kind: record?.kind,
    bundleProfile: record?.bundleProfile,
    assets: record?.tool?.approval?.assetHashes || {},
    reports: Object.fromEntries(Object.entries(record?.evidence?.reportFiles || {}).map(([key, value]) => [key, value.sha256]))
  });
}

function assertRegistryDestination(outputPath, outputRoots) {
  if (typeof outputPath !== 'string' || !path.isAbsolute(outputPath) || path.extname(outputPath).toLowerCase() !== '.json') {
    throw new Error('CHARACTER_STAGE3_REGISTRY_PATH_INVALID: an absolute JSON output path is required.');
  }
  const resolved = path.resolve(outputPath);
  const parent = fs.realpathSync(path.dirname(resolved));
  const roots = realAllowedRoots(outputRoots, 'CHARACTER_STAGE3_REGISTRY_ROOT_REQUIRED');
  if (!roots.some((root) => pathIsWithinRoot(parent, root))) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_OUTSIDE_ALLOWED_ROOT: registry output must stay in an explicit local root.');
  }
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error('CHARACTER_STAGE3_REGISTRY_PATH_INVALID: a symbolic-link destination is not allowed.');
  }
  return resolved;
}

function persistApprovedRegistry(record, { outputPath, outputRoots }, expectedKind) {
  assertRegistryEnvelope(record, expectedKind);
  const destination = assertRegistryDestination(outputPath, outputRoots);
  if (fs.existsSync(destination)) {
    const existing = inspectJsonFile(destination, outputRoots, 'REGISTRY').value;
    assertRegistryEnvelope(existing, expectedKind);
    if (registryFingerprint(existing) === registryFingerprint(record)) {
      return { path: fs.realpathSync(destination), written: false, record: existing };
    }
    throw new Error('CHARACTER_STAGE3_REGISTRY_ALREADY_EXISTS: refusing to overwrite a different approved bundle.');
  }
  const temporary = `${destination}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, destination);
  } catch (error) {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  return { path: fs.realpathSync(destination), written: true, record };
}

function persistApprovedStage3Registry(record, options) {
  return persistApprovedRegistry(record, options, REGISTRY_KIND);
}

function persistApprovedFrontSideRegistry(record, options) {
  return persistApprovedRegistry(record, options, FRONT_SIDE_REGISTRY_KIND);
}

function loadApprovedRegistry(
  { registryPath, registryRoots, assetRoots, reportRoots },
  { expectedKind, profile, readAssets }
) {
  const registryFile = inspectJsonFile(registryPath, registryRoots, 'REGISTRY');
  const record = registryFile.value;
  assertRegistryEnvelope(record, expectedKind);
  for (const view of profile.views) {
    const expected = record.tool.approvedAssets?.[view];
    const actual = inspectApprovedStage3Asset(expected?.path, assetRoots);
    if (actual.path !== expected.path || actual.filename !== expected.filename || actual.sha256 !== expected.sha256) {
      throw new Error(`CHARACTER_STAGE3_REGISTRY_ASSET_CHANGED: approved ${view} asset no longer matches its registration.`);
    }
    const binding = record.tool.approval?.reports?.[view]?.localFileBinding;
    const reviewed = inspectApprovedStage3Asset(binding?.reviewedCandidatePath, assetRoots);
    if (reviewed.sha256 !== expected.sha256 || binding?.approvedAssetPath !== expected.path) {
      throw new Error(`CHARACTER_STAGE3_REGISTRY_REVIEW_BINDING_CHANGED: ${view} review no longer matches its approved asset.`);
    }
  }
  const jointBinding = record.tool.approval?.reports?.joint?.localFileBinding;
  for (const view of profile.views) {
    const expected = record.tool.approvedAssets[view];
    const reviewed = inspectApprovedStage3Asset(jointBinding?.reviewedCandidatePaths?.[view], assetRoots);
    if (reviewed.sha256 !== expected.sha256) {
      throw new Error(`CHARACTER_STAGE3_REGISTRY_JOINT_BINDING_CHANGED: joint ${view} review no longer matches its approved asset.`);
    }
  }
  for (const key of profile.reportKeys) {
    const evidence = record.evidence?.reportFiles?.[key];
    const actual = inspectJsonFile(evidence?.path, reportRoots, 'REPORT');
    if (actual.sha256 !== evidence.sha256) {
      throw new Error(`CHARACTER_STAGE3_REGISTRY_REPORT_CHANGED: ${key} critic report changed after registration.`);
    }
  }
  readAssets(record.tool);
  return structuredClone(record);
}

function loadApprovedStage3Registry(options) {
  return loadApprovedRegistry(options, {
    expectedKind: REGISTRY_KIND,
    profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK,
    readAssets: readApprovedStage3Assets
  });
}

function loadApprovedFrontSideRegistry(options) {
  return loadApprovedRegistry(options, {
    expectedKind: FRONT_SIDE_REGISTRY_KIND,
    profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE,
    readAssets: readApprovedFrontSideAssets
  });
}

function installApprovedStage3Tool(manifest, registryRecord) {
  if (!Array.isArray(manifest)) throw new Error('CHARACTER_STAGE3_MANIFEST_INVALID: an array is required.');
  assertRegistryEnvelope(registryRecord);
  const index = manifest.findIndex((tool) => tool?.id === CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND);
  if (index < 0) throw new Error('CHARACTER_STAGE3_TOOL_REQUIRED: target manifest has no stage-3 entry.');
  const result = structuredClone(manifest);
  result[index] = structuredClone(registryRecord.tool);
  return result;
}

function installApprovedFrontSideTool(manifest, registryRecord) {
  if (!Array.isArray(manifest)) throw new Error('CHARACTER_FRONT_SIDE_MANIFEST_INVALID: an array is required.');
  assertRegistryEnvelope(registryRecord, FRONT_SIDE_REGISTRY_KIND);
  const index = manifest.findIndex((tool) => tool?.id === CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE);
  if (index < 0) throw new Error('CHARACTER_FRONT_SIDE_TOOL_REQUIRED: target manifest has no front-side entry.');
  const result = structuredClone(manifest);
  result[index] = structuredClone(registryRecord.tool);
  return result;
}

module.exports = {
  FRONT_SIDE_REGISTRY_KIND,
  FRONT_SIDE_REGISTRY_SCHEMA_VERSION,
  REGISTRY_KIND,
  REGISTRY_SCHEMA_VERSION,
  buildApprovedFrontSideRegistry,
  buildApprovedStage3Registry,
  installApprovedFrontSideTool,
  installApprovedStage3Tool,
  loadApprovedFrontSideRegistry,
  loadApprovedStage3Registry,
  persistApprovedFrontSideRegistry,
  persistApprovedStage3Registry
};

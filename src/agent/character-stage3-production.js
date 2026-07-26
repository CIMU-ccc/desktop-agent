const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { z } = require('zod');
const { STAGE_METRICS } = require('./character-stage-quality');
const {
  CHARACTER_AGENT_KEY,
  CHARACTER_TOOL_IDS,
  frontSideApprovalComplete,
  readApprovedFrontSideAssets,
  readApprovedStage3Assets,
  stage3ApprovalComplete
} = require('../comfy/character-tools');

const STAGE3_THRESHOLD = 85;
const STAGE3_MAX_ATTEMPTS = 3;
const STAGE3_MAX_INFRASTRUCTURE_RETRIES = 3;
const VIEWS = Object.freeze(['side', 'back']);
const VIEW_STAGES = Object.freeze({ side: 'side_full_body', back: 'back_full_body' });
const VIEW_MODES = Object.freeze({
  FRONT_SIDE_BACK: 'front_side_back_v1',
  FRONT_SIDE: 'front_side_v1'
});
const VIEW_MODE_PROFILES = Object.freeze({
  [VIEW_MODES.FRONT_SIDE_BACK]: Object.freeze({
    viewMode: VIEW_MODES.FRONT_SIDE_BACK,
    activeViews: Object.freeze(['side', 'back']),
    jointStage: 'turnaround_joint',
    toolId: CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND
  }),
  [VIEW_MODES.FRONT_SIDE]: Object.freeze({
    viewMode: VIEW_MODES.FRONT_SIDE,
    activeViews: Object.freeze(['side']),
    jointStage: 'front_side_joint',
    toolId: CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE
  })
});
const REPAIR_KINDS = Object.freeze(['generate', 'boot', 'belt', 'hem', 'hair', 'color', 'alpha', 'pose', 'regenerate']);

function viewModeProfile(value) {
  const viewMode = value || VIEW_MODES.FRONT_SIDE_BACK;
  const profile = VIEW_MODE_PROFILES[viewMode];
  if (!profile) {
    throw errorWithCode(
      'CHARACTER_STAGE3_VIEW_MODE_INVALID',
      `unsupported character stage-3 viewMode ${String(viewMode)}.`
    );
  }
  return profile;
}

function persistedViewMode(state) {
  return state?.viewMode || VIEW_MODES.FRONT_SIDE_BACK;
}

function approvalCompleteForMode(viewMode, tool) {
  if (viewMode === VIEW_MODES.FRONT_SIDE) {
    if (typeof frontSideApprovalComplete !== 'function') {
      throw errorWithCode(
        'CHARACTER_STAGE3_FRONT_SIDE_REGISTRY_UNAVAILABLE',
        'front-side approval validation is not installed.'
      );
    }
    return frontSideApprovalComplete(tool);
  }
  return stage3ApprovalComplete(tool);
}

function readApprovedAssetsForMode(viewMode, tool) {
  if (viewMode === VIEW_MODES.FRONT_SIDE) {
    if (typeof readApprovedFrontSideAssets !== 'function') {
      throw errorWithCode(
        'CHARACTER_STAGE3_FRONT_SIDE_REGISTRY_UNAVAILABLE',
        'front-side approved asset reader is not installed.'
      );
    }
    return readApprovedFrontSideAssets(tool);
  }
  return readApprovedStage3Assets(tool);
}

const strictMetricSchema = z.object({
  key: z.string().min(1),
  score: z.number().int().min(0).max(100),
  evidence: z.array(z.string().min(1)).min(1).max(5)
}).strict();
const strictHardFailureSchema = z.object({
  code: z.string().min(1),
  views: z.array(z.enum(['front', 'side', 'back'])),
  expected: z.string().min(1),
  observed: z.string().min(1),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']),
  repairInstruction: z.string().min(1)
}).strict();
const strictGateResultSchema = z.object({
  stage: z.string().min(1),
  threshold: z.number().int().min(1).max(100),
  requiredMetrics: z.array(z.string().min(1)).min(1),
  stageScore: z.number().int().min(0).max(100),
  passed: z.boolean(),
  missingMetrics: z.array(z.string()),
  metrics: z.array(strictMetricSchema).min(1),
  hardFailures: z.array(strictHardFailureSchema),
  repairInstructions: z.array(z.string()).optional(),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']).optional(),
  confidence: z.number().int().min(0).max(100).optional()
}).passthrough();

function sha256Text(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function deepClone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

function errorWithCode(code, message, details) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Character stage-3 run aborted.'), { name: 'AbortError' });
}

function isNonRetryableOperationError(error) {
  if (error?.name === 'AbortError') return true;
  const value = `${error?.code || ''} ${error?.message || ''}`;
  return /(?:DEPENDENCY_MISSING|OWNER_REQUIRED|LANE_CONTAMINATION|PROVENANCE_INVALID|WORKFLOW_INPUT_MISMATCH|HASH_MISMATCH|ASSET_CHANGED|FROZEN_|OUTSIDE_ROOT|MARKER_INVALID|REPORT_(?:ASSET|HASH|PROVENANCE|CONTENT|CONTEXT)_MISMATCH|REPORT_PROVENANCE_INVALID|ASSET_INVALID|EVIDENCE_INVALID|RUN_CONTRACT_CHANGED|TOOLCHAIN_CHANGED)/.test(value);
}

function requireValidCriticProtocol(gate, label) {
  if ((gate?.inconsistencies || []).length || (gate?.schemaIssues || []).length) {
    throw errorWithCode(
      'CHARACTER_STAGE3_CRITIC_PROTOCOL_INVALID',
      `${label} critic returned an invalid or internally inconsistent structured result.`,
      { inconsistencies: gate?.inconsistencies || [], schemaIssues: gate?.schemaIssues || [] }
    );
  }
  return gate;
}

function assertCharacterOwner(caller) {
  if (caller !== CHARACTER_AGENT_KEY) {
    throw errorWithCode(
      'CHARACTER_STAGE3_OWNER_REQUIRED',
      `stage-3 production is character-only; rejected ${caller || 'unknown'} caller.`
    );
  }
}

function resultOf(report) {
  return report?.result || report;
}

function gateCriticReport(report, expectedStage, threshold = STAGE3_THRESHOLD) {
  const parsed = strictGateResultSchema.safeParse(resultOf(report));
  const result = parsed.success ? parsed.data : {};
  const required = STAGE_METRICS[expectedStage] || [];
  const declared = new Set(Array.isArray(result.requiredMetrics) ? result.requiredMetrics : []);
  const metricList = Array.isArray(result.metrics) ? result.metrics : [];
  const byKey = new Map();
  const duplicateMetrics = [];
  for (const metric of metricList) {
    if (!metric || typeof metric.key !== 'string') continue;
    if (byKey.has(metric.key)) duplicateMetrics.push(metric.key);
    byKey.set(metric.key, metric);
  }
  const missingMetrics = required.filter((key) => !byKey.has(key) || !declared.has(key));
  const invalidMetrics = required.filter((key) => {
    const score = Number(byKey.get(key)?.score);
    return !Number.isFinite(score) || score < 0 || score > 100;
  });
  const computedStageScore = missingMetrics.length || invalidMetrics.length
    ? 0
    : Math.min(...required.map((key) => Number(byKey.get(key).score)));
  const reportedStageScore = Number(result.stageScore);
  const hardFailures = Array.isArray(result.hardFailures) ? result.hardFailures : [];
  const inconsistencies = [];
  if (!parsed.success) inconsistencies.push('critic_result_schema_invalid');
  if (result.stage !== expectedStage) inconsistencies.push('stage_mismatch');
  if (Number(result.threshold) < threshold) inconsistencies.push('threshold_below_policy');
  if (!Number.isFinite(reportedStageScore) || reportedStageScore !== computedStageScore) {
    inconsistencies.push('stage_score_not_metric_minimum');
  }
  if (duplicateMetrics.length) inconsistencies.push('duplicate_required_metric');
  if (Array.isArray(result.missingMetrics)
    && [...new Set(result.missingMetrics)].sort().join('|') !== [...missingMetrics].sort().join('|')) {
    inconsistencies.push('missing_metric_declaration_mismatch');
  }
  const accepted = result.passed === true
    && inconsistencies.length === 0
    && missingMetrics.length === 0
    && invalidMetrics.length === 0
    && hardFailures.length === 0
    && computedStageScore >= threshold;
  return {
    accepted,
    expectedStage,
    threshold,
    computedStageScore,
    reportedStageScore,
    requiredMetrics: required,
    missingMetrics,
    invalidMetrics,
    duplicateMetrics,
    hardFailures: deepClone(hardFailures),
    metrics: deepClone(metricList),
    inconsistencies,
    schemaIssues: parsed.success ? [] : parsed.error.issues.map((issue) => ({
      path: issue.path.join('.'), code: issue.code, message: issue.message
    })),
    report: deepClone(report)
  };
}

function reportSearchText(gate) {
  const result = resultOf(gate?.report) || {};
  const failureText = (gate?.hardFailures || []).flatMap((failure) => [
    failure.code, failure.expected, failure.observed, failure.repairInstruction, failure.rootCause
  ]);
  const metricText = (gate?.metrics || []).flatMap((metric) => [metric.key, ...(metric.evidence || [])]);
  return [...failureText, ...metricText, ...(result.repairInstructions || [])]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function classifyRepair(gate, fallbackView) {
  const text = reportSearchText(gate);
  const lowMetricKeys = (gate?.metrics || [])
    .filter((metric) => Number(metric.score) < Number(gate?.threshold || STAGE3_THRESHOLD))
    .map((metric) => metric.key);
  const codes = (gate?.hardFailures || []).map((failure) => String(failure.code || ''));
  const requestedViews = [...new Set((gate?.hardFailures || []).flatMap((failure) => failure.views || []))]
    .filter((view) => ['front', 'side', 'back'].includes(view));
  let kind = 'regenerate';
  if (/alpha|transparen|background.?remov|cut.?out|halo|matte/.test(text)
    || lowMetricKeys.includes('transparent_background_quality')) kind = 'alpha';
  else if (/wardrobe_back_consistency_boot_mismatch|\bboot(?:s)?\b|footwear|shoe|rear.?foot|鞋|靴/.test(text)) kind = 'boot';
  else if (/\bbelt\b|waist.?strap|cinch|sash|腰带|收腰/.test(text)) kind = 'belt';
  else if (/hem|tailcoat|coat.?length|asymmetr|燕尾|下摆|衣长/.test(text)) kind = 'hem';
  else if (/hair|hairstyle|hair.?silhouette|crown|mullet|头发|发型|后脑/.test(text)
    || lowMetricKeys.includes('hair_silhouette_consistency')) kind = 'hair';
  else if (/color|colour|tone|material|photoreal|render.?style|style.?mismatch|色调|颜色|材质|风格/.test(text)
    || lowMetricKeys.includes('front_side_back_style')) kind = 'color';
  else if (/pose|direction|anatom|limb|180|90.degree|back.?view|side.?view|proportion|姿势|角度|肢体/.test(text)
    || lowMetricKeys.some((key) => /view_accuracy|anatomy|proportion/.test(key))) kind = 'pose';
  return {
    kind,
    codes,
    lowMetricKeys,
    targetViews: requestedViews.length ? requestedViews : (fallbackView ? [fallbackView] : []),
    instructions: [...new Set((gate?.hardFailures || []).map((failure) => failure.repairInstruction).filter(Boolean))],
    source: codes.length ? 'critic_hard_failure' : 'critic_metric'
  };
}

function evaluateAlphaVerification(value) {
  const verification = value?.verification || value || {};
  const box = verification.foregroundBoundingBox;
  const width = Number(verification.width);
  const height = Number(verification.height);
  const ratios = [
    verification.fullyTransparentRatio,
    verification.foregroundRatio,
    verification.semiTransparentRatio
  ].map(Number);
  const boxValid = Array.isArray(box)
    && box.length === 4
    && box.every(Number.isInteger)
    && box[0] >= 0 && box[1] >= 0
    && box[2] >= box[0] && box[3] >= box[1]
    && box[2] < width && box[3] < height;
  const realAlpha = verification.verifiedBy === 'electron_nativeimage_local_rgba_pixel_scan'
    && Number.isInteger(width) && width > 0
    && Number.isInteger(height) && height > 0
    && ratios.every((ratio) => Number.isFinite(ratio) && ratio >= 0 && ratio <= 1)
    && Number(verification.alphaMin) === 0
    && Number(verification.alphaMax) === 255
    && Number(verification.fullyTransparentRatio) >= 0.2
    && Number(verification.foregroundRatio ?? 1) >= 0.02
    && Number(verification.semiTransparentRatio) <= 0.08
    && boxValid
    && verification.touchesCanvasEdge !== true;
  return {
    accepted: Boolean(realAlpha),
    verification: deepClone(verification),
    reason: realAlpha ? '' : 'RGBA pixel scan did not prove a clean, bounded transparent background.'
  };
}

function normalizedHash(value, label) {
  const hash = typeof value === 'string' ? value : value?.sha256;
  if (!/^[a-f0-9]{64}$/i.test(String(hash || ''))) {
    throw errorWithCode('CHARACTER_STAGE3_HASH_INVALID', `${label} did not return a SHA-256 hash.`);
  }
  return String(hash).toLowerCase();
}

async function canonicalRoots(roots, label) {
  if (!Array.isArray(roots) || !roots.length) {
    throw errorWithCode('CHARACTER_STAGE3_ALLOWED_ROOT_REQUIRED', `${label} requires explicit local roots.`);
  }
  return Promise.all(roots.map(async (root) => {
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      throw errorWithCode('CHARACTER_STAGE3_ALLOWED_ROOT_INVALID', `${label} roots must be absolute.`);
    }
    return fsp.realpath(root);
  }));
}

function pathWithin(filePath, rootPath) {
  const relative = path.relative(rootPath, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function inspectLocalPng(filePath, roots, label) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.png') {
    throw errorWithCode('CHARACTER_STAGE3_ASSET_INVALID', `${label} must be an absolute PNG path.`);
  }
  const resolved = path.resolve(filePath);
  const stat = await fsp.lstat(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 8 || stat.size > 50 * 1024 * 1024) {
    throw errorWithCode('CHARACTER_STAGE3_ASSET_INVALID', `${label} is not a safe local PNG file.`);
  }
  const realPath = await fsp.realpath(resolved);
  const allowedRoots = await canonicalRoots(roots, label);
  if (!allowedRoots.some((root) => pathWithin(realPath, root))) {
    throw errorWithCode('CHARACTER_STAGE3_ASSET_OUTSIDE_ROOT', `${label} is outside explicit asset roots.`);
  }
  const bytes = await fsp.readFile(realPath);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!bytes.subarray(0, 8).equals(signature)) {
    throw errorWithCode('CHARACTER_STAGE3_ASSET_INVALID', `${label} has an invalid PNG signature.`);
  }
  return { path: realPath, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
}

async function inspectLocalFile(filePath, roots, label, extension) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)
    || (extension && path.extname(filePath).toLowerCase() !== extension)) {
    throw errorWithCode('CHARACTER_STAGE3_EVIDENCE_INVALID', `${label} must be an absolute ${extension || 'file'} path.`);
  }
  const resolved = path.resolve(filePath);
  const stat = await fsp.lstat(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 50 * 1024 * 1024) {
    throw errorWithCode('CHARACTER_STAGE3_EVIDENCE_INVALID', `${label} is not a safe local file.`);
  }
  const realPath = await fsp.realpath(resolved);
  const allowedRoots = await canonicalRoots(roots, label);
  if (!allowedRoots.some((root) => pathWithin(realPath, root))) {
    throw errorWithCode('CHARACTER_STAGE3_EVIDENCE_OUTSIDE_ROOT', `${label} is outside explicit evidence roots.`);
  }
  const bytes = await fsp.readFile(realPath);
  return {
    path: realPath,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    mtimeMs: stat.mtimeMs,
    bytes
  };
}

async function freezeInputs(config) {
  if (typeof config.approvedIdentityPath !== 'string' || typeof config.approvedFrontPath !== 'string'
    || !path.isAbsolute(config.approvedIdentityPath) || !path.isAbsolute(config.approvedFrontPath)) {
    throw errorWithCode('CHARACTER_STAGE3_REFERENCE_INVALID', 'approved identity and front paths must be absolute.');
  }
  const identity = await inspectLocalPng(config.approvedIdentityPath, config.assetRoots, 'approved identity');
  const front = await inspectLocalPng(config.approvedFrontPath, config.assetRoots, 'approved front');
  const style = deepClone(config.style || {});
  if (!Object.keys(style).length) {
    throw errorWithCode('CHARACTER_STAGE3_STYLE_REQUIRED', 'a frozen style contract is required.');
  }
  const frozen = {
    approvedIdentity: identity,
    approvedFront: front,
    style,
    styleSha256: sha256Text(JSON.stringify(stableValue(style)))
  };
  return deepFreeze(frozen);
}

async function assertFrozenInputsUnchanged(frozen, assetRoots) {
  const currentIdentity = await inspectLocalPng(frozen.approvedIdentity.path, assetRoots, 'approved identity');
  const currentFront = await inspectLocalPng(frozen.approvedFront.path, assetRoots, 'approved front');
  if (currentIdentity.sha256 !== frozen.approvedIdentity.sha256 || currentFront.sha256 !== frozen.approvedFront.sha256) {
    throw errorWithCode(
      'CHARACTER_STAGE3_FROZEN_REFERENCE_CHANGED',
      'approved identity/front changed during the run; automatic work stopped.'
    );
  }
  if (sha256Text(JSON.stringify(stableValue(frozen.style))) !== frozen.styleSha256) {
    throw errorWithCode('CHARACTER_STAGE3_FROZEN_STYLE_CHANGED', 'style contract changed during the run.');
  }
}

function assertLaneArtifact(view, artifact, label = 'artifact') {
  if (!VIEWS.includes(view)) throw errorWithCode('CHARACTER_STAGE3_VIEW_INVALID', `unknown view ${view}.`);
  const filePath = typeof artifact === 'string' ? artifact : artifact?.path;
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw errorWithCode('CHARACTER_STAGE3_ARTIFACT_INVALID', `${view} ${label} requires an absolute path.`);
  }
  const filename = path.basename(filePath).toLowerCase();
  const opposite = view === 'side' ? 'back' : 'side';
  if (new RegExp(`(^|[_.-])${opposite}([_.-]|$)`, 'i').test(filename)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_LANE_CONTAMINATION',
      `${view} lane rejected ${opposite}-named ${label}: ${filePath}`
    );
  }
  return path.resolve(filePath);
}

async function inspectLaneArtifact(state, view, artifact, label, expectedOperation) {
  const requestedPath = assertLaneArtifact(view, artifact, label);
  const inspected = await inspectLocalPng(requestedPath, state.assetRoots, `${view} ${label}`);
  const provenance = artifact?.provenance;
  if (!provenance || provenance.lane !== view
    || !new RegExp(`^character\\.stage3\\.${view}\\.${expectedOperation}\\.`).test(String(provenance.workflowId || ''))
    || provenance.operation !== expectedOperation
    || String(provenance.outputSha256 || '').toLowerCase() !== inspected.sha256) {
    throw errorWithCode('CHARACTER_STAGE3_PROVENANCE_INVALID', `${view} ${label} lacks matching lane/workflow provenance.`);
  }
  const workflowFile = await inspectLocalFile(
    provenance.workflowPath,
    state.evidenceRoots,
    `${view} workflow evidence`,
    '.json'
  );
  if (String(provenance.workflowSha256 || '').toLowerCase() !== workflowFile.sha256) {
    throw errorWithCode('CHARACTER_STAGE3_PROVENANCE_INVALID', `${view} workflow JSON hash changed.`);
  }
  const inputAssets = Array.isArray(provenance.inputAssets) ? provenance.inputAssets : [];
  if (!inputAssets.length) {
    throw errorWithCode('CHARACTER_STAGE3_PROVENANCE_INVALID', `${view} ${label} did not declare its input assets.`);
  }
  const opposite = view === 'side' ? 'back' : 'side';
  const oppositePaths = new Set([
    state.lanes[opposite]?.rawCandidate?.path,
    state.lanes[opposite]?.approvedAsset?.path
  ].filter(Boolean).map((item) => path.resolve(item).toLowerCase()));
  for (const input of inputAssets) {
    if (String(input.role || '').toLowerCase().includes(`${opposite}_output`)
      || (input.path && oppositePaths.has(path.resolve(input.path).toLowerCase()))) {
      throw errorWithCode('CHARACTER_STAGE3_LANE_CONTAMINATION', `${view} workflow declared an ${opposite} output input.`);
    }
    if (!/^[a-f0-9]{64}$/i.test(String(input.sha256 || ''))) {
      throw errorWithCode('CHARACTER_STAGE3_PROVENANCE_INVALID', `${view} workflow input is missing a SHA-256 binding.`);
    }
    const verifiedInput = await inspectLocalPng(input.path, state.assetRoots, `${view} workflow input ${input.role}`);
    if (verifiedInput.sha256 !== String(input.sha256).toLowerCase()) {
      throw errorWithCode('CHARACTER_STAGE3_PROVENANCE_INVALID', `${view} workflow input changed after queueing.`);
    }
  }
  let workflow;
  try {
    workflow = JSON.parse(workflowFile.bytes.toString('utf8'));
  } catch (error) {
    throw errorWithCode('CHARACTER_STAGE3_WORKFLOW_JSON_INVALID', error.message);
  }
  const actualImageInputs = Object.values(workflow || {})
    .filter((node) => ['LoadImage', 'LoadImageMask'].includes(node?.class_type)
      && typeof node?.inputs?.image === 'string')
    .map((node) => path.basename(node.inputs.image).toLowerCase())
    .sort();
  const declaredImageInputs = inputAssets.map((input) => path.basename(input.path).toLowerCase()).sort();
  if (!actualImageInputs.length
    || JSON.stringify(actualImageInputs) !== JSON.stringify(declaredImageInputs)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_WORKFLOW_INPUT_MISMATCH',
      `${view} workflow LoadImage/LoadImageMask nodes differ from the SHA-bound input declaration.`
    );
  }
  return { ...deepClone(artifact), path: inspected.path, sha256: inspected.sha256 };
}

async function inspectPhotoshopArtifact(state, view, cutout, raw) {
  const requestedPath = assertLaneArtifact(view, cutout, 'Photoshop cutout');
  const inspected = await inspectLocalPng(requestedPath, state.assetRoots, `${view} Photoshop cutout`);
  const marker = await inspectLocalFile(cutout?.marker?.path, state.evidenceRoots, `${view} Photoshop marker`, '.txt');
  const markerText = marker.bytes.toString('utf8');
  const provenance = cutout?.provenance;
  const script = await inspectLocalFile(provenance?.scriptPath, state.evidenceRoots, `${view} Photoshop JSX`, '.jsx');
  if (!markerText.startsWith('OK\n')
    || !markerText.includes(`inputSha256=${raw.sha256}`)
    || !markerText.includes(`outputSha256=${inspected.sha256}`)
    || provenance?.lane !== view
    || provenance?.operation !== 'photoshop_cutout'
    || String(provenance.inputSha256 || '').toLowerCase() !== raw.sha256
    || String(provenance.outputSha256 || '').toLowerCase() !== inspected.sha256
    || String(provenance.scriptSha256 || '').toLowerCase() !== script.sha256) {
    throw errorWithCode('CHARACTER_STAGE3_PHOTOSHOP_MARKER_INVALID', `${view} Photoshop marker/provenance does not bind input and output hashes.`);
  }
  return {
    ...deepClone(cutout),
    path: inspected.path,
    sha256: inspected.sha256,
    marker: { path: marker.path, sha256: marker.sha256, status: 'ok' }
  };
}

function laneContext(state, view, laneConfig) {
  return deepFreeze({
    taskId: state.taskId,
    caller: state.caller,
    view,
    approvedIdentity: deepClone(state.frozen.approvedIdentity),
    approvedFront: deepClone(state.frozen.approvedFront),
    style: deepClone(state.frozen.style),
    styleSha256: state.frozen.styleSha256,
    laneConfig: deepClone(laneConfig || {})
  });
}

function reportBinding(report, expectedPath, expectedHash, jointView) {
  if (jointView) {
    return {
      candidate: report?.candidates?.[jointView],
      hash: report?.assetHashes?.[jointView]
    };
  }
  return { candidate: report?.candidate || report?.assetPath, hash: report?.assetSha256 || report?.assetHash };
}

function assertReportBinding(report, expectedPath, expectedHash, label, jointView) {
  const binding = reportBinding(report, expectedPath, expectedHash, jointView);
  if (!binding.candidate || path.resolve(binding.candidate) !== path.resolve(expectedPath)) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_ASSET_MISMATCH', `${label} reviewed a different asset.`);
  }
  if (String(binding.hash || '').toLowerCase() !== String(expectedHash).toLowerCase()) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_HASH_MISMATCH', `${label} report hash does not match the reviewed PNG.`);
  }
}

function reportContextMatches(report, state, expectedStage) {
  const context = report?.contextBinding;
  return context?.taskId === state.taskId
    && String(context.approvedFrontSha256 || '').toLowerCase() === state.frozen.approvedFront.sha256
    && String(context.approvedIdentitySha256 || '').toLowerCase() === state.frozen.approvedIdentity.sha256
    && String(context.styleSha256 || '').toLowerCase() === state.frozen.styleSha256
    && context.critic?.model === state.critic.model
    && context.critic?.promptVersion === state.critic.promptVersion
    && context.critic?.profileId === state.critic.profileId
    && context.critic?.bindingSha256 === state.critic.bindingSha256
    && (!expectedStage || context.critic?.stage === expectedStage);
}

function assertReportContextBinding(report, state, label, expectedStage) {
  if (!reportContextMatches(report, state, expectedStage)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_REPORT_CONTEXT_MISMATCH',
      `${label} is not bound to this task's frozen identity, front, style, and critic version.`
    );
  }
}

async function assertFrontReportBinding(report, state) {
  const candidate = report?.candidate || report?.assetPath;
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_ASSET_MISMATCH', 'approved front report has no absolute candidate path.');
  }
  const reviewed = await inspectLocalPng(candidate, state.assetRoots, 'front reviewed candidate');
  const declared = String(report?.assetSha256 || report?.assetHash || '').toLowerCase();
  if (reviewed.sha256 !== state.frozen.approvedFront.sha256 || declared !== reviewed.sha256) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_HASH_MISMATCH', 'approved front report is not byte-bound to the frozen front PNG.');
  }
}

async function assertReportFileBinding(report, state, label, notBefore = 0) {
  const binding = report?._fileBinding;
  const file = await inspectLocalFile(binding?.path, state.evidenceRoots, `${label} report file`, '.json');
  if (String(binding?.sha256 || '').toLowerCase() !== file.sha256
    || Number(binding?.mtimeMs) !== Number(file.mtimeMs)
    || file.mtimeMs < Number(notBefore || 0) - 1_000) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_PROVENANCE_INVALID', `${label} report file is stale or changed.`);
  }
  let persisted;
  try {
    persisted = JSON.parse(file.bytes.toString('utf8'));
  } catch (error) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_JSON_INVALID', `${label}: ${error.message}`);
  }
  const { _fileBinding, ...memoryReport } = report || {};
  if (JSON.stringify(stableValue(memoryReport)) !== JSON.stringify(stableValue(persisted))) {
    throw errorWithCode('CHARACTER_STAGE3_REPORT_CONTENT_MISMATCH', `${label} in-memory report differs from its bound JSON file.`);
  }
}

function newLane(view) {
  return {
    view,
    status: 'pending',
    attempts: [],
    operationCount: 0,
    failureCount: 0,
    rawCandidate: null,
    approvedAsset: null,
    approvedReport: null,
    nextRepair: { kind: 'generate', source: 'initial' }
  };
}

async function emit(state, dependencies, event, data = {}) {
  const record = { at: new Date().toISOString(), event, data: deepClone(data) };
  state.timeline.push(record);
  if (typeof dependencies.onTransition === 'function') {
    await dependencies.onTransition(record, deepClone(state));
  }
}

async function runInfrastructureOperation({
  state,
  dependencies,
  view,
  attempt,
  phase,
  signal,
  operation
}) {
  const key = `${view}:${attempt}:${phase}`;
  let retryCount = Math.max(0, Number(state.infrastructureRetryCounts[key]) || 0);
  while (retryCount < STAGE3_MAX_INFRASTRUCTURE_RETRIES) {
    throwIfAborted(signal);
    try {
      return await operation(retryCount + 1);
    } catch (error) {
      if (isNonRetryableOperationError(error)) throw error;
      retryCount += 1;
      state.infrastructureRetryCounts[key] = retryCount;
      const failure = {
        at: new Date().toISOString(),
        view,
        attempt,
        phase,
        retry: retryCount,
        retryLimit: STAGE3_MAX_INFRASTRUCTURE_RETRIES,
        error: {
          name: error?.name || 'Error',
          code: error?.code || '',
          message: String(error?.message || error)
        }
      };
      state.infrastructureFailures.push(deepClone(failure));
      await emit(state, dependencies, 'infrastructure.retry', failure);
      if (retryCount >= STAGE3_MAX_INFRASTRUCTURE_RETRIES) {
        state.status = 'human_takeover';
        state.humanTakeover = {
          code: 'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED',
          view,
          phase,
          failures: retryCount,
          qualityFailures: view === 'joint' ? state.jointFailureCount : state.lanes[view]?.failureCount,
          lastFailure: deepClone(failure),
          message: `${phase} failed ${retryCount} times without a valid quality result; the current asset was preserved and manual infrastructure review is required.`
        };
        await emit(state, dependencies, 'human_takeover_required', state.humanTakeover);
        throw errorWithCode(
          'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED',
          state.humanTakeover.message,
          state.humanTakeover
        );
      }
    }
  }
  throw errorWithCode('CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED', `${phase} retry budget is exhausted.`);
}

function failureRecord(view, attempt, phase, gate, repair, extra = {}) {
  return {
    view,
    attempt,
    phase,
    computedScore: gate?.computedStageScore,
    hardFailureCodes: (gate?.hardFailures || []).map((failure) => failure.code),
    lowMetrics: (repair?.lowMetricKeys || []),
    selectedRepair: repair?.kind,
    repairInstructions: repair?.instructions || [],
    criticGate: gate ? deepClone(gate) : undefined,
    ...deepClone(extra)
  };
}

async function loadReportReference(reference, evidenceRoots) {
  if (typeof reference === 'string') {
    const file = await inspectLocalFile(reference, evidenceRoots, 'critic report', '.json');
    let report;
    try {
      report = JSON.parse(file.bytes.toString('utf8'));
    } catch (error) {
      throw errorWithCode('CHARACTER_STAGE3_REPORT_JSON_INVALID', error.message);
    }
    return { ...report, _fileBinding: { path: file.path, sha256: file.sha256, mtimeMs: file.mtimeMs } };
  }
  throw errorWithCode('CHARACTER_STAGE3_REPORT_REQUIRED', 'an absolute persisted critic report path is required.');
}

async function tryResumeLane({ state, lane, laneConfig, dependencies, signal }) {
  const resume = laneConfig?.resume;
  if (!resume) return false;
  if (typeof resume.assetPath !== 'string' || typeof resume.reportPath !== 'string') {
    throw errorWithCode('CHARACTER_STAGE3_RESUME_CONFIG_INVALID', `${lane.view} resume requires both assetPath and reportPath.`);
  }
  const availability = await Promise.all([resume.assetPath, resume.reportPath].map(async (filePath) => {
    try {
      const stat = await fsp.lstat(filePath);
      return stat.isFile() && !stat.isSymbolicLink();
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  }));
  if (!availability[0] && !availability[1]) return false;
  if (!availability[0] || !availability[1]) {
    throw errorWithCode(
      'CHARACTER_STAGE3_RESUME_PARTIAL_EVIDENCE',
      `${lane.view} resume has only one of asset/report; manual evidence review is required.`
    );
  }
  const assetPath = assertLaneArtifact(lane.view, resume.assetPath, 'resume asset');
  const inspected = await inspectLocalPng(assetPath, state.assetRoots, `${lane.view} resume asset`);
  const assetHash = inspected.sha256;
  const alpha = evaluateAlphaVerification(await dependencies.verifyAlpha({
    ...laneContext(state, lane.view, laneConfig), asset: { path: assetPath, sha256: assetHash }, resume: true, signal
  }));
  const report = await loadReportReference(resume.reportPath, state.evidenceRoots);
  if (!reportContextMatches(report, state, VIEW_STAGES[lane.view])) {
    await emit(state, dependencies, 'lane.resume_rejected', {
      view: lane.view,
      reason: 'resume_report_context_mismatch'
    });
    return false;
  }
  await assertReportFileBinding(report, state, `${lane.view} resume`);
  assertReportBinding(report, assetPath, assetHash, `${lane.view} resume report`);
  const gate = gateCriticReport(report, VIEW_STAGES[lane.view], state.threshold);
  const after = await inspectLocalPng(assetPath, state.assetRoots, `${lane.view} resume asset after review`);
  if (after.sha256 !== assetHash || String(alpha.verification?.assetSha256 || '').toLowerCase() !== assetHash) {
    throw errorWithCode('CHARACTER_STAGE3_ASSET_CHANGED_DURING_REVIEW', `${lane.view} resume asset changed or alpha scan is unbound.`);
  }
  if (!alpha.accepted || !gate.accepted) {
    await emit(state, dependencies, 'lane.resume_rejected', {
      view: lane.view, alphaAccepted: alpha.accepted, criticAccepted: gate.accepted
    });
    return false;
  }
  lane.status = 'passed';
  lane.approvedAsset = { path: assetPath, sha256: assetHash, alpha: alpha.verification };
  lane.approvedReport = report;
  state.qualified.views[lane.view] = deepClone(lane.approvedAsset);
  await emit(state, dependencies, 'lane.resume_accepted', { view: lane.view, assetHash, score: gate.computedStageScore });
  return true;
}

async function runLane({ state, view, config, dependencies, forcedRepair, signal }) {
  const lane = state.lanes[view];
  const laneConfig = config.views?.[view] || {};
  if (lane.status === 'passed' && !forcedRepair) return lane;
  const hasPersistedLaneHistory = lane.operationCount > 0
    || lane.failureCount > 0
    || lane.rawCandidate
    || lane.attempts.length > 0;
  if (lane.status === 'pending'
    && !hasPersistedLaneHistory
    && await tryResumeLane({ state, lane, laneConfig, dependencies, signal })) return lane;
  lane.status = 'running';
  if (forcedRepair) lane.nextRepair = deepClone(forcedRepair);

  while (lane.failureCount < state.maxFailures) {
    throwIfAborted(signal);
    lane.operationCount += 1;
    const attemptNumber = lane.operationCount;
    const repair = lane.nextRepair || { kind: 'generate', source: 'initial' };
    if (!REPAIR_KINDS.includes(repair.kind)) {
      throw errorWithCode('CHARACTER_STAGE3_REPAIR_INVALID', `unsupported repair kind ${repair.kind}.`);
    }
    await assertFrozenInputsUnchanged(state.frozen, state.assetRoots);
    const context = laneContext(state, view, laneConfig);
    await emit(state, dependencies, 'lane.attempt_started', { view, attempt: attemptNumber, repair });
    try {
    let raw = lane.rawCandidate;
    if (!(repair.kind === 'alpha' && raw)) {
      // Joint repairs must start from the exact side asset that already passed
      // the per-view critic.  This is especially important after resume, where
      // a raw pre-Photoshop candidate may not exist.  The approved asset and
      // report remain installed until the replacement passes, so any failed
      // repair cleanly rolls back to the last known-good side.
      const approvedRepairBase = forcedRepair && view === 'side'
        ? lane.approvedAsset
        : null;
      const repairBase = approvedRepairBase || raw;
      const selectedOperation = repairBase && repair.kind !== 'generate' ? 'repair' : 'generate';
      const operation = selectedOperation === 'repair' ? dependencies.repairView : dependencies.generateView;
      if (typeof operation !== 'function') {
        throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', `${raw ? 'repairView' : 'generateView'} dependency is required.`);
      }
      const baseCandidate = repairBase ? deepClone(repairBase) : null;
      raw = await runInfrastructureOperation({
        state,
        dependencies,
        view,
        attempt: attemptNumber,
        phase: `comfy_${selectedOperation}`,
        signal,
        operation: async () => inspectLaneArtifact(
          state,
          view,
          await operation({
            ...context,
            attempt: attemptNumber,
            repair: deepClone(repair),
            baseCandidate,
            comfy: deepClone(state.comfy),
            signal
          }),
          'raw candidate',
          selectedOperation
        )
      });
      lane.rawCandidate = raw;
    }

    let preflightGate = null;
    if (view === 'back' && repair.kind !== 'alpha') {
      if (typeof dependencies.reviewBackPreflight !== 'function') {
        throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'reviewBackPreflight dependency is required for the back lane.');
      }
      const preflight = await runInfrastructureOperation({
        state,
        dependencies,
        view,
        attempt: attemptNumber,
        phase: 'critic_back_preflight',
        signal,
        operation: async () => {
          const reviewStartedAt = Date.now();
          const preflightReport = await dependencies.reviewBackPreflight({
            ...context, attempt: attemptNumber, candidate: deepClone(raw), signal
          });
          await assertReportFileBinding(preflightReport, state, 'back preflight', reviewStartedAt);
          assertReportContextBinding(preflightReport, state, 'back preflight report', 'back_preflight');
          assertReportBinding(preflightReport, raw.path, raw.sha256, 'back preflight report');
          const rawAfterPreflight = await inspectLocalPng(raw.path, state.assetRoots, 'back candidate after preflight');
          if (rawAfterPreflight.sha256 !== raw.sha256) {
            throw errorWithCode('CHARACTER_STAGE3_ASSET_CHANGED_DURING_REVIEW', 'back candidate changed during preflight review.');
          }
          return {
            report: preflightReport,
            gate: requireValidCriticProtocol(
              gateCriticReport(preflightReport, 'back_preflight', state.threshold),
              'back preflight'
            )
          };
        }
      });
      preflightGate = preflight.gate;
      if (!preflightGate.accepted) {
        const nextRepair = classifyRepair(preflightGate, view);
        const failed = failureRecord(view, attemptNumber, 'back_preflight', preflightGate, nextRepair, {
          rawCandidate: deepClone(raw)
        });
        lane.attempts.push(failed);
        lane.failureCount += 1;
        state.failed.push(deepClone(failed));
        lane.nextRepair = nextRepair;
        await emit(state, dependencies, 'lane.preflight_failed', failed);
        continue;
      }
    }

    if (typeof dependencies.runPhotoshopCutout !== 'function' || typeof dependencies.verifyAlpha !== 'function') {
      throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'Photoshop cutout and alpha verification dependencies are required.');
    }
    const finalAsset = await runInfrastructureOperation({
      state,
      dependencies,
      view,
      attempt: attemptNumber,
      phase: 'photoshop_cutout',
      signal,
      operation: async () => inspectPhotoshopArtifact(
        state,
        view,
        await dependencies.runPhotoshopCutout({
          ...context,
          attempt: attemptNumber,
          candidate: deepClone(raw),
          repair: deepClone(repair),
          signal
        }),
        raw
      )
    });
    const alpha = await runInfrastructureOperation({
      state,
      dependencies,
      view,
      attempt: attemptNumber,
      phase: 'local_alpha_scan',
      signal,
      operation: async () => {
        const checked = evaluateAlphaVerification(await dependencies.verifyAlpha({
          ...context, asset: deepClone(finalAsset), attempt: attemptNumber, signal
        }));
        if (String(checked.verification?.assetSha256 || '').toLowerCase() !== finalAsset.sha256) {
          throw errorWithCode('CHARACTER_STAGE3_ALPHA_HASH_MISMATCH', `${view} alpha scan is not bound to the reviewed PNG.`);
        }
        return checked;
      }
    });
    if (!alpha.accepted) {
      const nextRepair = { kind: 'alpha', source: 'local_rgba_scan', targetViews: [view], instructions: [alpha.reason] };
      const failed = failureRecord(view, attemptNumber, 'alpha_verification', null, nextRepair, {
        rawCandidate: deepClone(raw), finalAsset: deepClone(finalAsset), alpha: alpha.verification
      });
      lane.attempts.push(failed);
      lane.failureCount += 1;
      state.failed.push(deepClone(failed));
      lane.nextRepair = nextRepair;
      await emit(state, dependencies, 'lane.alpha_failed', failed);
      continue;
    }

    if (typeof dependencies.reviewView !== 'function') {
      throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'reviewView dependency is required.');
    }
    const reviewed = await runInfrastructureOperation({
      state,
      dependencies,
      view,
      attempt: attemptNumber,
      phase: `critic_${VIEW_STAGES[view]}`,
      signal,
      operation: async () => {
        const reviewStartedAt = Date.now();
        const report = await dependencies.reviewView({
          ...context,
          attempt: attemptNumber,
          asset: deepClone(finalAsset),
          alpha: deepClone(alpha.verification),
          signal
        });
        await assertReportFileBinding(report, state, `${view} final`, reviewStartedAt);
        assertReportContextBinding(report, state, `${view} final report`, VIEW_STAGES[view]);
        assertReportBinding(report, finalAsset.path, finalAsset.sha256, `${view} final report`);
        const afterReview = await inspectLocalPng(finalAsset.path, state.assetRoots, `${view} asset after critic`);
        if (afterReview.sha256 !== finalAsset.sha256) {
          throw errorWithCode('CHARACTER_STAGE3_ASSET_CHANGED_DURING_REVIEW', `${view} PNG changed during critic review.`);
        }
        return {
          report,
          gate: requireValidCriticProtocol(
            gateCriticReport(report, VIEW_STAGES[view], state.threshold),
            `${view} final`
          )
        };
      }
    });
    const { report, gate } = reviewed;
    if (gate.accepted) {
      const passed = {
        view,
        attempt: attemptNumber,
        phase: 'final_review',
        computedScore: gate.computedStageScore,
        rawCandidate: deepClone(raw),
        finalAsset: { ...deepClone(finalAsset), alpha: alpha.verification },
        report: deepClone(report)
      };
      lane.attempts.push(passed);
      lane.status = 'passed';
      lane.approvedAsset = passed.finalAsset;
      lane.approvedReport = passed.report;
      lane.nextRepair = null;
      state.qualified.views[view] = deepClone(passed.finalAsset);
      await emit(state, dependencies, 'lane.passed', { view, attempt: attemptNumber, score: gate.computedStageScore });
      return lane;
    }

    const nextRepair = classifyRepair(gate, view);
    const failed = failureRecord(view, attemptNumber, 'final_review', gate, nextRepair, {
      rawCandidate: deepClone(raw), finalAsset: deepClone(finalAsset)
    });
    lane.attempts.push(failed);
    lane.failureCount += 1;
    state.failed.push(deepClone(failed));
    lane.nextRepair = nextRepair;
    await emit(state, dependencies, 'lane.final_review_failed', failed);
    } catch (error) {
      if (error?.code === 'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED'
        && state.status === 'human_takeover') {
        lane.status = 'human_takeover';
        return lane;
      }
      throw error;
    }
  }

  lane.status = 'human_takeover';
  state.status = 'human_takeover';
  state.humanTakeover = {
    code: 'CHARACTER_STAGE3_MAX_FAILURES',
    view,
    failures: lane.failureCount,
    operations: lane.operationCount,
    lastFailure: deepClone(lane.attempts.at(-1)),
    message: `${view} reached ${state.maxFailures} automatic failures; manual review is required.`
  };
  await emit(state, dependencies, 'human_takeover_required', state.humanTakeover);
  return lane;
}

function runContractPayload(config, state) {
  const legacyPayload = {
    caller: state.caller,
    threshold: state.threshold,
    approvedIdentitySha256: state.frozen.approvedIdentity.sha256,
    approvedFrontSha256: state.frozen.approvedFront.sha256,
    styleSha256: state.frozen.styleSha256,
    critic: deepClone(config.critic || {}),
    views: deepClone(config.views || {}),
    jointMetricOwners: deepClone(config.jointMetricOwners || {})
  };
  if (state.viewMode === VIEW_MODES.FRONT_SIDE_BACK) return legacyPayload;
  return {
    ...legacyPayload,
    viewMode: state.viewMode,
    activeViews: [...state.activeViews],
    jointStage: state.jointStage,
    views: Object.fromEntries(state.activeViews.map((view) => [view, deepClone(config.views?.[view] || {})])),
    jointMetricOwners: Object.fromEntries(Object.entries(config.jointMetricOwners || {}).map(([metric, owners]) => [
      metric,
      Array.isArray(owners) ? owners.filter((view) => state.activeViews.includes(view)) : []
    ]))
  };
}

function allowsFrontSideModeMigration({ state, previous, config }) {
  if (state.viewMode !== VIEW_MODES.FRONT_SIDE
    || persistedViewMode(previous) !== VIEW_MODES.FRONT_SIDE_BACK) return false;
  const legacyState = {
    ...state,
    viewMode: VIEW_MODES.FRONT_SIDE_BACK,
    activeViews: [...VIEW_MODE_PROFILES[VIEW_MODES.FRONT_SIDE_BACK].activeViews],
    jointStage: VIEW_MODE_PROFILES[VIEW_MODES.FRONT_SIDE_BACK].jointStage
  };
  const expectedLegacy = sha256Text(JSON.stringify(stableValue(runContractPayload(config, legacyState))));
  return previous.runContractSha256 === expectedLegacy;
}

async function restorePersistedState({ state, previous, dependencies, signal }) {
  if (!previous) return;
  const previousProfile = viewModeProfile(persistedViewMode(previous));
  const sameJointStage = previousProfile.jointStage === state.jointStage;
  state.failed = Array.isArray(previous.failed) ? deepClone(previous.failed) : [];
  state.infrastructureFailures = Array.isArray(previous.infrastructureFailures)
    ? deepClone(previous.infrastructureFailures)
    : [];
  state.infrastructureRetryCounts = previous.infrastructureRetryCounts
    && typeof previous.infrastructureRetryCounts === 'object'
    ? deepClone(previous.infrastructureRetryCounts)
    : {};
  state.timeline = Array.isArray(previous.timeline) ? deepClone(previous.timeline) : [];
  state.jointFailureCount = sameJointStage ? Math.max(0, Number(previous.jointFailureCount) || 0) : 0;
  state.jointReviewCount = sameJointStage ? Math.max(0, Number(previous.jointReviewCount) || 0) : 0;
  const previousTakeover = deepClone(previous.humanTakeover || null);
  const takeoverView = previousTakeover?.view;
  const takeoverStillActive = takeoverView === 'joint'
    ? sameJointStage
    : state.activeViews.includes(takeoverView);
  state.humanTakeover = takeoverStillActive ? previousTakeover : null;
  state.paused.previousHumanTakeover = takeoverStillActive ? null : previousTakeover;
  if (!sameJointStage && (previous.jointFailureCount || previous.jointReviewCount || previous.qualified?.joint)) {
    state.paused.previousJoint = {
      viewMode: previousProfile.viewMode,
      jointStage: previousProfile.jointStage,
      failureCount: Math.max(0, Number(previous.jointFailureCount) || 0),
      reviewCount: Math.max(0, Number(previous.jointReviewCount) || 0),
      qualified: deepClone(previous.qualified?.joint || null)
    };
  }
  for (const view of VIEWS) {
    const saved = previous.lanes?.[view] || {};
    const lane = state.lanes[view];
    lane.failureCount = Math.max(0, Number(saved.failureCount) || 0);
    lane.operationCount = Math.max(0, Number(saved.operationCount) || 0);
    lane.attempts = Array.isArray(saved.attempts) ? deepClone(saved.attempts) : [];
    lane.nextRepair = deepClone(saved.nextRepair || { kind: 'generate', source: 'restored_default' });
    if (!state.activeViews.includes(view)) {
      lane.status = 'paused';
      lane.rawCandidate = deepClone(saved.rawCandidate || null);
      lane.approvedAsset = deepClone(saved.approvedAsset || null);
      lane.approvedReport = deepClone(saved.approvedReport || null);
      lane.nextRepair = deepClone(saved.nextRepair || null);
      lane.pausedEvidenceRevalidated = false;
      continue;
    }
    if (saved.rawCandidate) {
      const restoredOperation = saved.rawCandidate.provenance?.operation;
      if (!['generate', 'repair'].includes(restoredOperation)) {
        throw errorWithCode('CHARACTER_STAGE3_RESTORE_PROVENANCE_INVALID', `${view} restored candidate has an invalid operation.`);
      }
      lane.rawCandidate = await inspectLaneArtifact(
        state,
        view,
        saved.rawCandidate,
        'restored raw candidate',
        restoredOperation
      );
    }
    if (saved.status === 'passed' && saved.approvedAsset && saved.approvedReport) {
      const inspected = await inspectLocalPng(saved.approvedAsset.path, state.assetRoots, `${view} restored approved asset`);
      if (inspected.sha256 !== saved.approvedAsset.sha256) {
        throw errorWithCode('CHARACTER_STAGE3_RESTORE_ASSET_CHANGED', `${view} approved asset changed since the persisted state.`);
      }
      const alpha = evaluateAlphaVerification(await dependencies.verifyAlpha({
        asset: { path: inspected.path, sha256: inspected.sha256 }, view, resume: true, signal
      }));
      if (!alpha.accepted || String(alpha.verification?.assetSha256 || '').toLowerCase() !== inspected.sha256) {
        throw errorWithCode('CHARACTER_STAGE3_RESTORE_ALPHA_INVALID', `${view} restored asset no longer passes local alpha verification.`);
      }
      await assertReportFileBinding(saved.approvedReport, state, `${view} restored`);
      assertReportContextBinding(saved.approvedReport, state, `${view} restored report`, VIEW_STAGES[view]);
      assertReportBinding(saved.approvedReport, inspected.path, inspected.sha256, `${view} restored report`);
      const gate = gateCriticReport(saved.approvedReport, VIEW_STAGES[view], state.threshold);
      if (!gate.accepted) {
        throw errorWithCode('CHARACTER_STAGE3_RESTORE_REPORT_INVALID', `${view} restored critic report no longer passes.`);
      }
      lane.status = 'passed';
      lane.approvedAsset = { ...deepClone(saved.approvedAsset), path: inspected.path, sha256: inspected.sha256 };
      lane.approvedReport = deepClone(saved.approvedReport);
      lane.nextRepair = null;
      state.qualified.views[view] = deepClone(lane.approvedAsset);
    }
  }
  if (sameJointStage && previous.qualified?.joint?.report
    && state.activeViews.every((view) => state.lanes[view].status === 'passed')) {
    const savedJoint = previous.qualified.joint;
    const report = savedJoint.report;
    await assertReportFileBinding(report, state, 'restored joint');
    assertReportContextBinding(report, state, 'restored joint report', state.jointStage);
    assertReportBinding(
      report,
      state.frozen.approvedFront.path,
      state.frozen.approvedFront.sha256,
      'restored joint front',
      'front'
    );
    for (const view of state.activeViews) {
      const asset = state.lanes[view].approvedAsset;
      assertReportBinding(report, asset.path, asset.sha256, `restored joint ${view}`, view);
    }
    const gate = requireValidCriticProtocol(
      gateCriticReport(report, state.jointStage, state.threshold),
      `restored ${state.jointStage}`
    );
    if (!gate.accepted) {
      throw errorWithCode('CHARACTER_STAGE3_RESTORE_REPORT_INVALID', 'restored joint critic report no longer passes.');
    }
    state.qualified.joint = deepClone(savedJoint);
  }
}

function jointRepairPlans(gate, config, activeViews = VIEWS) {
  const activeViewSet = new Set(activeViews);
  const plans = {};
  let blockedByFront = false;
  for (const failure of gate.hardFailures || []) {
    const views = failure.views || [];
    const mutableViews = views.filter((item) => activeViewSet.has(item));
    // The approved front is the immutable comparison baseline.  A consistency
    // failure commonly names both front and side, but that does not mean the
    // front master must be changed: repair the mutable side lane.  Escalate
    // only when the critic points at front without naming an active mutable
    // view that can absorb the repair.
    if (views.includes('front') && mutableViews.length === 0) blockedByFront = true;
    for (const view of mutableViews) {
      const repair = classifyRepair({ ...gate, hardFailures: [failure], metrics: [] }, view);
      if (!plans[view]) plans[view] = [];
      if (!plans[view].some((existing) => existing.kind === repair.kind)) plans[view].push(repair);
    }
  }
  if (!Object.keys(plans).length && !(gate.hardFailures || []).length) {
    const lowMetrics = (gate.metrics || []).filter((metric) => Number(metric.score) < gate.threshold);
    for (const metric of lowMetrics) {
      const configuredOwners = config.jointMetricOwners?.[metric.key];
      const owners = Array.isArray(configuredOwners) ? configuredOwners.filter((view) => activeViewSet.has(view)) : [];
      for (const view of owners) {
        const metricGate = { ...gate, hardFailures: [], metrics: [metric] };
        const repair = classifyRepair(metricGate, view);
        if (!plans[view]) plans[view] = [];
        if (!plans[view].some((existing) => existing.kind === repair.kind)) plans[view].push(repair);
      }
    }
  }
  return { blockedByFront, plans };
}

async function assertApprovedAssetsCurrent(state) {
  await assertFrozenInputsUnchanged(state.frozen, state.assetRoots);
  for (const view of state.activeViews) {
    const expected = state.lanes[view].approvedAsset;
    if (!expected) {
      throw errorWithCode('CHARACTER_STAGE3_APPROVED_ASSET_MISSING', `${view} has no approved asset for ${state.viewMode}.`);
    }
    const current = await inspectLocalPng(expected.path, state.assetRoots, `${view} approved asset`);
    if (current.sha256 !== expected.sha256) {
      throw errorWithCode('CHARACTER_STAGE3_APPROVED_ASSET_CHANGED', `${view} approved asset changed after its critic gate.`);
    }
  }
}

async function runJointGate({ state, config, dependencies, signal }) {
  while (state.jointFailureCount < state.maxFailures) {
    throwIfAborted(signal);
    state.jointReviewCount += 1;
    const jointAttempt = state.jointReviewCount;
    await assertApprovedAssetsCurrent(state);
    const assets = Object.fromEntries(state.activeViews.map((view) => [view, deepClone(state.lanes[view].approvedAsset)]));
    if (typeof dependencies.reviewJoint !== 'function') {
      throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'reviewJoint dependency is required.');
    }
    let reviewed;
    try {
      reviewed = await runInfrastructureOperation({
        state,
        dependencies,
        view: 'joint',
        attempt: jointAttempt,
        phase: `critic_${state.jointStage}`,
        signal,
        operation: async () => {
          const reviewStartedAt = Date.now();
          const report = await dependencies.reviewJoint({
            taskId: state.taskId,
            caller: state.caller,
            viewMode: state.viewMode,
            activeViews: [...state.activeViews],
            jointStage: state.jointStage,
            attempt: jointAttempt,
            approvedFront: deepClone(state.frozen.approvedFront),
            style: deepClone(state.frozen.style),
            assets,
            signal
          });
          await assertReportFileBinding(report, state, 'joint', reviewStartedAt);
          assertReportContextBinding(report, state, 'joint report', state.jointStage);
          assertReportBinding(report, state.frozen.approvedFront.path, state.frozen.approvedFront.sha256, 'joint front', 'front');
          for (const view of state.activeViews) {
            assertReportBinding(report, assets[view].path, assets[view].sha256, `joint ${view}`, view);
          }
          await assertApprovedAssetsCurrent(state);
          return {
            report,
            gate: requireValidCriticProtocol(
              gateCriticReport(report, state.jointStage, state.threshold),
              `${state.viewMode} joint`
            )
          };
        }
      });
    } catch (error) {
      if (error?.code === 'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED'
        && state.status === 'human_takeover') return null;
      throw error;
    }
    const { report, gate } = reviewed;
    if (gate.accepted) {
      state.qualified.joint = { attempt: jointAttempt, computedScore: gate.computedStageScore, report: deepClone(report) };
      await emit(state, dependencies, 'joint.passed', { attempt: jointAttempt, score: gate.computedStageScore });
      return report;
    }

    state.jointFailureCount += 1;
    const target = jointRepairPlans(gate, config, state.activeViews);
    const summaryRepair = classifyRepair(gate);
    const failed = failureRecord('joint', jointAttempt, state.jointStage, gate, summaryRepair, {
      viewMode: state.viewMode,
      jointStage: state.jointStage,
      perViewRepairs: deepClone(target.plans), blockedByImmutableFront: target.blockedByFront
    });
    state.failed.push(deepClone(failed));
    await emit(state, dependencies, 'joint.failed', failed);
    if (target.blockedByFront || state.jointFailureCount >= state.maxFailures || !Object.keys(target.plans).length) break;
    let repairedAny = false;
    for (const [view, repairs] of Object.entries(target.plans)) {
      const lane = state.lanes[view];
      if (lane.failureCount >= state.maxFailures) continue;
      for (const repair of repairs) {
        // Keep the last individually approved asset/report as an immutable
        // rollback point while a joint-gate repair is in flight.  runLane uses
        // this approved side as the repair base when available and replaces it
        // atomically only after the repaired candidate passes its own gate.
        lane.status = 'running';
        await runLane({ state, view, config, dependencies, forcedRepair: { ...repair, targetViews: [view] }, signal });
        if (state.status === 'human_takeover') return null;
        repairedAny = true;
      }
    }
    if (!repairedAny) break;
  }
  state.status = 'human_takeover';
  state.humanTakeover = {
    code: 'CHARACTER_STAGE3_JOINT_GATE_FAILED',
    view: 'joint',
    failures: state.jointFailureCount,
    reviews: state.jointReviewCount,
    lastFailure: deepClone(state.failed.filter((item) => item.view === 'joint').at(-1)),
    jointStage: state.jointStage,
    viewMode: state.viewMode,
    message: `The ${state.jointStage} gate still fails or requires changing the immutable front master; manual takeover is required.`
  };
  await emit(state, dependencies, 'human_takeover_required', state.humanTakeover);
  return null;
}

function buildDryRunPlan(config = {}) {
  assertCharacterOwner(config.caller);
  const profile = viewModeProfile(config.viewMode);
  const frontSideOnly = profile.viewMode === VIEW_MODES.FRONT_SIDE;
  return {
    dryRun: true,
    taskId: config.taskId || 'character-stage3',
    owner: CHARACTER_AGENT_KEY,
    viewMode: profile.viewMode,
    activeViews: [...profile.activeViews],
    jointStage: profile.jointStage,
    threshold: Math.max(1, Math.min(100, Math.round(Number(config.threshold) || STAGE3_THRESHOLD))),
    maxAttemptsPerTask: STAGE3_MAX_ATTEMPTS,
    dispatchableAfterApproval: false,
    frozenInputs: [
      'approved identity/front/style SHA-256',
      'critic profile/model/key fingerprint and prompt/helper code SHA-256',
      'ComfyUI base URL, exact model bytes and selected node-schema fingerprint',
      frontSideOnly ? 'side-source SHA-256; back-pose is paused and excluded' : 'side-source and back-pose SHA-256'
    ],
    lanes: {
      side: { isolatedFrom: 'back outputs', stages: ['generate/resume', 'Photoshop cutout', 'local alpha scan', 'side critic'] },
      back: frontSideOnly
        ? { status: 'paused', isolatedFrom: 'side outputs', stages: [] }
        : { status: 'pending', isolatedFrom: 'side outputs', stages: ['generate/repair', 'back preflight critic', 'Photoshop cutout', 'local alpha scan', 'back final critic'] }
    },
    repairRouting: frontSideOnly
      ? ['side regenerate', 'color', 'alpha', 'pose/regenerate']
      : ['boot-local-inpaint', 'belt', 'hem', 'hair', 'color', 'alpha', 'pose/regenerate'],
    terminalStages: [`${profile.jointStage} critic`, 'read-only approved bundle registration'],
    persistence: 'hash-bound transition ledger with restart-safe resume',
    infrastructurePolicy: 'retry the same operation/candidate three times without consuming quality failures',
    humanTakeover: 'after three quality failures for the same lane/joint task or three infrastructure retries for one phase'
  };
}

async function runCharacterStage3ProductionUnlocked({ config, dependencies, signal }) {
  assertCharacterOwner(config?.caller);
  const profile = viewModeProfile(config?.viewMode);
  if (signal?.aborted) throw Object.assign(new Error('Stage-3 run aborted.'), { name: 'AbortError' });
  const requiredDependencies = [
    'detectComfy',
    'generateView',
    'repairView',
    'runPhotoshopCutout',
    'verifyAlpha',
    'reviewView',
    'reviewJoint',
    'registerApprovedBundle',
    'loadAttemptLedger',
    'onTransition'
  ];
  if (profile.activeViews.includes('back')) requiredDependencies.push('reviewBackPreflight');
  for (const name of requiredDependencies) {
    if (typeof dependencies?.[name] !== 'function') {
      throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', `${name} dependency is required before production may start.`);
    }
  }
  const ledger = await dependencies.loadAttemptLedger(config.taskId);
  const state = {
    schemaVersion: 2,
    taskId: config.taskId || `character-stage3-${Date.now()}`,
    caller: config.caller,
    viewMode: profile.viewMode,
    activeViews: [...profile.activeViews],
    jointStage: profile.jointStage,
    status: 'starting',
    threshold: Math.max(1, Math.min(100, Math.round(Number(config.threshold) || STAGE3_THRESHOLD))),
    maxFailures: STAGE3_MAX_ATTEMPTS,
    dispatchable: false,
    assetRoots: await canonicalRoots(config.assetRoots, 'stage-3 assets'),
    evidenceRoots: await canonicalRoots(config.evidenceRoots, 'stage-3 evidence'),
    frozen: null,
    critic: deepFreeze(deepClone(config.critic || {})),
    frontReport: null,
    comfy: null,
    lanes: { side: newLane('side'), back: newLane('back') },
    jointFailureCount: 0,
    jointReviewCount: 0,
    qualified: { views: {}, joint: null, registry: null },
    failed: [],
    infrastructureFailures: [],
    infrastructureRetryCounts: {},
    humanTakeover: null,
    paused: {
      views: VIEWS.filter((view) => !profile.activeViews.includes(view)),
      previousHumanTakeover: null,
      previousJoint: null
    },
    timeline: []
  };
  for (const view of state.paused.views) {
    state.lanes[view].status = 'paused';
    state.lanes[view].nextRepair = null;
  }
  if (typeof state.critic.model !== 'string' || !state.critic.model.trim()
    || typeof state.critic.promptVersion !== 'string' || !state.critic.promptVersion.trim()
    || typeof state.critic.profileId !== 'string' || !state.critic.profileId.trim()
    || !/^[a-f0-9]{64}$/i.test(String(state.critic.bindingSha256 || ''))) {
    throw errorWithCode(
      'CHARACTER_STAGE3_CRITIC_METADATA_REQUIRED',
      'critic model and promptVersion must be frozen before production starts.'
    );
  }
  state.frozen = await freezeInputs({ ...config, assetRoots: state.assetRoots });
  state.runContractSha256 = sha256Text(JSON.stringify(stableValue(runContractPayload(config, state))));
  const previous = ledger?.previousState;
  if (previous && (previous.taskId !== state.taskId || previous.caller !== state.caller)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_LEDGER_IDENTITY_MISMATCH',
      'the persisted state belongs to a different task or Agent owner.'
    );
  }
  const modeMigration = previous && previous.runContractSha256 !== state.runContractSha256
    && allowsFrontSideModeMigration({ state, previous, config });
  if (previous && previous.runContractSha256 !== state.runContractSha256 && !modeMigration) {
    throw errorWithCode(
      'CHARACTER_STAGE3_RUN_CONTRACT_CHANGED',
      'the persisted taskId is bound to different identity/front/style/model settings; use a new taskId or request manual takeover.'
    );
  }
  if (modeMigration) {
    state.modeTransition = {
      from: persistedViewMode(previous),
      to: state.viewMode,
      previousRunContractSha256: previous.runContractSha256,
      currentRunContractSha256: state.runContractSha256,
      backLanePolicy: 'paused_preserve_history_no_dependency_calls'
    };
  }
  if (typeof dependencies.prepareFrontReport === 'function') {
    await dependencies.prepareFrontReport({
      approvedFront: deepClone(state.frozen.approvedFront),
      reportPath: config.frontReportPath,
      signal
    });
  }
  state.frontReport = await loadReportReference(config.frontReportPath, state.evidenceRoots);
  await assertReportFileBinding(state.frontReport, state, 'front');
  assertReportContextBinding(state.frontReport, state, 'front report', 'front_full_body');
  await assertFrontReportBinding(state.frontReport, state);
  const frontGate = gateCriticReport(state.frontReport, 'front_full_body', state.threshold);
  if (!frontGate.accepted) {
    throw errorWithCode(
      'CHARACTER_STAGE3_FRONT_GATE_INVALID',
      `approved front report does not pass the configured ${state.threshold}-point gate.`,
      frontGate
    );
  }
  if (previous?.status === 'approved' && persistedViewMode(previous) === state.viewMode) {
    if (typeof dependencies.loadApprovedRegistry !== 'function') {
      throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'approved-state resume requires loadApprovedRegistry.');
    }
    const registry = await dependencies.loadApprovedRegistry({
      viewMode: state.viewMode,
      activeViews: [...state.activeViews],
      jointStage: state.jointStage,
      signal
    });
    const registryRecord = registry?.record || registry;
    const tool = registryRecord?.tool || registry;
    if (!approvalCompleteForMode(state.viewMode, tool)
      || tool?.id !== profile.toolId
      || tool.dispatchable !== false) {
      throw errorWithCode('CHARACTER_STAGE3_REGISTRY_INVALID', 'persisted approved registry no longer validates.');
    }
    const registryAssets = readApprovedAssetsForMode(state.viewMode, tool);
    const expectedAssets = {
      front: previous.frozen?.approvedFront,
      ...Object.fromEntries(state.activeViews.map((view) => [view, previous.lanes?.[view]?.approvedAsset]))
    };
    for (const [view, expected] of Object.entries(expectedAssets)) {
      if (!expected || String(registryAssets[view]?.sha256 || '').toLowerCase() !== String(expected.sha256 || '').toLowerCase()) {
        throw errorWithCode('CHARACTER_STAGE3_REGISTRY_HASH_MISMATCH', `approved-state registry ${view} differs from the persisted gate.`);
      }
    }
    const expectedReports = {
      front: previous.frontReport,
      ...Object.fromEntries(state.activeViews.map((view) => [view, previous.lanes?.[view]?.approvedReport])),
      joint: previous.qualified?.joint?.report
    };
    for (const [key, report] of Object.entries(expectedReports)) {
      const evidence = registryRecord?.evidence?.reportFiles?.[key];
      if (!report?._fileBinding
        || String(evidence?.sha256 || '').toLowerCase() !== String(report._fileBinding.sha256 || '').toLowerCase()) {
        throw errorWithCode('CHARACTER_STAGE3_REGISTRY_REPORT_MISMATCH', `approved-state registry ${key} evidence changed.`);
      }
    }
    const restored = deepClone(previous);
    restored.schemaVersion = 2;
    restored.viewMode = state.viewMode;
    restored.activeViews = [...state.activeViews];
    restored.jointStage = state.jointStage;
    restored.paused ||= { views: [], previousHumanTakeover: null, previousJoint: null };
    restored.status = 'approved';
    restored.dispatchable = false;
    restored.qualified.registry = deepClone(registry);
    return restored;
  }
  if (typeof dependencies.detectComfy !== 'function') {
    throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'detectComfy dependency is required.');
  }
  state.comfy = await dependencies.detectComfy({ config: deepClone(config.comfy || {}), signal });
  if (!state.comfy?.ready) {
    throw errorWithCode('CHARACTER_STAGE3_COMFY_NOT_READY', 'ComfyUI detection did not return ready=true.');
  }
  if (previous?.comfy?.inventoryFingerprint
    && persistedViewMode(previous) === state.viewMode
    && previous.comfy.inventoryFingerprint !== state.comfy.inventoryFingerprint) {
    throw errorWithCode(
      'CHARACTER_STAGE3_TOOLCHAIN_CHANGED',
      'ComfyUI inventory changed during an unfinished task; automatic continuation is blocked for reproducibility.'
    );
  }
  await restorePersistedState({ state, previous, dependencies, signal });
  for (const view of state.activeViews) {
    if (state.lanes[view].failureCount >= state.maxFailures) {
      state.status = 'human_takeover';
      state.lanes[view].status = 'human_takeover';
      state.humanTakeover = {
        code: 'CHARACTER_STAGE3_PERSISTED_FAILURE_LIMIT',
        view,
        failures: state.lanes[view].failureCount,
        message: 'Persisted task ledger already reached the automatic failure limit.'
      };
      await emit(state, dependencies, 'human_takeover_required', state.humanTakeover);
      return deepClone(state);
    }
  }
  if (state.jointFailureCount >= state.maxFailures) {
    state.status = 'human_takeover';
    state.humanTakeover = {
      code: 'CHARACTER_STAGE3_PERSISTED_JOINT_FAILURE_LIMIT',
      view: 'joint',
      viewMode: state.viewMode,
      jointStage: state.jointStage,
      failures: state.jointFailureCount,
      message: 'Persisted joint gate already reached the automatic failure limit.'
    };
    await emit(state, dependencies, 'human_takeover_required', state.humanTakeover);
    return deepClone(state);
  }
  await emit(state, dependencies, previous ? 'state.resumed' : 'inputs.frozen', {
    identitySha256: state.frozen.approvedIdentity.sha256,
    frontSha256: state.frozen.approvedFront.sha256,
    styleSha256: state.frozen.styleSha256,
    runContractSha256: state.runContractSha256,
    viewMode: state.viewMode,
    jointStage: state.jointStage
  });
  await emit(state, dependencies, 'comfy.detected', {
    baseUrl: state.comfy.baseUrl, inventoryFingerprint: state.comfy.inventoryFingerprint
  });

  for (const view of state.activeViews) {
    await runLane({ state, view, config, dependencies, signal });
    if (state.status === 'human_takeover') return deepClone(state);
  }
  const jointReport = state.qualified.joint?.report
    || await runJointGate({ state, config, dependencies, signal });
  if (!jointReport || state.status === 'human_takeover') return deepClone(state);

  if (typeof dependencies.registerApprovedBundle !== 'function') {
    throw errorWithCode('CHARACTER_STAGE3_DEPENDENCY_MISSING', 'registerApprovedBundle dependency is required.');
  }
  const gatedReports = {
    front: state.frontReport,
    ...Object.fromEntries(state.activeViews.map((view) => [view, state.lanes[view].approvedReport])),
    joint: jointReport
  };
  const gatedAssets = {
    front: deepClone(state.frozen.approvedFront),
    ...Object.fromEntries(state.activeViews.map((view) => [view, deepClone(state.lanes[view].approvedAsset)]))
  };
  await assertApprovedAssetsCurrent(state);
  for (const [key, report] of Object.entries(gatedReports)) {
    await assertReportFileBinding(report, state, `${key} registration evidence`);
  }
  const registry = await dependencies.registerApprovedBundle({
    taskId: state.taskId,
    caller: state.caller,
    viewMode: state.viewMode,
    activeViews: [...state.activeViews],
    jointStage: state.jointStage,
    dispatchable: false,
    assets: gatedAssets,
    reports: deepClone(gatedReports),
    threshold: state.threshold
    ,signal
  });
  const registryRecord = registry?.record || registry;
  const registeredTool = registryRecord?.tool || registry;
  await assertApprovedAssetsCurrent(state);
  if (registeredTool?.id !== profile.toolId
    || registeredTool?.status !== 'approved'
    || registeredTool?.approval?.complete !== true
    || registeredTool?.dispatchable !== false
    || !approvalCompleteForMode(state.viewMode, registeredTool)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_REGISTRY_INVALID',
      'registry did not return a complete, hash-bound, read-only stage-3 tool.'
    );
  }
  const registeredAssets = readApprovedAssetsForMode(state.viewMode, registeredTool);
  for (const [view, expected] of Object.entries(gatedAssets)) {
    if (String(registeredAssets[view]?.sha256 || '').toLowerCase() !== expected.sha256) {
      throw errorWithCode('CHARACTER_STAGE3_REGISTRY_HASH_MISMATCH', `registry ${view} hash differs from the gated asset.`);
    }
  }
  for (const [key, report] of Object.entries(gatedReports)) {
    const registeredEvidence = registryRecord?.evidence?.reportFiles?.[key];
    if (path.resolve(registeredEvidence?.path || '') !== path.resolve(report?._fileBinding?.path || '')
      || String(registeredEvidence?.sha256 || '').toLowerCase() !== String(report?._fileBinding?.sha256 || '').toLowerCase()) {
      throw errorWithCode(
        'CHARACTER_STAGE3_REGISTRY_REPORT_MISMATCH',
        `registry ${key} evidence differs from the report that passed the gate.`
      );
    }
  }
  state.qualified.registry = deepClone(registry);
  state.status = 'approved';
  state.dispatchable = false;
  await emit(state, dependencies, 'stage3.approved_readonly', {
    dispatchable: false,
    viewMode: state.viewMode,
    jointStage: state.jointStage
  });
  return deepClone(state);
}

async function runCharacterStage3Production(args) {
  const { config, dependencies } = args;
  assertCharacterOwner(config?.caller);
  if (typeof dependencies?.acquireTaskLock !== 'function' || typeof dependencies?.releaseTaskLock !== 'function') {
    throw errorWithCode('CHARACTER_STAGE3_TASK_LOCK_REQUIRED', 'production execution requires a persistent per-task lock.');
  }
  const lock = await dependencies.acquireTaskLock(config.taskId);
  try {
    return await runCharacterStage3ProductionUnlocked(args);
  } finally {
    await dependencies.releaseTaskLock(lock);
  }
}

module.exports = {
  REPAIR_KINDS,
  STAGE3_MAX_ATTEMPTS,
  STAGE3_THRESHOLD,
  VIEW_MODES,
  VIEW_MODE_PROFILES,
  VIEW_STAGES,
  assertCharacterOwner,
  assertFrozenInputsUnchanged,
  assertLaneArtifact,
  buildDryRunPlan,
  classifyRepair,
  evaluateAlphaVerification,
  freezeInputs,
  gateCriticReport,
  runCharacterStage3Production
};

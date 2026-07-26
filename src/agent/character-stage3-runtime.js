const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {
  APPROVED_FRONT_FULL_BODY_IMAGE,
  APPROVED_IDENTITY_IMAGE,
  CHARACTER_TOOL_IDS,
  buildCharacterBackBootRepairWorkflow,
  buildCharacterBackRepairWorkflow,
  buildCharacterBackStageWorkflow,
  buildCharacterSideHairRepairWorkflow,
  buildCharacterSideStageWorkflow,
  characterToolManifest
} = require('../comfy/character-tools');
const { detectLocalComfy, discoverComfy, queueAndWait } = require('../comfy/client');
const {
  buildApprovedStage3Registry,
  buildApprovedFrontSideRegistry,
  loadApprovedStage3Registry,
  loadApprovedFrontSideRegistry,
  persistApprovedFrontSideRegistry,
  persistApprovedStage3Registry
} = require('../comfy/stage3-registry');
const {
  DEFAULT_STAGING_ROOT,
  createPhotoshopRunner,
  runAllowlistedElectronHelper
} = require('../comfy/photoshop-runner');
const { logEvent } = require('../system-log');
const { WORKSPACE_PATHS } = require('../workspace');

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_COMFY_ROOT = 'E:\\ComfyUI';
const DEFAULT_PHOTOSHOP = 'D:\\PS\\Adobe Photoshop 2023\\Photoshop.exe';
const STAGE3_VIEW_MODES = Object.freeze({
  FRONT_SIDE: 'front_side_v1',
  FRONT_SIDE_BACK: 'front_side_back_v1'
});
const STAGE3_VIEW_MODE_VALUES = Object.freeze(Object.values(STAGE3_VIEW_MODES));
const CRITIC_HELPER_SCRIPTS = Object.freeze({
  front_full_body: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage2-final.js'),
  side_full_body: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage3-side.js'),
  back_preflight: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage3-back-preflight.js'),
  back_full_body: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage3-back-final.js'),
  front_side_joint: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage3-front-side-joint.js'),
  turnaround_joint: path.join(PROJECT_ROOT, 'tests', 'live-review-character-stage3-joint.js')
});
const CRITIC_QUALITY_SCRIPT = path.join(PROJECT_ROOT, 'src', 'agent', 'character-stage-quality.js');

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function fileHashSync(filePath) {
  const hash = crypto.createHash('sha256');
  const descriptor = fs.openSync(path.resolve(filePath), 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead;
    do {
      bytesRead = fs.readSync(descriptor, buffer, 0, buffer.length, null);
      if (bytesRead) hash.update(buffer.subarray(0, bytesRead));
    } while (bytesRead);
  } finally {
    fs.closeSync(descriptor);
  }
  return hash.digest('hex');
}

async function fileHash(filePath) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(path.resolve(filePath));
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

async function pngDimensions(filePath) {
  const handle = await fsp.open(path.resolve(filePath), 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (bytesRead !== header.length || !header.subarray(0, 8).equals(signature)
      || header.subarray(12, 16).toString('ascii') !== 'IHDR') {
      throw new Error(`CHARACTER_STAGE3_PNG_HEADER_INVALID: ${filePath}`);
    }
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
  } finally {
    await handle.close();
  }
}

function pathWithin(filePath, rootPath) {
  const relative = path.relative(path.resolve(rootPath), path.resolve(filePath));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function samePath(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function requirePathWithin(filePath, roots, code) {
  const resolved = path.resolve(filePath);
  if (!roots.some((root) => pathWithin(resolved, root))) {
    const error = new Error(`${code}: path is outside the configured local roots: ${resolved}`);
    error.code = code;
    throw error;
  }
  return resolved;
}

async function safeWritePath(filePath, rootPath, code) {
  const root = path.resolve(rootPath);
  const destination = requirePathWithin(filePath, [root], code);
  await fsp.mkdir(root, { recursive: true });
  const rootStat = await fsp.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || !samePath(await fsp.realpath(root), root)) {
    throw new Error(`${code}: write root must be a real, non-linked directory: ${root}`);
  }
  const relativeParent = path.relative(root, path.dirname(destination));
  let current = root;
  for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
    const next = path.join(current, segment);
    try {
      const stat = await fsp.lstat(next);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error(`${code}: linked or non-directory parent rejected: ${next}`);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await fsp.mkdir(next);
    }
    const realNext = await fsp.realpath(next);
    if (!pathWithin(realNext, root) || !samePath(realNext, next)) {
      throw new Error(`${code}: parent resolves outside the write root: ${next}`);
    }
    current = next;
  }
  try {
    const stat = await fsp.lstat(destination);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`${code}: existing destination must be a regular non-linked file: ${destination}`);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return destination;
}

function safeSegment(value) {
  const raw = String(value || 'stage3');
  const segment = raw.replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'stage3';
  // Sanitisation alone is not injective (for example "a/b" and "a:b").  The
  // digest suffix makes every task-owned path stable without letting task text
  // escape into a shell command or filesystem traversal.
  return `${segment}-${sha256(Buffer.from(raw, 'utf8')).slice(0, 12)}`;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function stableFingerprint(value) {
  return sha256(Buffer.from(JSON.stringify(stableValue(value)), 'utf8'));
}

function criticPromptVersionSync() {
  const helperHashes = Object.fromEntries(Object.entries(CRITIC_HELPER_SCRIPTS)
    .map(([stage, filePath]) => [stage, fileHashSync(filePath)]));
  return `sha256:${stableFingerprint({
    helpers: helperHashes,
    quality: fileHashSync(CRITIC_QUALITY_SCRIPT)
  })}`;
}

function defaultCriticContract() {
  const promptVersion = criticPromptVersionSync();
  try {
    const settingsPaths = [
      path.join(WORKSPACE_PATHS.settings, 'settings.json'),
      path.join(process.env.APPDATA || '', 'desktop-agent', 'settings.json')
    ];
    const settingsPath = settingsPaths.find((candidate) => fs.existsSync(candidate));
    if (!settingsPath) throw new Error('settings file is unavailable');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, ''));
    const profileId = String(settings?.agentBindings?.critic || '');
    const profile = Array.isArray(settings?.apiProfiles)
      ? settings.apiProfiles.find((item) => String(item?.id || '') === profileId)
      : null;
    const model = String(profile?.model || '').trim();
    if (!profileId || !profile || !model || !String(profile.encryptedApiKey || '')) {
      throw new Error('critic profile is incomplete');
    }
    return {
      model,
      profileId,
      promptVersion,
      bindingSha256: stableFingerprint({
        id: profileId,
        apiBaseUrl: profile.apiBaseUrl || '',
        model,
        temperature: profile.temperature,
        encryptedApiKey: profile.encryptedApiKey
      })
    };
  } catch {
    // Main uses defaultConfig during module startup just to locate the default
    // registry. Keep startup available; execution will fail closed when the
    // exact Settings critic snapshot cannot be loaded.
    return { model: '', profileId: '', promptVersion, bindingSha256: '' };
  }
}

async function readJson(filePath) {
  return JSON.parse(await fsp.readFile(path.resolve(filePath), 'utf8'));
}

async function readFreshReport(filePath, startedAt) {
  const resolved = path.resolve(filePath);
  const stat = await fsp.lstat(resolved);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 2 || stat.size > 10 * 1024 * 1024
    || stat.mtimeMs < startedAt - 1_000) {
    throw new Error(`Critic report was not freshly written by this invocation: ${resolved}`);
  }
  const bytes = await fsp.readFile(resolved);
  const value = JSON.parse(bytes.toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Critic report root must be an object: ${resolved}`);
  }
  return {
    ...value,
    _fileBinding: { path: resolved, sha256: sha256(bytes), mtimeMs: stat.mtimeMs }
  };
}

function outputImagePath(comfyRoot, image) {
  if (!image?.filename) throw new Error('ComfyUI completed without an image filename.');
  const type = image.type === 'temp' ? 'temp' : 'output';
  const root = path.join(comfyRoot, type);
  return requirePathWithin(path.join(root, image.subfolder || '', image.filename), [root], 'CHARACTER_STAGE3_COMFY_PATH_INVALID');
}

function normalizeStage3ViewMode(value) {
  const normalized = String(value || STAGE3_VIEW_MODES.FRONT_SIDE).trim();
  if (!STAGE3_VIEW_MODE_VALUES.includes(normalized)) {
    throw new Error(`CHARACTER_STAGE3_VIEW_MODE_INVALID: expected ${STAGE3_VIEW_MODE_VALUES.join(' or ')}, got ${normalized || 'empty'}.`);
  }
  return normalized;
}

function stage3ViewModeContract(value) {
  const viewMode = normalizeStage3ViewMode(value);
  if (viewMode === STAGE3_VIEW_MODES.FRONT_SIDE) {
    return Object.freeze({
      viewMode,
      generatedViews: Object.freeze(['side']),
      assetViews: Object.freeze(['front', 'side']),
      reportKeys: Object.freeze(['front', 'side', 'joint']),
      jointStage: 'front_side_joint',
      toolId: CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE
    });
  }
  return Object.freeze({
    viewMode,
    generatedViews: Object.freeze(['side', 'back']),
    assetViews: Object.freeze(['front', 'side', 'back']),
    reportKeys: Object.freeze(['front', 'side', 'back', 'joint']),
    jointStage: 'turnaround_joint',
    toolId: CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND
  });
}

function defaultConfig(overrides = {}) {
  const viewMode = normalizeStage3ViewMode(overrides.viewMode);
  const modeContract = stage3ViewModeContract(viewMode);
  const comfyRoot = path.resolve(overrides.comfyRoot || DEFAULT_COMFY_ROOT);
  const logRoot = path.resolve(overrides.logRoot || path.join(PROJECT_ROOT, 'logs'));
  const taskId = overrides.taskId || (viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
    ? 'character-front-side-v1'
    : 'character-stage3-v1');
  const taskSegment = safeSegment(taskId);
  const taskRoot = path.join(logRoot, 'character-stage3', 'tasks', taskSegment);
  const reportRoot = path.join(taskRoot, 'reports');
  const photoshopRoot = path.join(comfyRoot, 'output', 'DesktopAgent', 'Photoshop', taskSegment);
  const approvedSidePath = path.join(comfyRoot, 'input', `character_side_full_body_approved_${taskSegment}.png`);
  const approvedBackPath = path.join(comfyRoot, 'input', `character_back_full_body_approved_${taskSegment}.png`);
  const approvedIdentityPath = path.resolve(overrides.approvedIdentityPath
    || path.join(comfyRoot, 'input', APPROVED_IDENTITY_IMAGE));
  const approvedFrontPath = path.resolve(overrides.approvedFrontPath
    || path.join(comfyRoot, 'input', APPROVED_FRONT_FULL_BODY_IMAGE));
  const frontReportPath = path.join(reportRoot, 'front-review.json');
  const sideReportPath = path.join(reportRoot, 'side-review.json');
  const backReportPath = path.join(reportRoot, 'back-review.json');
  const jointReportPath = path.join(reportRoot, viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
    ? 'front-side-joint-review.json'
    : 'joint-review.json');
  const reportArchiveRoot = path.join(taskRoot, 'report-archive');
  const registryPath = path.join(taskRoot, viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
    ? 'approved-registry-front-side.json'
    : 'approved-registry.json');
  const statePath = path.join(taskRoot, 'production-state.json');
  const photoshopArchiveRoot = photoshopRoot;
  const criticContract = defaultCriticContract();
  const base = {
    caller: 'character',
    taskId,
    viewMode,
    activeViews: [...modeContract.generatedViews],
    jointStage: modeContract.jointStage,
    logRoot,
    threshold: 85,
    comfyRoot,
    taskRoot,
    reportRoot,
    photoshopArchiveRoot,
    photoshopPath: DEFAULT_PHOTOSHOP,
    approvedIdentityPath,
    approvedFrontPath,
    approvedSidePath,
    approvedBackPath,
    frontReportPath,
    sideReportPath,
    backReportPath,
    jointReportPath,
    reportArchiveRoot,
    registryPath,
    statePath,
    assetRoots: [path.join(comfyRoot, 'input'), path.join(comfyRoot, 'output')],
    evidenceRoots: [logRoot, path.join(PROJECT_ROOT, 'workflows'), path.join(PROJECT_ROOT, 'scripts')],
    jointMetricOwners: viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
      ? {
          front_side_style: ['side'],
          identity_consistency: ['side'],
          body_proportion_consistency: ['side'],
          wardrobe_consistency: ['side'],
          hair_silhouette_consistency: ['side']
        }
      : {
          front_side_back_style: ['back'],
          body_proportion_consistency: ['back'],
          wardrobe_consistency: ['back'],
          hair_silhouette_consistency: ['back']
        },
    style: {
      id: 'character-photoreal-manhua-v1',
      positive: 'photorealistic cinematic manhua production asset, neutral studio lighting, realistic fabric, consistent black wardrobe, full-body orthographic turnaround',
      negative: 'anime, cel shading, painterly, stylized proportions, costume change, belt, tailcoat, cape, asymmetric hem',
      immutable: true
    },
    critic: criticContract,
    comfy: { baseUrl: 'http://127.0.0.1:8000', timeoutMinutes: 20 },
    views: {
      side: {
        resume: null,
        sourceImage: 'character_turnaround_source.png',
        sourceCrop: { x: 1008, y: 0, width: 565, height: 941 },
        hairMaskImage: 'character_stage3_side_hair_mask.png',
        hairPlan: {
          checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
          steps: 30,
          cfg: 4.4,
          samplerName: 'dpmpp_2m_sde',
          scheduler: 'karras',
          seed: 14813071
        },
        hairPositivePrompt: [
          'repair only the approved male side-view hair inside the supplied mask',
          'short layered black hair matching the approved front reference',
          'controlled low-to-medium crown volume, crown follows the skull closely',
          'side-swept fringe lying close to the forehead in the same direction as the approved front',
          'compact occipital silhouette, preserve face ear neck collar body wardrobe pose and transparent canvas'
        ].join(', '),
        hairNegativePrompt: [
          'upright crown, puffy crown, bouffant, tall hair, balloon hair, spiky vertical hair',
          'fringe swept in the opposite direction, exposed forehead, long hair, hairstyle change',
          'face change, ear change, neck change, collar change, body change, wardrobe change, pose change'
        ].join(', ')
      },
      back: {
        resume: null,
        poseImage: 'male_back_pose.png',
        poseCrop: { x: 0, y: 0, width: 512, height: 896 },
        plan: {
          checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
          steps: 34,
          cfg: 4.5,
          samplerName: 'dpmpp_2m_sde',
          scheduler: 'karras',
          seed: 14813071
        },
        positivePrompt: 'strict 180 degree rear view of the approved adult male, slim build, messy layered short black hair, plain continuous unbelted black long coat with straight symmetric hem above the knees, dark straight trousers, black thick-sole combat boots, complete head-to-toe neutral standing pose, no face visible',
        negativePrompt: 'front view, three-quarter view, visible face, waist belt, sash, cinched waist, tailcoat, split tails, cape, trench belt, business suit, short jacket, long hair, female, cropped feet, anatomy error'
      }
    }
  };
  return {
    ...base,
    ...overrides,
    viewMode,
    activeViews: [...modeContract.generatedViews],
    jointStage: modeContract.jointStage,
    comfyRoot,
    logRoot,
    taskRoot,
    reportRoot,
    photoshopArchiveRoot,
    approvedIdentityPath,
    approvedFrontPath,
    approvedSidePath,
    approvedBackPath,
    frontReportPath,
    sideReportPath,
    backReportPath,
    jointReportPath,
    reportArchiveRoot,
    registryPath,
    statePath,
    comfy: { ...base.comfy, ...(overrides.comfy || {}) },
    critic: { ...base.critic, ...(overrides.critic || {}) },
    views: {
      side: {
        ...base.views.side,
        ...(overrides.views?.side || {}),
        // This is an allowlisted Photoshop-produced control artifact.  Keep
        // its Comfy input name fixed; detectComfy binds and freezes its bytes.
        hairMaskImage: base.views.side.hairMaskImage,
        resume: overrides.views?.side?.resume
          ? { ...overrides.views.side.resume }
          : null,
        hairPlan: { ...base.views.side.hairPlan, ...(overrides.views?.side?.hairPlan || {}) }
      },
      back: {
        ...base.views.back,
        ...(overrides.views?.back || {}),
        resume: overrides.views?.back?.resume
          ? { ...overrides.views.back.resume }
          : null,
        plan: { ...base.views.back.plan, ...(overrides.views?.back?.plan || {}) }
      }
    }
  };
}

function repairPrompt(repair) {
  const instructions = (repair.instructions || []).join(', ');
  const additions = {
    belt: 'replace only the waist area with smooth continuous unbelted black coat fabric, no strap, no buckle, no cinching',
    hem: 'straight symmetric coat hem, no tailcoat points, no split tails, preserve coat length above knees',
    hair: 'messy layered short black hair, textured crown and occipital silhouette, preserve neck and collar',
    color: 'match approved black coat color, realistic black fabric and neutral photorealistic lighting',
    boot: [
      'repair only both lower rear boots in strict 180-degree rear view',
      'matching men\'s matte black ankle-height military lace-up combat boots from the approved front crop',
      'distinct padded ankle-collar boundaries directly below straight trouser cuffs',
      'reinforced rear heel counters and back seams',
      'very thick continuous four-centimeter military lug rubber outsole visible as a separate horizontal slab',
      'outsole protrudes slightly beyond both sides of each boot upper',
      'flat tactical sole profile with no separate raised heel',
      'clear ground contact shadow, preserve upper legs coat anatomy and rear orientation'
    ].join(', '),
    pose: 'strict rear orthographic neutral pose, intact anatomy and complete limbs',
    regenerate: 'strictly regenerate the failed view while preserving approved identity, body and wardrobe anchors'
  };
  return [additions[repair.kind] || '', instructions].filter(Boolean).join(', ');
}

function modelBasename(value) {
  return path.basename(String(value || '').replace(/\\/g, '/')).toLowerCase();
}

function exactInventoryAsset(values, expectedName) {
  const expected = String(expectedName || '').toLowerCase();
  const expectedBase = modelBasename(expectedName);
  const matches = (Array.isArray(values) ? values : []).filter((value) => {
    const normalized = String(value).replace(/\\/g, '/').toLowerCase();
    return normalized === expected || modelBasename(value) === expectedBase;
  });
  return matches.length === 1 ? matches[0] : '';
}

function requestedSd15Checkpoint(checkpoints, requested) {
  const exact = exactInventoryAsset(checkpoints, requested);
  if (!exact) return '';
  const name = modelBasename(exact);
  // The stage-3 nodes and all three conditioning models below are SD 1.5.  Do
  // not accept an XL/Pony/Flux checkpoint merely because it is the first item
  // returned by ComfyUI.
  return /(?:realistic[_ .-]?vision|deliberate)/i.test(name)
    && !/(?:sdxl|\bxl\b|pony|flux)/i.test(name)
    ? exact : '';
}

function boundedPlan(plan, toolchain) {
  const steps = Number(plan?.steps);
  const cfg = Number(plan?.cfg);
  const seed = Number(plan?.seed);
  if (!Number.isInteger(steps) || steps < 28 || steps > 50) {
    throw new Error('CHARACTER_STAGE3_PLAN_INVALID: steps must be an integer from 28 through 50.');
  }
  if (!Number.isFinite(cfg) || cfg < 3 || cfg > 6) {
    throw new Error('CHARACTER_STAGE3_PLAN_INVALID: cfg must be between 3 and 6.');
  }
  if (!Number.isSafeInteger(seed) || seed < 0 || seed >= 2_147_483_647) {
    throw new Error('CHARACTER_STAGE3_PLAN_INVALID: seed must be a non-negative 32-bit-safe integer.');
  }
  return Object.freeze({
    checkpoint: toolchain.checkpoint,
    steps,
    cfg,
    samplerName: toolchain.samplerName,
    scheduler: toolchain.scheduler,
    seed
  });
}

function resolveSd15Toolchain(discovered, config) {
  const modeContract = stage3ViewModeContract(config?.viewMode);
  if (modeContract.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE) {
    const capabilities = discovered?.capabilities || {};
    const requestedPlan = config?.views?.side?.hairPlan || {};
    const requiredCheckpoint = 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors';
    const checkpoint = modelBasename(requestedPlan.checkpoint) === modelBasename(requiredCheckpoint)
      ? exactInventoryAsset(discovered?.checkpoints, requiredCheckpoint)
      : '';
    const ipAdapterModel = exactInventoryAsset(
      capabilities.ipAdapter?.models,
      'ip-adapter-plus_sd15.safetensors'
    );
    const clipVisionModel = exactInventoryAsset(
      capabilities.ipAdapter?.clipVisionModels,
      'CLIP-ViT-H.safetensors'
    );
    const samplerName = exactInventoryAsset(discovered?.samplers, requestedPlan.samplerName);
    const scheduler = exactInventoryAsset(discovered?.schedulers, requestedPlan.scheduler);
    const missing = [
      ...(!discovered?.readyForCoreWorkflow ? ['core_nodes'] : []),
      ...(!capabilities.ipAdapter?.available ? ['ip_adapter_nodes'] : []),
      ...(!checkpoint ? [`checkpoint:${requestedPlan.checkpoint || 'missing'}`] : []),
      ...(!ipAdapterModel ? ['ip-adapter-plus_sd15.safetensors'] : []),
      ...(!clipVisionModel ? ['CLIP-ViT-H.safetensors'] : []),
      ...(!samplerName ? [`sampler:${requestedPlan.samplerName || 'missing'}`] : []),
      ...(!scheduler ? [`scheduler:${requestedPlan.scheduler || 'missing'}`] : [])
    ];
    if (missing.length) return { ready: false, missing: Object.freeze(missing) };
    const resolvedToolchain = Object.freeze({
      family: 'SD 1.5',
      workflowProfile: 'front_side_side_hair_inpaint_v1',
      checkpoint,
      ipAdapterModel,
      clipVisionModel,
      samplerName,
      scheduler
    });
    return {
      ready: true,
      missing: Object.freeze([]),
      resolvedToolchain,
      resolvedPlans: Object.freeze({ sideHair: boundedPlan(requestedPlan, resolvedToolchain) })
    };
  }
  const capabilities = discovered?.capabilities || {};
  const requestedPlan = config?.views?.back?.plan || {};
  const checkpoint = requestedSd15Checkpoint(discovered?.checkpoints, requestedPlan.checkpoint);
  const ipAdapterModel = exactInventoryAsset(
    capabilities.ipAdapter?.models,
    'ip-adapter-plus_sd15.safetensors'
  );
  const clipVisionModel = exactInventoryAsset(
    capabilities.ipAdapter?.clipVisionModels,
    'CLIP-ViT-H.safetensors'
  );
  const openPoseModel = exactInventoryAsset(
    capabilities.controlNet?.models,
    'control_v11p_sd15_openpose_fp16.safetensors'
  );
  const cannyModel = exactInventoryAsset(
    capabilities.controlNet?.models,
    'control_v11p_sd15_canny_fp16.safetensors'
  );
  const samplerName = exactInventoryAsset(discovered?.samplers, requestedPlan.samplerName);
  const scheduler = exactInventoryAsset(discovered?.schedulers, requestedPlan.scheduler);
  const preprocessors = capabilities.controlNet?.preprocessors || [];
  const missing = [
    ...(!discovered?.readyForCoreWorkflow ? ['core_nodes'] : []),
    ...(!capabilities.ipAdapter?.available ? ['ip_adapter_nodes'] : []),
    ...(!capabilities.controlNet?.available ? ['controlnet_nodes'] : []),
    ...(!checkpoint ? [`checkpoint:${requestedPlan.checkpoint || 'missing'}`] : []),
    ...(!ipAdapterModel ? ['ip-adapter-plus_sd15.safetensors'] : []),
    ...(!clipVisionModel ? ['CLIP-ViT-H.safetensors'] : []),
    ...(!openPoseModel ? ['control_v11p_sd15_openpose_fp16.safetensors'] : []),
    ...(!cannyModel ? ['control_v11p_sd15_canny_fp16.safetensors'] : []),
    ...(!preprocessors.includes('OpenposePreprocessor') ? ['OpenposePreprocessor'] : []),
    ...(!preprocessors.includes('CannyEdgePreprocessor') ? ['CannyEdgePreprocessor'] : []),
    ...(!samplerName ? [`sampler:${requestedPlan.samplerName || 'missing'}`] : []),
    ...(!scheduler ? [`scheduler:${requestedPlan.scheduler || 'missing'}`] : [])
  ];
  if (missing.length) return { ready: false, missing: Object.freeze(missing) };
  const resolvedToolchain = Object.freeze({
    family: 'SD 1.5',
    checkpoint,
    ipAdapterModel,
    clipVisionModel,
    openPoseModel,
    cannyModel,
    samplerName,
    scheduler
  });
  return {
    ready: true,
    missing: Object.freeze([]),
    resolvedToolchain,
    resolvedPlans: Object.freeze({ back: boundedPlan(requestedPlan, resolvedToolchain) })
  };
}

function createRuntimeDependencies(userConfig = {}) {
  const config = defaultConfig(userConfig);
  const comfyRoot = path.resolve(config.comfyRoot);
  const inputRoot = path.join(comfyRoot, 'input');
  const outputRoot = path.join(comfyRoot, 'output');
  const logRoot = path.resolve(config.logRoot || path.join(PROJECT_ROOT, 'logs'));
  const runtimeWorkflowRoot = path.join(PROJECT_ROOT, 'workflows', 'runtime');
  const runtimeScriptRoot = path.join(logRoot, 'runtime');
  const helperReportRoot = path.join(PROJECT_ROOT, 'logs');
  const helperReports = Object.freeze({
    front: path.join(helperReportRoot, 'character-stage2-final-review.json'),
    side: path.join(helperReportRoot, 'character-stage3-side-review.json'),
    back: path.join(helperReportRoot, 'character-stage3-back-review.json'),
    frontSideJoint: path.join(helperReportRoot, 'character-stage3-front-side-joint-review.json'),
    joint: path.join(helperReportRoot, 'character-stage3-joint-review.json')
  });
  const criticSettingsPath = path.join(process.env.APPDATA || '', 'desktop-agent', 'settings.json');
  let comfySettings = null;
  let inventory = null;
  let frozenToolchain = null;

  async function archiveExistingReport(filePath, label) {
    const resolved = path.resolve(filePath);
    let stat;
    try {
      stat = await fsp.lstat(resolved);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > 10 * 1024 * 1024) {
      throw new Error(`CHARACTER_STAGE3_REPORT_ARCHIVE_INVALID: unsafe report at ${resolved}`);
    }
    requirePathWithin(
      resolved,
      [logRoot, helperReportRoot],
      'CHARACTER_STAGE3_REPORT_ARCHIVE_OUTSIDE_ROOT'
    );
    const bytes = await fsp.readFile(resolved);
    const digest = sha256(bytes);
    const archiveRoot = requirePathWithin(
      config.reportArchiveRoot,
      [logRoot],
      'CHARACTER_STAGE3_REPORT_ARCHIVE_OUTSIDE_ROOT'
    );
    const archivePath = await safeWritePath(path.join(
      archiveRoot,
      `${safeSegment(label)}_${Date.now()}_${digest.slice(0, 12)}_${crypto.randomBytes(4).toString('hex')}.json`
    ), archiveRoot, 'CHARACTER_STAGE3_REPORT_ARCHIVE_OUTSIDE_ROOT');
    await fsp.writeFile(archivePath, bytes, { flag: 'wx', mode: 0o600 });
    if (await fileHash(archivePath) !== digest || await fileHash(resolved) !== digest) {
      throw new Error('CHARACTER_STAGE3_REPORT_ARCHIVE_RACE: report changed while being archived.');
    }
    await fsp.rm(resolved);
    return archivePath;
  }

  async function persistBoundReport({ sourcePath, destinationPath, startedAt, contextBinding, augment = {} }) {
    const source = await readFreshReport(sourcePath, startedAt);
    const { _fileBinding, ...sourceValue } = source;
    const persisted = { ...sourceValue, ...augment, contextBinding };
    const destination = await safeWritePath(
      destinationPath,
      logRoot,
      'CHARACTER_STAGE3_REPORT_DESTINATION_OUTSIDE_ROOT'
    );
    if (fs.existsSync(destination)) await archiveExistingReport(destination, `${path.basename(destination, '.json')}-superseded`);
    const temporary = `${destination}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await safeWritePath(temporary, logRoot, 'CHARACTER_STAGE3_REPORT_DESTINATION_OUTSIDE_ROOT');
    const writeStartedAt = Date.now();
    try {
      await fsp.writeFile(temporary, `${JSON.stringify(persisted, null, 2)}\n`, {
        encoding: 'utf8', flag: 'wx', mode: 0o600
      });
      await fsp.rename(temporary, destination);
    } catch (error) {
      try { await fsp.rm(temporary, { force: true }); } catch {}
      throw error;
    }
    return readFreshReport(destination, writeStartedAt);
  }

  async function readCriticSnapshot(stage) {
    const helperScript = CRITIC_HELPER_SCRIPTS[stage];
    if (!helperScript) throw new Error(`CHARACTER_STAGE3_CRITIC_STAGE_INVALID: ${stage}`);
    if (!path.isAbsolute(criticSettingsPath) || !process.env.APPDATA) {
      throw new Error('CHARACTER_STAGE3_CRITIC_SETTINGS_UNAVAILABLE: APPDATA is not configured.');
    }
    const settingsBytes = await fsp.readFile(criticSettingsPath);
    let settings;
    try {
      settings = JSON.parse(settingsBytes.toString('utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`CHARACTER_STAGE3_CRITIC_SETTINGS_INVALID: ${error.message}`);
    }
    const profileId = String(settings?.agentBindings?.critic || '');
    const profile = Array.isArray(settings?.apiProfiles)
      ? settings.apiProfiles.find((item) => String(item?.id || '') === profileId)
      : null;
    const model = String(profile?.model || '').trim();
    if (!profileId || !profile || !model || !String(profile.encryptedApiKey || '')) {
      throw new Error('CHARACTER_STAGE3_CRITIC_SETTINGS_INVALID: bound critic profile, model, or encrypted key is missing.');
    }
    if (config.critic?.profileId && String(config.critic.profileId) !== profileId) {
      throw new Error('CHARACTER_STAGE3_CRITIC_PROFILE_CHANGED: bound critic profile differs from the task contract.');
    }
    if (config.critic?.model && String(config.critic.model) !== model) {
      throw new Error('CHARACTER_STAGE3_CRITIC_MODEL_CHANGED: critic model differs from the task contract.');
    }
    const [helperSha256, qualitySha256, promptHelpers] = await Promise.all([
      fileHash(helperScript),
      fileHash(CRITIC_QUALITY_SCRIPT),
      Promise.all(Object.entries(CRITIC_HELPER_SCRIPTS).map(async ([key, filePath]) => [key, await fileHash(filePath)]))
    ]);
    const bindingSha256 = stableFingerprint({
      id: profileId,
      apiBaseUrl: profile.apiBaseUrl || '',
      model,
      temperature: profile.temperature,
      encryptedApiKey: profile.encryptedApiKey
    });
    const promptVersion = `sha256:${stableFingerprint({
      helpers: Object.fromEntries(promptHelpers),
      quality: qualitySha256
    })}`;
    if (config.critic?.promptVersion && String(config.critic.promptVersion) !== promptVersion) {
      throw new Error('CHARACTER_STAGE3_CRITIC_PROMPT_CHANGED: critic prompt code differs from the task contract.');
    }
    if (config.critic?.bindingSha256 && String(config.critic.bindingSha256) !== bindingSha256) {
      throw new Error('CHARACTER_STAGE3_CRITIC_BINDING_CHANGED: critic endpoint, key, model, or temperature differs from the task contract.');
    }
    return Object.freeze({
      model,
      profileId,
      bindingSha256,
      promptVersion,
      helperSha256,
      qualitySha256
    });
  }

  async function assertCriticSnapshotCurrent(stage, expected) {
    const current = await readCriticSnapshot(stage);
    if (stableFingerprint(current) !== stableFingerprint(expected)) {
      throw new Error('CHARACTER_STAGE3_CRITIC_CHANGED_DURING_REVIEW: profile, model, key, or prompt code changed.');
    }
  }

  async function reportContext(request, stage, criticSnapshot) {
    const approvedFrontSha256 = String(request?.approvedFront?.sha256 || '').toLowerCase()
      || await fileHash(config.approvedFrontPath);
    const approvedIdentitySha256 = String(request?.approvedIdentity?.sha256 || '').toLowerCase()
      || await fileHash(config.approvedIdentityPath);
    const styleSha256 = String(request?.styleSha256 || '').toLowerCase()
      || stableFingerprint(request?.style || config.style);
    for (const [label, value] of Object.entries({ approvedFrontSha256, approvedIdentitySha256, styleSha256 })) {
      if (!/^[a-f0-9]{64}$/.test(value)) {
        throw new Error(`CHARACTER_STAGE3_REPORT_CONTEXT_INVALID: ${label} is not a SHA-256 value.`);
      }
    }
    if (!criticSnapshot?.model || !criticSnapshot?.promptVersion) {
      throw new Error('CHARACTER_STAGE3_CRITIC_METADATA_REQUIRED: an exact critic snapshot is required.');
    }
    return {
      taskId: request?.taskId || config.taskId,
      approvedFrontSha256,
      approvedIdentitySha256,
      styleSha256,
      critic: {
        model: criticSnapshot.model,
        promptVersion: criticSnapshot.promptVersion,
        stage,
        profileId: criticSnapshot.profileId,
        bindingSha256: criticSnapshot.bindingSha256,
        helperSha256: criticSnapshot.helperSha256,
        qualitySha256: criticSnapshot.qualitySha256
      }
    };
  }

  async function saveWorkflow(workflow, view, attempt, suffix) {
    const filePath = await safeWritePath(
      path.join(runtimeWorkflowRoot, `${safeSegment(config.taskId)}_${view}_try${attempt}_${suffix}.json`),
      path.join(PROJECT_ROOT, 'workflows'),
      'CHARACTER_STAGE3_WORKFLOW_DESTINATION_INVALID'
    );
    const bytes = Buffer.from(`${JSON.stringify(workflow, null, 2)}\n`, 'utf8');
    if (fs.existsSync(filePath)) {
      if (sha256(await fsp.readFile(filePath)) !== sha256(bytes)) {
        throw new Error(`CHARACTER_STAGE3_WORKFLOW_COLLISION: refusing to overwrite different workflow evidence: ${filePath}`);
      }
      return filePath;
    }
    await fsp.writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
    return filePath;
  }

  async function bindModelFile(category, modelName) {
    const categoryRoot = path.join(comfyRoot, 'models', category);
    const relativeName = String(modelName || '').replace(/[\\/]+/g, path.sep);
    const requested = requirePathWithin(
      path.join(categoryRoot, relativeName),
      [categoryRoot],
      'CHARACTER_STAGE3_MODEL_PATH_INVALID'
    );
    const stat = await fsp.lstat(requested);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 8) {
      throw new Error(`CHARACTER_STAGE3_MODEL_FILE_INVALID: ${requested}`);
    }
    const realPath = requirePathWithin(
      await fsp.realpath(requested),
      [await fsp.realpath(categoryRoot)],
      'CHARACTER_STAGE3_MODEL_PATH_INVALID'
    );
    const digest = await fileHash(realPath);
    const after = await fsp.lstat(realPath);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) {
      throw new Error(`CHARACTER_STAGE3_MODEL_FILE_CHANGED: ${realPath}`);
    }
    return {
      path: realPath,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      sha256: digest
    };
  }

  async function bindToolchainFiles(toolchain) {
    const specifications = config.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE ? {
      checkpoint: ['checkpoints', toolchain.checkpoint],
      ipAdapterModel: ['ipadapter', toolchain.ipAdapterModel],
      clipVisionModel: ['clip_vision', toolchain.clipVisionModel]
    } : {
      checkpoint: ['checkpoints', toolchain.checkpoint],
      ipAdapterModel: ['ipadapter', toolchain.ipAdapterModel],
      clipVisionModel: ['clip_vision', toolchain.clipVisionModel],
      openPoseModel: ['controlnet', toolchain.openPoseModel],
      cannyModel: ['controlnet', toolchain.cannyModel]
    };
    const bindings = {};
    // Sequential hashing avoids reading several multi-gigabyte model files in
    // parallel and exhausting the user's disk cache during startup.
    for (const [key, [category, modelName]] of Object.entries(specifications)) {
      bindings[key] = await bindModelFile(category, modelName);
    }
    return bindings;
  }

  async function bindWorkflowInputs() {
    const specifications = {
      sideSource: path.join(inputRoot, config.views.side.sourceImage),
      ...(config.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
        ? { sideHairMask: path.join(inputRoot, config.views.side.hairMaskImage) }
        : {}),
      ...(config.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE_BACK
        ? { backPose: path.join(inputRoot, config.views.back.poseImage) }
        : {})
    };
    const bindings = {};
    for (const [key, filePath] of Object.entries(specifications)) {
      const requested = requirePathWithin(
        filePath,
        [inputRoot],
        'CHARACTER_STAGE3_WORKFLOW_REFERENCE_INVALID'
      );
      const stat = await fsp.lstat(requested);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 8) {
        throw new Error(`CHARACTER_STAGE3_WORKFLOW_REFERENCE_INVALID: ${requested}`);
      }
      bindings[key] = {
        path: await fsp.realpath(requested),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        sha256: await fileHash(requested)
      };
    }
    return bindings;
  }

  async function assertFrozenWorkflowInput(role, filePath, request) {
    const expected = request?.comfy?.resolvedInputs?.[role];
    const current = await inputBinding(role, filePath);
    if (!expected || path.resolve(expected.path) !== path.resolve(current.path)
      || String(expected.sha256 || '').toLowerCase() !== current.sha256) {
      throw new Error(`CHARACTER_STAGE3_WORKFLOW_REFERENCE_CHANGED: ${role} differs from the detected frozen input.`);
    }
    return current;
  }

  async function fetchNodeSchemaFingerprint(settings, signal) {
    const url = new URL(settings.baseUrl);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname.toLowerCase())) {
      throw new Error('CHARACTER_STAGE3_COMFY_NOT_LOCAL: only loopback HTTP ComfyUI is allowed.');
    }
    const response = await fetch(`${url.toString().replace(/\/$/, '')}/object_info`, {
      headers: settings.apiKey ? { 'X-API-Key': settings.apiKey } : {},
      signal
    });
    if (!response.ok) throw new Error(`CHARACTER_STAGE3_COMFY_SCHEMA_FAILED: HTTP ${response.status}`);
    const objectInfo = await response.json();
    const requiredNodes = config.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
      ? [
          'CheckpointLoaderSimple', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'SaveImage',
          'LoadImage', 'LoadImageMask', 'ImageCrop', 'ImageScale', 'PrepImageForClipVision',
          'CLIPVisionLoader', 'IPAdapterModelLoader', 'IPAdapterAdvanced', 'CropMask',
          'MaskToImage', 'ImageToMask', 'VAEEncode', 'GrowMask', 'SetLatentNoiseMask', 'ImageCompositeMasked',
          'JoinImageWithAlpha'
        ]
      : [
          'CheckpointLoaderSimple', 'CLIPTextEncode', 'KSampler', 'VAEDecode', 'SaveImage',
          'LoadImage', 'ImageCrop', 'ImageScale', 'CLIPVisionLoader', 'IPAdapterModelLoader',
          'IPAdapterAdvanced', 'ControlNetLoader', 'ControlNetApplyAdvanced',
          'OpenposePreprocessor', 'CannyEdgePreprocessor', 'InpaintModelConditioning',
          'SolidMask', 'MaskComposite', 'FeatherMask', 'ImageCompositeMasked'
        ];
    const missing = requiredNodes.filter((name) => !objectInfo?.[name]);
    if (missing.length) {
      throw new Error(`CHARACTER_STAGE3_COMFY_NODES_MISSING: ${missing.join(', ')}`);
    }
    return stableFingerprint(Object.fromEntries(requiredNodes.map((name) => [name, objectInfo[name]])));
  }

  async function assertFrozenExecutionEnvironment(signal) {
    if (!frozenToolchain?.resolvedToolchain) {
      throw new Error('CHARACTER_STAGE3_TOOLCHAIN_NOT_FROZEN: detectComfy must succeed before queueing.');
    }
    for (const [key, binding] of Object.entries(frozenToolchain.resolvedToolchain.modelFileBindings || {})) {
      const stat = await fsp.lstat(binding.path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== binding.size
        || stat.mtimeMs !== binding.mtimeMs || await fileHash(binding.path) !== binding.sha256) {
        throw new Error(`CHARACTER_STAGE3_MODEL_FILE_CHANGED: ${key} changed after detection.`);
      }
    }
    if (await fileHash(path.join(PROJECT_ROOT, 'src', 'comfy', 'character-tools.js'))
      !== frozenToolchain.resolvedToolchain.workflowBuilderSha256) {
      throw new Error('CHARACTER_STAGE3_WORKFLOW_BUILDER_CHANGED: workflow code changed after detection.');
    }
    if (await fetchNodeSchemaFingerprint(comfySettings, signal)
      !== frozenToolchain.resolvedToolchain.nodeSchemaFingerprint) {
      throw new Error('CHARACTER_STAGE3_COMFY_SCHEMA_CHANGED: node schemas changed after detection.');
    }
  }

  async function inputBinding(role, filePath) {
    const resolved = requirePathWithin(filePath, [inputRoot, outputRoot], 'CHARACTER_STAGE3_WORKFLOW_INPUT_INVALID');
    return { role, path: resolved, sha256: await fileHash(resolved) };
  }

  async function queueWorkflow(workflow, view, attempt, suffix, operation, inputAssets, signal) {
    await assertFrozenExecutionEnvironment(signal);
    const workflowPath = await saveWorkflow(workflow, view, attempt, suffix);
    const result = await queueAndWait(comfySettings, workflow, signal);
    if (!result.images?.length) throw new Error(`ComfyUI ${view} workflow returned no image.`);
    const imagePath = outputImagePath(comfyRoot, result.images[0]);
    await fsp.access(imagePath, fs.constants.R_OK);
    const outputSha256 = await fileHash(imagePath);
    return {
      path: imagePath,
      promptId: result.promptId,
      workflowPath,
      provenance: {
        lane: view,
        operation,
        workflowId: `character.stage3.${view}.${operation}.${suffix}.v1`,
        workflowPath,
        workflowSha256: await fileHash(workflowPath),
        inputAssets,
        outputSha256
      }
    };
  }

  function resolvedPlan(request, attempt) {
    const requestToolchain = request?.comfy?.resolvedToolchain;
    const requestPlans = request?.comfy?.resolvedPlans;
    const requestInputs = request?.comfy?.resolvedInputs;
    const requestFingerprint = request?.comfy?.planFingerprint;
    const planKey = request?.view === 'side' ? 'sideHair' : 'back';
    if (!frozenToolchain || !requestToolchain || !requestPlans?.[planKey] || !requestInputs
      || requestFingerprint !== frozenToolchain.planFingerprint
      || stableFingerprint(requestToolchain) !== stableFingerprint(frozenToolchain.resolvedToolchain)
      || stableFingerprint(requestPlans) !== stableFingerprint(frozenToolchain.resolvedPlans)
      || stableFingerprint(requestInputs) !== stableFingerprint(frozenToolchain.resolvedInputs)) {
      throw new Error('CHARACTER_STAGE3_TOOLCHAIN_CHANGED: generation request does not match the detected frozen SD1.5 plan.');
    }
    const plan = requestPlans[planKey];
    return {
      ...plan,
      seed: (plan.seed + (attempt - 1) * 104729) % 2_147_483_647
    };
  }

  async function stageBackInput(candidate, attempt) {
    const source = requirePathWithin(candidate.path, [inputRoot, outputRoot], 'CHARACTER_STAGE3_BACK_SOURCE_INVALID');
    const sourceStat = await fsp.lstat(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('CHARACTER_STAGE3_BACK_SOURCE_INVALID: repair source must be a regular non-symbolic file.');
    }
    if (/(^|[_.-])side([_.-]|$)/i.test(path.basename(source))) {
      throw new Error('CHARACTER_STAGE3_LANE_CONTAMINATION: back repair rejected side input.');
    }
    const bytes = await fsp.readFile(source);
    const sourceHash = sha256(bytes);
    if (!/^[a-f0-9]{64}$/i.test(String(candidate.sha256 || ''))
      || sourceHash !== String(candidate.sha256).toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_BACK_SOURCE_CHANGED: repair source bytes differ from the gated candidate hash.');
    }
    if (pathWithin(source, inputRoot)) return path.basename(source);
    const filename = `${safeSegment(config.taskId)}_back_try${attempt}_${String(candidate.sha256).slice(0, 12)}.png`;
    const destination = await safeWritePath(
      path.join(inputRoot, filename),
      inputRoot,
      'CHARACTER_STAGE3_BACK_STAGING_INVALID'
    );
    if (fs.existsSync(destination)) {
      const destinationStat = await fsp.lstat(destination);
      if (!destinationStat.isFile() || destinationStat.isSymbolicLink()
        || sha256(await fsp.readFile(destination)) !== sourceHash) {
        throw new Error('Staged ComfyUI input name collision.');
      }
    } else {
      await fsp.writeFile(destination, bytes, { flag: 'wx' });
    }
    if (await fileHash(destination) !== sourceHash) {
      throw new Error('CHARACTER_STAGE3_BACK_STAGING_CHANGED: staged repair input hash differs from its source.');
    }
    return filename;
  }

  async function stageSideHairInput(candidate, attempt) {
    const source = requirePathWithin(candidate?.path, [inputRoot, outputRoot], 'CHARACTER_STAGE3_SIDE_HAIR_SOURCE_INVALID');
    const forbiddenBackName = /(?:^|[\\/_.\-\s])(?:back|rear)(?:$|[\\/_.\-\s])|stage3[_-]?back|back(?:view|side|hair|stage|lane|output|candidate|approved|base|repair)/i;
    if (forbiddenBackName.test(source)) {
      throw new Error('CHARACTER_STAGE3_LANE_CONTAMINATION: side-hair repair rejected a back/rear-named input.');
    }
    const sourceStat = await fsp.lstat(source);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('CHARACTER_STAGE3_SIDE_HAIR_SOURCE_INVALID: repair source must be a regular non-symbolic file.');
    }
    const bytes = await fsp.readFile(source);
    const sourceHash = sha256(bytes);
    if (!/^[a-f0-9]{64}$/i.test(String(candidate?.sha256 || ''))
      || sourceHash !== String(candidate.sha256).toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_SIDE_HAIR_SOURCE_CHANGED: repair source bytes differ from the gated candidate hash.');
    }
    const filename = `character_side_hair_try${Math.max(1, Number(attempt) || 1)}_${sourceHash.slice(0, 12)}.png`;
    const destination = await safeWritePath(
      path.join(inputRoot, filename),
      inputRoot,
      'CHARACTER_STAGE3_SIDE_HAIR_STAGING_INVALID'
    );
    if (fs.existsSync(destination)) {
      const destinationStat = await fsp.lstat(destination);
      if (!destinationStat.isFile() || destinationStat.isSymbolicLink()
        || sha256(await fsp.readFile(destination)) !== sourceHash) {
        throw new Error('CHARACTER_STAGE3_SIDE_HAIR_STAGING_COLLISION: staged input name has different bytes.');
      }
    } else {
      await fsp.writeFile(destination, bytes, { flag: 'wx' });
    }
    if (await fileHash(destination) !== sourceHash) {
      throw new Error('CHARACTER_STAGE3_SIDE_HAIR_STAGING_CHANGED: staged repair input hash differs from its source.');
    }
    return filename;
  }

  async function generateView(request) {
    const prefix = `DesktopAgent/${safeSegment(config.taskId)}_${request.view}_try${request.attempt}`;
    if (request.view === 'side') {
      const workflow = buildCharacterSideStageWorkflow({
        caller: request.caller,
        sourceImage: request.laneConfig.sourceImage,
        sourceCrop: request.laneConfig.sourceCrop,
        filenamePrefix: prefix
      });
      const sourcePath = path.join(inputRoot, request.laneConfig.sourceImage);
      return queueWorkflow(workflow, request.view, request.attempt, 'generate', request.baseCandidate ? 'repair' : 'generate', [
        await assertFrozenWorkflowInput('sideSource', sourcePath, request)
      ], request.signal);
    }
    const plan = resolvedPlan(request, request.attempt);
    const toolchain = request.comfy.resolvedToolchain;
    const positivePrompt = [request.style.positive, request.laneConfig.positivePrompt, repairPrompt(request.repair)].filter(Boolean).join(', ');
    const negativePrompt = [request.style.negative, request.laneConfig.negativePrompt].filter(Boolean).join(', ');
    const workflow = buildCharacterBackStageWorkflow({
      caller: request.caller,
      plan,
      positivePrompt,
      negativePrompt,
      filenamePrefix: prefix,
      approvedFrontImage: path.basename(request.approvedFront.path),
      backPoseSheetImage: request.laneConfig.poseImage,
      backPoseCrop: request.laneConfig.poseCrop,
      outfitWeight: 0.42,
      outfitEnd: 0.68,
      controlStrength: 1.1,
      controlEnd: 0.92,
      // A full front-view Canny map conflicts with a 180-degree turn: it
      // preserves front openings, shoe toes and laces.  OpenPose owns body
      // proportions here; back-lane geometry is repaired independently.
      useCannySilhouette: false,
      cannyStrength: 0,
      ipAdapterModel: toolchain.ipAdapterModel,
      clipVisionModel: toolchain.clipVisionModel,
      openPoseModel: toolchain.openPoseModel,
      cannyModel: toolchain.cannyModel
    });
    return queueWorkflow(workflow, request.view, request.attempt, 'generate', request.baseCandidate ? 'repair' : 'generate', [
      await inputBinding('approved_front', request.approvedFront.path),
      await assertFrozenWorkflowInput('backPose', path.join(inputRoot, request.laneConfig.poseImage), request)
    ], request.signal);
  }

  async function repairView(request) {
    if (request.repair.kind === 'boot' && request.view !== 'back') {
      throw new Error('CHARACTER_STAGE3_REPAIR_SCOPE_INVALID: boot repair is restricted to the independent back lane.');
    }
    if (request.view === 'side' && request.repair.kind === 'hair') {
      if (!request.baseCandidate) {
        throw new Error('CHARACTER_STAGE3_SIDE_HAIR_BASE_REQUIRED: side-hair repair requires the gated side candidate.');
      }
      const plan = resolvedPlan(request, request.attempt);
      const toolchain = request.comfy.resolvedToolchain;
      const stagedBase = await stageSideHairInput(request.baseCandidate, request.attempt);
      const stagedBaseBinding = await inputBinding('side_base', path.join(inputRoot, stagedBase));
      if (stagedBaseBinding.sha256 !== String(request.baseCandidate.sha256 || '').toLowerCase()) {
        throw new Error('CHARACTER_STAGE3_SIDE_HAIR_BASE_CHANGED: staged repair input no longer matches the base candidate.');
      }
      const approvedFrontPath = requirePathWithin(
        request.approvedFront.path,
        [inputRoot],
        'CHARACTER_STAGE3_SIDE_HAIR_FRONT_INVALID'
      );
      const maskPath = path.join(inputRoot, request.laneConfig.hairMaskImage);
      const maskBinding = await assertFrozenWorkflowInput('sideHairMask', maskPath, request);
      const denoiseSequence = [0.2, 0.26, 0.32];
      // The initial approved-side extraction consumes operation 1.  Hair
      // repairs therefore start at operation 2 and advance conservatively.
      const denoiseIndex = Math.min(2, Math.max(0, Number(request.attempt || 2) - 2));
      const denoise = denoiseSequence[denoiseIndex];
      const positivePrompt = [
        request.style.positive,
        request.laneConfig.hairPositivePrompt,
        'controlled low-to-medium crown volume, crown close to skull, side-swept fringe close to forehead',
        ...(request.repair.instructions || [])
      ].filter(Boolean).join(', ');
      const negativePrompt = [
        request.style.negative,
        request.laneConfig.hairNegativePrompt,
        'upright puffy crown, excessive crown volume, opposite fringe direction'
      ].filter(Boolean).join(', ');
      const workflow = buildCharacterSideHairRepairWorkflow({
        caller: request.caller,
        plan,
        positivePrompt,
        negativePrompt,
        filenamePrefix: `DesktopAgent/character_side_hair_try${request.attempt}`,
        baseSideImage: stagedBase,
        approvedFrontImage: path.basename(approvedFrontPath),
        hairMaskImage: path.basename(maskPath),
        denoiseLevels: [denoise],
        ipAdapterModel: toolchain.ipAdapterModel,
        clipVisionModel: toolchain.clipVisionModel
      });
      return queueWorkflow(workflow, request.view, request.attempt, `hair_d${String(denoise).replace('.', '')}`, 'repair', [
        stagedBaseBinding,
        await inputBinding('approved_front', approvedFrontPath),
        maskBinding
      ], request.signal);
    }
    if (request.view === 'side' || ['pose', 'regenerate'].includes(request.repair.kind)) {
      return generateView(request);
    }
    const regions = {
      belt: { x: 130, y: 285, width: 252, height: 125 },
      hem: { x: 105, y: 395, width: 305, height: 255 },
      hair: { x: 165, y: 25, width: 182, height: 185 },
      color: { x: 105, y: 145, width: 305, height: 500 }
    };
    const region = regions[request.repair.kind];
    if (!region && request.repair.kind !== 'boot') return generateView(request);
    const plan = resolvedPlan(request, request.attempt);
    const toolchain = request.comfy.resolvedToolchain;
    const stagedBase = await stageBackInput(request.baseCandidate, request.attempt);
    if (request.repair.kind === 'boot') {
      const [baseSize, frontSize] = await Promise.all([
        pngDimensions(path.join(inputRoot, stagedBase)),
        pngDimensions(request.approvedFront.path)
      ]);
      if (baseSize.width !== 512 || baseSize.height !== 896) {
        throw new Error(`CHARACTER_STAGE3_BOOT_BASE_SIZE_INVALID: expected 512x896, got ${baseSize.width}x${baseSize.height}.`);
      }
      if (frontSize.width !== 768 || frontSize.height !== 1280) {
        throw new Error(`CHARACTER_STAGE3_BOOT_FRONT_SIZE_INVALID: expected 768x1280, got ${frontSize.width}x${frontSize.height}.`);
      }
    }
    const positivePrompt = [request.style.positive, request.laneConfig.positivePrompt, repairPrompt(request.repair)]
      .filter(Boolean).join(', ');
    const negativePrompt = [
      request.style.negative,
      request.laneConfig.negativePrompt,
      ...(request.repair.kind === 'boot' ? [
        'boot-shaped trouser legs, pants swallowing boots, black blobs, merged boot and trouser silhouette, thin sole, invisible sole, high heels, separate raised heel, pointed toe, dress shoes, loafers, sneakers, tall boots, front-facing laces, visible shoe tongues, zipper, side zipper, zipper pull, straps, buckles, fused feet, cropped shoes, changed coat, changed upper legs'
      ] : [])
    ].filter(Boolean).join(', ');
    const workflow = request.repair.kind === 'boot'
      ? buildCharacterBackBootRepairWorkflow({
          caller: request.caller,
          plan,
          positivePrompt,
          negativePrompt,
          filenamePrefix: `DesktopAgent/${safeSegment(config.taskId)}_back_try${request.attempt}_boot`,
          baseBackImage: stagedBase,
          approvedFrontImage: path.basename(request.approvedFront.path),
          baseCanvas: { width: 512, height: 896 },
          baseCrop: { x: 125, y: 670, width: 270, height: 215 },
          approvedFrontCanvas: { width: 768, height: 1280 },
          approvedFrontBootCrop: { x: 270, y: 1000, width: 340, height: 220 },
          // 640x512 preserves the source 270x215 proportions.  The old
          // 512-square stretch made legs narrow and locked in thin soles.
          workingCanvas: { width: 640, height: 512 },
          workingRepairStartY: 119,
          sourceRepairStartY: 70,
          denoiseLevels: [0.34, 0.42, 0.5],
          outfitWeight: 0.34,
          outfitEnd: 0.44,
          useCanny: false,
          workingSubjectGrow: 20,
          sourceSubjectGrow: 8,
          ipAdapterModel: toolchain.ipAdapterModel,
          clipVisionModel: toolchain.clipVisionModel,
          cannyModel: toolchain.cannyModel
        })
      : buildCharacterBackRepairWorkflow({
          caller: request.caller,
          plan,
          positivePrompt,
          negativePrompt,
          filenamePrefix: `DesktopAgent/${safeSegment(config.taskId)}_back_try${request.attempt}_${request.repair.kind}`,
          baseBackImage: stagedBase,
          approvedFrontImage: path.basename(request.approvedFront.path),
          repairRegion: region,
          denoiseLevels: [request.repair.kind === 'color' ? 0.26 : request.repair.kind === 'hair' ? 0.48 : 0.58],
          outfitWeight: request.repair.kind === 'hair' ? 0.08 : 0.24,
          useOutfitAnchor: request.repair.kind !== 'hair',
          feather: request.repair.kind === 'hem' ? 18 : 12,
          ipAdapterModel: toolchain.ipAdapterModel,
          clipVisionModel: toolchain.clipVisionModel
        });
    const stagedBaseBinding = await inputBinding('back_base', path.join(inputRoot, stagedBase));
    if (stagedBaseBinding.sha256 !== String(request.baseCandidate.sha256 || '').toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_BACK_BASE_CHANGED: staged repair input no longer matches the base candidate.');
    }
    return queueWorkflow(workflow, request.view, request.attempt, request.repair.kind, 'repair', [
      stagedBaseBinding,
      ...(request.repair.kind === 'hair' ? [] : [await inputBinding('approved_front', request.approvedFront.path)])
    ], request.signal);
  }

  async function runPhotoshopCutout(request) {
    if (request.signal?.aborted) throw Object.assign(new Error('Photoshop operation aborted.'), { name: 'AbortError' });
    const candidate = requirePathWithin(request.candidate.path, [inputRoot, outputRoot], 'CHARACTER_STAGE3_PHOTOSHOP_INPUT_INVALID');
    const candidateStat = await fsp.lstat(candidate);
    if (!candidateStat.isFile() || candidateStat.isSymbolicLink()) {
      throw new Error('CHARACTER_STAGE3_PHOTOSHOP_INPUT_INVALID: candidate must be a regular non-symbolic file.');
    }
    const photoshopRunnerRoot = path.join(outputRoot, 'DesktopAgent', 'Photoshop');
    const photoshopArchiveRoot = requirePathWithin(
      config.photoshopArchiveRoot,
      [outputRoot],
      'CHARACTER_STAGE3_PHOTOSHOP_ARCHIVE_OUTSIDE_ROOT'
    );
    const stagingRoot = path.resolve(config.photoshopStagingRoot || DEFAULT_STAGING_ROOT);
    if (path.resolve(stagingRoot) !== path.resolve(DEFAULT_STAGING_ROOT)
      || path.resolve(comfyRoot) !== path.resolve(DEFAULT_COMFY_ROOT)) {
      throw new Error('Allowlisted production cutout JSX is bound to the configured local E:\\ComfyUI roots.');
    }
    await safeWritePath(
      path.join(photoshopRunnerRoot, '.runtime-write-check'),
      outputRoot,
      'CHARACTER_STAGE3_PHOTOSHOP_OUTPUT_INVALID'
    );
    const stem = `${safeSegment(config.taskId)}_${request.view}_try${request.attempt}_final`;
    const outputPng = await safeWritePath(
      path.join(photoshopArchiveRoot, `${stem}.png`),
      outputRoot,
      'CHARACTER_STAGE3_PHOTOSHOP_ARCHIVE_OUTSIDE_ROOT'
    );
    const outputPsd = await safeWritePath(
      path.join(photoshopArchiveRoot, `${stem}.psd`),
      outputRoot,
      'CHARACTER_STAGE3_PHOTOSHOP_ARCHIVE_OUTSIDE_ROOT'
    );
    const markerPath = await safeWritePath(
      path.join(
        runtimeScriptRoot,
        `${safeSegment(config.taskId)}_${request.view}_try${request.attempt}_${crypto.randomBytes(6).toString('hex')}.done.txt`
      ),
      logRoot,
      'CHARACTER_STAGE3_PHOTOSHOP_MARKER_OUTSIDE_ROOT'
    );
    const stagedInput = await safeWritePath(
      path.join(stagingRoot, `character_stage3_${request.view}_production_input.png`),
      stagingRoot,
      'CHARACTER_STAGE3_PHOTOSHOP_STAGING_INVALID'
    );
    const jobId = `character_stage3_production_${request.view}_cutout`;
    const scriptPath = path.join(PROJECT_ROOT, 'scripts', `photoshop-character-stage3-production-${request.view}-cutout.jsx`);
    if (fs.existsSync(stagedInput)) {
      throw new Error(`PHOTOSHOP_STAGING_COLLISION: stale production input requires manual review: ${stagedInput}`);
    }
    const candidateBytes = await fsp.readFile(candidate);
    if (!/^[a-f0-9]{64}$/i.test(String(request.candidate.sha256 || ''))
      || sha256(candidateBytes) !== String(request.candidate.sha256).toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_PHOTOSHOP_INPUT_CHANGED: candidate bytes differ from the gated hash.');
    }
    await fsp.writeFile(stagedInput, candidateBytes, { flag: 'wx', mode: 0o600 });
    try {
      const runner = createPhotoshopRunner({
        photoshopExecutable: config.photoshopPath,
        stagingRoot,
        outputRoot: photoshopRunnerRoot
      });
      const result = await runner.run({ jobId, timeoutMs: 180_000, closeAfterRun: true });
      if (request.signal?.aborted) throw Object.assign(new Error('Photoshop operation aborted.'), { name: 'AbortError' });
      const fixedPng = result.outputs.find((item) => path.extname(item.path).toLowerCase() === '.png')?.path;
      const fixedPsd = result.outputs.find((item) => path.extname(item.path).toLowerCase() === '.psd')?.path;
      if (!fixedPng || !fixedPsd) throw new Error('Allowlisted Photoshop job did not return PNG and PSD outputs.');
      for (const [source, destination] of [[fixedPng, outputPng], [fixedPsd, outputPsd]]) {
        const bytes = await fsp.readFile(source);
        if (fs.existsSync(destination)) {
          const destinationStat = await fsp.lstat(destination);
          if (!destinationStat.isFile() || destinationStat.isSymbolicLink()
            || sha256(await fsp.readFile(destination)) !== sha256(bytes)) {
            throw new Error(`Refusing to overwrite a different attempt archive: ${destination}`);
          }
        } else await fsp.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
      }
      const outputSha256 = await fileHash(outputPng);
      const markerText = [
        'OK',
        `jobId=${jobId}`,
        `inputSha256=${request.candidate.sha256}`,
        `outputSha256=${outputSha256}`,
        `runnerSourceSha256=${result.sourceHash}`
      ].join('\n');
      await fsp.writeFile(markerPath, `${markerText}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      return {
        path: outputPng,
        psdPath: outputPsd,
        marker: { status: 'ok', path: markerPath },
        provenance: {
          lane: request.view,
          operation: 'photoshop_cutout',
          inputSha256: request.candidate.sha256,
          outputSha256,
          scriptPath,
          scriptSha256: result.sourceHash,
          allowlistedJobId: jobId
        }
      };
    } finally {
      try {
        if (fs.existsSync(stagedInput) && await fileHash(stagedInput) === request.candidate.sha256) {
          await fsp.rm(stagedInput);
        }
      } catch (error) {
        logEvent('character.stage3.photoshop_staging_cleanup_failed', { path: stagedInput, error }, 'warn');
      }
    }
  }

  async function verifyAlpha({ asset, signal }) {
    const result = await runAllowlistedElectronHelper({
      helperId: 'character_stage3_alpha_check', args: [asset.path], signal
    });
    return JSON.parse(result.stdout.trim());
  }

  async function reviewBackPreflight(request) {
    const { attempt, candidate, signal } = request;
    const criticSnapshot = await readCriticSnapshot('back_preflight');
    const helperReportPath = path.join(helperReportRoot, `character-stage3-back-preflight-round${attempt}-1.json`);
    await archiveExistingReport(helperReportPath, `back-preflight-helper-before-attempt-${attempt}`);
    const startedAt = Date.now();
    await runAllowlistedElectronHelper({
      helperId: 'character_stage3_back_preflight_review',
      args: [String(attempt), '1', candidate.path],
      signal
    });
    await assertCriticSnapshotCurrent('back_preflight', criticSnapshot);
    const report = await readFreshReport(helperReportPath, startedAt);
    if (path.resolve(report.candidate) !== path.resolve(candidate.path)) throw new Error('Back preflight reviewed the wrong candidate.');
    const candidateSha256 = await fileHash(candidate.path);
    if (candidateSha256 !== String(candidate.sha256 || '').toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_BACK_PREFLIGHT_INPUT_CHANGED: candidate changed during critic review.');
    }
    return persistBoundReport({
      sourcePath: helperReportPath,
      destinationPath: path.join(config.reportRoot, 'back-preflight', `attempt-${attempt}.json`),
      startedAt,
      contextBinding: await reportContext(request, 'back_preflight', criticSnapshot),
      augment: { assetSha256: candidateSha256 }
    });
  }

  async function prepareFrontReport(request) {
    const { approvedFront, reportPath, signal } = request;
    const criticSnapshot = await readCriticSnapshot('front_full_body');
    const contextBinding = await reportContext(request, 'front_full_body', criticSnapshot);
    let report = null;
    try {
      report = await readJson(reportPath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (report) {
      const candidateHash = await fileHash(report.candidate);
      if (candidateHash !== approvedFront.sha256
        || String(report.assetSha256 || '').toLowerCase() !== candidateHash) {
        throw new Error('Approved front critic report candidate differs from the frozen front asset.');
      }
      if (stableFingerprint(report.contextBinding) !== stableFingerprint(contextBinding)) {
        throw new Error('CHARACTER_STAGE3_FRONT_CONTEXT_CHANGED: existing task evidence belongs to another frozen context.');
      }
      return;
    }
    const sourcePath = helperReports.front;
    await archiveExistingReport(sourcePath, 'front-helper-before-review');
    const startedAt = Date.now();
    await runAllowlistedElectronHelper({
      helperId: 'character_stage2_front_review',
      args: [approvedFront.path, config.approvedIdentityPath],
      signal
    });
    await assertCriticSnapshotCurrent('front_full_body', criticSnapshot);
    await readFreshReport(sourcePath, startedAt);
    report = await readJson(sourcePath);
    if (!report?.candidate || !path.isAbsolute(report.candidate)) {
      throw new Error('Approved front critic report has no absolute candidate path.');
    }
    const candidateHash = await fileHash(report.candidate);
    if (candidateHash !== approvedFront.sha256) {
      throw new Error('Approved front critic report candidate differs from the frozen front asset.');
    }
    await persistBoundReport({
      sourcePath,
      destinationPath: reportPath,
      startedAt,
      contextBinding,
      augment: {
        assetSha256: candidateHash,
        localFileBinding: {
          reviewedCandidatePath: path.resolve(report.candidate),
          approvedAssetPath: approvedFront.path,
          sha256: candidateHash,
          boundAt: new Date().toISOString()
        }
      }
    });
  }

  async function reviewView(request) {
    const { view, asset, signal } = request;
    const stage = view === 'side' ? 'side_full_body' : 'back_full_body';
    const criticSnapshot = await readCriticSnapshot(stage);
    const helperReportPath = view === 'side' ? helperReports.side : helperReports.back;
    await archiveExistingReport(helperReportPath, `${view}-helper-before-review`);
    const startedAt = Date.now();
    if (view === 'side') {
      await runAllowlistedElectronHelper({
        helperId: 'character_stage3_side_review',
        args: [asset.path, config.approvedFrontPath, config.approvedIdentityPath],
        signal
      });
    } else {
      await runAllowlistedElectronHelper({
        helperId: 'character_stage3_back_final_review',
        args: [asset.path, config.approvedFrontPath],
        signal
      });
    }
    await assertCriticSnapshotCurrent(stage, criticSnapshot);
    const report = await readFreshReport(helperReportPath, startedAt);
    const assetSha256 = await fileHash(asset.path);
    if (path.resolve(report.candidate) !== path.resolve(asset.path)
      || assetSha256 !== String(asset.sha256 || '').toLowerCase()) {
      throw new Error(`CHARACTER_STAGE3_${view.toUpperCase()}_REVIEW_INPUT_CHANGED: critic reviewed a different asset.`);
    }
    return persistBoundReport({
      sourcePath: helperReportPath,
      destinationPath: view === 'side' ? config.sideReportPath : config.backReportPath,
      startedAt,
      contextBinding: await reportContext(request, stage, criticSnapshot),
      augment: { assetSha256 }
    });
  }

  async function reviewJoint(request) {
    const { assets, signal } = request;
    const modeContract = stage3ViewModeContract(config.viewMode);
    if (request.viewMode && request.viewMode !== modeContract.viewMode) {
      throw new Error('CHARACTER_STAGE3_JOINT_VIEW_MODE_MISMATCH: requested view mode differs from the frozen runtime mode.');
    }
    if (request.jointStage && request.jointStage !== modeContract.jointStage) {
      throw new Error('CHARACTER_STAGE3_JOINT_STAGE_MISMATCH: requested joint stage differs from the frozen view mode.');
    }
    const actualViews = Object.keys(assets || {}).sort();
    const expectedGeneratedViews = [...modeContract.generatedViews].sort();
    if (actualViews.join('|') !== expectedGeneratedViews.join('|')) {
      throw new Error(`CHARACTER_STAGE3_JOINT_VIEW_SET_INVALID: expected ${expectedGeneratedViews.join(', ')}, got ${actualViews.join(', ') || 'none'}.`);
    }
    const isFrontSide = modeContract.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE;
    const helperReportPath = isFrontSide ? helperReports.frontSideJoint : helperReports.joint;
    const helperId = isFrontSide
      ? 'character_stage3_front_side_joint_review'
      : 'character_stage3_joint_review';
    const criticSnapshot = await readCriticSnapshot(modeContract.jointStage);
    await archiveExistingReport(helperReportPath, `${modeContract.jointStage}-helper-before-review`);
    const startedAt = Date.now();
    await runAllowlistedElectronHelper({
      helperId,
      args: [config.approvedFrontPath, ...modeContract.generatedViews.map((view) => assets[view].path)],
      signal
    });
    await assertCriticSnapshotCurrent(modeContract.jointStage, criticSnapshot);
    const report = await readFreshReport(helperReportPath, startedAt);
    const assetHashes = { front: await fileHash(config.approvedFrontPath) };
    for (const view of modeContract.generatedViews) {
      assetHashes[view] = await fileHash(assets[view].path);
      if (assetHashes[view] !== String(assets[view].sha256 || '').toLowerCase()) {
        throw new Error(`CHARACTER_STAGE3_JOINT_INPUT_CHANGED: ${view} asset changed during critic review.`);
      }
    }
    const candidateKeys = Object.keys(report.candidates || {}).sort();
    const hashKeys = Object.keys(report.assetHashes || {}).sort();
    const expectedAssetViews = [...modeContract.assetViews].sort();
    if (candidateKeys.join('|') !== expectedAssetViews.join('|')
      || hashKeys.join('|') !== expectedAssetViews.join('|')) {
      throw new Error('CHARACTER_STAGE3_JOINT_REPORT_VIEW_SET_INVALID: critic report contains a missing or out-of-scope view.');
    }
    for (const view of modeContract.assetViews) {
      if (path.resolve(report.candidates?.[view] || '') !== path.resolve(
        view === 'front' ? config.approvedFrontPath : assets[view].path
      )) {
        throw new Error(`CHARACTER_STAGE3_JOINT_CANDIDATE_MISMATCH: critic reviewed a different ${view} asset.`);
      }
    }
    return persistBoundReport({
      sourcePath: helperReportPath,
      destinationPath: config.jointReportPath,
      startedAt,
      contextBinding: await reportContext(request, modeContract.jointStage, criticSnapshot),
      augment: {
        viewMode: modeContract.viewMode,
        pendingViews: isFrontSide ? ['back'] : [],
        assetHashes
      }
    });
  }

  async function copyApproved(sourcePath, destinationPath, expectedHash) {
    const requestedSource = requirePathWithin(
      sourcePath,
      [inputRoot, outputRoot],
      'CHARACTER_STAGE3_APPROVED_SOURCE_INVALID'
    );
    const sourceStat = await fsp.lstat(requestedSource);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new Error('CHARACTER_STAGE3_APPROVED_SOURCE_INVALID: approved source must be a regular non-symbolic file.');
    }
    const source = requirePathWithin(
      await fsp.realpath(requestedSource),
      [inputRoot, outputRoot],
      'CHARACTER_STAGE3_APPROVED_SOURCE_INVALID'
    );
    const destination = await safeWritePath(
      destinationPath,
      inputRoot,
      'CHARACTER_STAGE3_APPROVED_DESTINATION_INVALID'
    );
    if (path.extname(destination).toLowerCase() !== '.png') {
      throw new Error('CHARACTER_STAGE3_APPROVED_DESTINATION_INVALID: approved asset must be a PNG.');
    }
    const bytes = await fsp.readFile(source);
    const digest = sha256(bytes);
    if (!/^[a-f0-9]{64}$/i.test(String(expectedHash || ''))
      || digest !== String(expectedHash).toLowerCase()) {
      throw new Error('CHARACTER_STAGE3_APPROVED_SOURCE_CHANGED: source bytes differ from the gated asset hash.');
    }
    if (fs.existsSync(destination)) {
      const destinationStat = await fsp.lstat(destination);
      if (!destinationStat.isFile() || destinationStat.isSymbolicLink()
        || sha256(await fsp.readFile(destination)) !== digest) {
        throw new Error(`Refusing to overwrite a different approved asset: ${destination}`);
      }
      return await fsp.realpath(destination);
    }
    const temporary = `${destination}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`;
    try {
      await fsp.writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      if (await fileHash(temporary) !== digest) {
        throw new Error('CHARACTER_STAGE3_APPROVED_COPY_CHANGED: temporary approved asset hash mismatch.');
      }
      await fsp.rename(temporary, destination);
    } catch (error) {
      try { await fsp.rm(temporary, { force: true }); } catch {}
      throw error;
    }
    if (await fileHash(destination) !== digest) {
      throw new Error('CHARACTER_STAGE3_APPROVED_COPY_CHANGED: registered approved asset hash mismatch.');
    }
    return await fsp.realpath(destination);
  }

  async function verifyRegistrationReport(key, report, expectedPath) {
    const binding = report?._fileBinding;
    if (path.resolve(binding?.path || '') !== path.resolve(expectedPath)) {
      throw new Error(`CHARACTER_STAGE3_REGISTRATION_REPORT_PATH_MISMATCH: ${key} report path differs from the task contract.`);
    }
    const stat = await fsp.lstat(expectedPath);
    if (!stat.isFile() || stat.isSymbolicLink() || Number(binding.mtimeMs) !== Number(stat.mtimeMs)) {
      throw new Error(`CHARACTER_STAGE3_REGISTRATION_REPORT_CHANGED: ${key} report metadata changed before registration.`);
    }
    const bytes = await fsp.readFile(expectedPath);
    const digest = sha256(bytes);
    if (digest !== String(binding.sha256 || '').toLowerCase()) {
      throw new Error(`CHARACTER_STAGE3_REGISTRATION_REPORT_CHANGED: ${key} report hash changed before registration.`);
    }
    const persisted = JSON.parse(bytes.toString('utf8'));
    const { _fileBinding, ...memory } = report;
    if (stableFingerprint(persisted) !== stableFingerprint(memory)) {
      throw new Error(`CHARACTER_STAGE3_REGISTRATION_REPORT_CHANGED: ${key} in-memory evidence differs from disk.`);
    }
    const stage = key === 'front'
      ? 'front_full_body'
      : key === 'side'
        ? 'side_full_body'
        : key === 'back'
          ? 'back_full_body'
          : stage3ViewModeContract(config.viewMode).jointStage;
    const criticSnapshot = await readCriticSnapshot(stage);
    const expectedContext = await reportContext({}, stage, criticSnapshot);
    if (stableFingerprint(persisted.contextBinding) !== stableFingerprint(expectedContext)) {
      throw new Error(`CHARACTER_STAGE3_REGISTRATION_CONTEXT_MISMATCH: ${key} report is bound to another task context.`);
    }
    return { path: path.resolve(expectedPath), sha256: digest, mtimeMs: stat.mtimeMs };
  }

  async function registerApprovedBundle(request) {
    const { assets, reports, threshold } = request;
    const modeContract = stage3ViewModeContract(config.viewMode);
    if (request.viewMode && request.viewMode !== modeContract.viewMode) {
      throw new Error('CHARACTER_STAGE3_REGISTRATION_VIEW_MODE_MISMATCH: requested view mode differs from the frozen runtime mode.');
    }
    if (request.jointStage && request.jointStage !== modeContract.jointStage) {
      throw new Error('CHARACTER_STAGE3_REGISTRATION_STAGE_MISMATCH: requested joint stage differs from the frozen runtime mode.');
    }
    const actualAssetViews = Object.keys(assets || {}).sort();
    const actualReportKeys = Object.keys(reports || {}).sort();
    if (actualAssetViews.join('|') !== [...modeContract.assetViews].sort().join('|')
      || actualReportKeys.join('|') !== [...modeContract.reportKeys].sort().join('|')) {
      throw new Error('CHARACTER_STAGE3_REGISTRATION_VIEW_SET_INVALID: assets or reports do not match the frozen view mode.');
    }
    const sourceHashes = {};
    for (const view of modeContract.assetViews) {
      const actual = await fileHash(assets?.[view]?.path);
      const expected = String(assets?.[view]?.sha256 || '').toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(expected) || actual !== expected) {
        throw new Error(`CHARACTER_STAGE3_REGISTRATION_ASSET_CHANGED: ${view} bytes differ from the gated hash.`);
      }
      sourceHashes[view] = expected;
    }
    const allExpectedReportPaths = {
      front: config.frontReportPath,
      side: config.sideReportPath,
      back: config.backReportPath,
      joint: config.jointReportPath
    };
    const expectedReportPaths = Object.fromEntries(
      modeContract.reportKeys.map((key) => [key, allExpectedReportPaths[key]])
    );
    const reportBindings = {};
    for (const key of modeContract.reportKeys) {
      reportBindings[key] = await verifyRegistrationReport(key, reports?.[key], expectedReportPaths[key]);
    }
    const front = await copyApproved(assets.front.path, config.approvedFrontPath, sourceHashes.front);
    const side = await copyApproved(assets.side.path, config.approvedSidePath, sourceHashes.side);
    const approvedAssetPaths = { front, side };
    if (modeContract.assetViews.includes('back')) {
      approvedAssetPaths.back = await copyApproved(assets.back.path, config.approvedBackPath, sourceHashes.back);
    }
    const pendingTool = characterToolManifest(inventory)
      .find((tool) => tool.id === modeContract.toolId);
    const buildRegistry = modeContract.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
      ? buildApprovedFrontSideRegistry
      : buildApprovedStage3Registry;
    if (typeof buildRegistry !== 'function') {
      throw new Error('CHARACTER_STAGE3_REGISTRY_PROFILE_MISSING: no registry builder exists for the frozen view mode.');
    }
    const record = buildRegistry({
      tool: pendingTool,
      assetPaths: approvedAssetPaths,
      reportPaths: expectedReportPaths,
      assetRoots: [inputRoot, outputRoot],
      reportRoots: [logRoot],
      threshold
    });
    for (const [view, expected] of Object.entries(sourceHashes)) {
      if (String(record.tool?.approval?.assetHashes?.[view] || '').toLowerCase() !== expected) {
        throw new Error(`CHARACTER_STAGE3_REGISTRY_HASH_MISMATCH: ${view} hash changed during registry construction.`);
      }
    }
    for (const [key, expected] of Object.entries(reportBindings)) {
      if (String(record.evidence?.reportFiles?.[key]?.sha256 || '').toLowerCase() !== expected.sha256) {
        throw new Error(`CHARACTER_STAGE3_REGISTRY_REPORT_MISMATCH: ${key} evidence changed during registry construction.`);
      }
    }
    const persistRegistry = modeContract.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
      ? persistApprovedFrontSideRegistry
      : persistApprovedStage3Registry;
    if (typeof persistRegistry !== 'function') {
      throw new Error('CHARACTER_STAGE3_REGISTRY_PROFILE_MISSING: no registry persistence function exists for the frozen view mode.');
    }
    const persisted = persistRegistry(record, {
      outputPath: config.registryPath,
      outputRoots: [logRoot]
    });
    let loaded;
    try {
      loaded = await loadApprovedRegistry();
    } catch (error) {
      // If this invocation created the registry but a post-write recheck finds
      // a race, preserve it as rejected evidence and release the canonical
      // name for a clean retry. Never move a registry owned by an earlier run.
      if (persisted.written === true) {
        const registryStat = await fsp.lstat(persisted.path);
        const bytes = await fsp.readFile(persisted.path);
        const expectedBytes = Buffer.from(`${JSON.stringify(record, null, 2)}\n`, 'utf8');
        if (registryStat.isFile() && !registryStat.isSymbolicLink()
          && sha256(bytes) === sha256(expectedBytes)) {
          const quarantine = await safeWritePath(
            path.join(
              config.taskRoot,
              `rejected-registry-${Date.now()}-${sha256(bytes).slice(0, 12)}.json`
            ),
            logRoot,
            'CHARACTER_STAGE3_REGISTRY_QUARANTINE_INVALID'
          );
          await fsp.rename(persisted.path, quarantine);
        }
      }
      throw error;
    }
    for (const [key, expected] of Object.entries(reportBindings)) {
      if (String(loaded.evidence?.reportFiles?.[key]?.sha256 || '').toLowerCase() !== expected.sha256) {
        throw new Error(`CHARACTER_STAGE3_REGISTRY_RELOAD_MISMATCH: ${key} evidence differs after persistence.`);
      }
    }
    return { ...persisted, record: loaded };
  }

  async function loadApprovedRegistry(request = {}) {
    const modeContract = stage3ViewModeContract(config.viewMode);
    if (request.viewMode && request.viewMode !== modeContract.viewMode) {
      throw new Error('CHARACTER_STAGE3_REGISTRY_VIEW_MODE_MISMATCH: requested view mode differs from the frozen runtime mode.');
    }
    const loadRegistry = modeContract.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
      ? loadApprovedFrontSideRegistry
      : loadApprovedStage3Registry;
    if (typeof loadRegistry !== 'function') {
      throw new Error('CHARACTER_STAGE3_REGISTRY_PROFILE_MISSING: no registry loader exists for the frozen view mode.');
    }
    return loadRegistry({
      registryPath: config.registryPath,
      registryRoots: [logRoot],
      assetRoots: [inputRoot, outputRoot],
      reportRoots: [logRoot]
    });
  }

  async function onTransition(record, state) {
    const statePath = await safeWritePath(
      config.statePath,
      logRoot,
      'CHARACTER_STAGE3_STATE_PATH_INVALID'
    );
    const temporary = `${statePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await safeWritePath(temporary, logRoot, 'CHARACTER_STAGE3_STATE_PATH_INVALID');
    await fsp.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8', flag: 'wx', mode: 0o600
    });
    await fsp.rename(temporary, statePath);
    logEvent(`character.stage3.production.${record.event}`, record.data);
  }

  async function loadAttemptLedger(taskId) {
    try {
      const stat = await fsp.lstat(config.statePath);
      if (!stat.isFile() || stat.isSymbolicLink()
        || !pathWithin(await fsp.realpath(config.statePath), logRoot)) {
        throw new Error('CHARACTER_STAGE3_STATE_PATH_INVALID: persisted state must be a regular non-linked file.');
      }
      const saved = await readJson(config.statePath);
      if (saved.taskId !== taskId) return {};
      return { previousState: saved };
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
  }

  async function acquireTaskLock(taskId) {
    // Reports and the Photoshop bridge use process-global fixed paths.  The
    // lock therefore lives in the shared ComfyUI input domain, not under a
    // caller-selectable logRoot, so alternate log directories cannot bypass it.
    const lockRoot = path.join(inputRoot, 'desktop_agent_photoshop_runner');
    const lockPath = await safeWritePath(
      path.join(lockRoot, 'character-stage3-production.global.lock'),
      inputRoot,
      'CHARACTER_STAGE3_LOCK_PATH_INVALID'
    );
    const token = crypto.randomUUID();
    try {
      await fsp.writeFile(lockPath, `${JSON.stringify({ taskId, token, pid: process.pid, acquiredAt: new Date().toISOString() })}\n`, {
        encoding: 'utf8', flag: 'wx', mode: 0o600
      });
    } catch (error) {
      if (error.code === 'EEXIST') {
        throw new Error(`CHARACTER_STAGE3_TASK_LOCKED: another process owns ${lockPath}; manual stale-lock review is required.`);
      }
      throw error;
    }
    return { path: lockPath, token };
  }

  async function releaseTaskLock(lock) {
    if (!lock?.path || !lock?.token) return;
    const stat = await fsp.lstat(lock.path);
    if (!stat.isFile() || stat.isSymbolicLink()
      || !pathWithin(await fsp.realpath(lock.path), inputRoot)) {
      throw new Error('CHARACTER_STAGE3_TASK_LOCK_CHANGED: lock path is no longer a safe local file.');
    }
    const bytes = await fsp.readFile(lock.path);
    const current = JSON.parse(bytes.toString('utf8'));
    if (current.token !== lock.token) throw new Error('CHARACTER_STAGE3_TASK_LOCK_CHANGED: refusing to remove another process lock.');
    if (sha256(await fsp.readFile(lock.path)) !== sha256(bytes)) {
      throw new Error('CHARACTER_STAGE3_TASK_LOCK_CHANGED: lock changed during release.');
    }
    await fsp.rm(lock.path);
  }

  return {
    hashFile: fileHash,
    loadReport: readJson,
    async detectComfy({ config: comfyConfig, signal }) {
      const detectedUrl = await detectLocalComfy({ ...config.comfy, ...comfyConfig }, signal);
      comfySettings = { ...config.comfy, ...comfyConfig, baseUrl: detectedUrl };
      inventory = await discoverComfy(comfySettings, signal);
      const resolved = resolveSd15Toolchain(inventory, config);
      let resolvedToolchain = resolved.resolvedToolchain || null;
      let resolvedPlans = resolved.resolvedPlans || null;
      let resolvedInputs = null;
      if (resolved.ready) {
        const [modelFileBindings, nodeSchemaFingerprint, workflowBuilderSha256, workflowInputs] = await Promise.all([
          bindToolchainFiles(resolved.resolvedToolchain),
          fetchNodeSchemaFingerprint(comfySettings, signal),
          fileHash(path.join(PROJECT_ROOT, 'src', 'comfy', 'character-tools.js')),
          bindWorkflowInputs()
        ]);
        resolvedToolchain = Object.freeze({
          ...resolved.resolvedToolchain,
          modelFileBindings,
          nodeSchemaFingerprint,
          workflowBuilderSha256
        });
        resolvedPlans = resolved.resolvedPlans;
        resolvedInputs = Object.freeze(workflowInputs);
      }
      const inventoryFingerprint = stableFingerprint({
        viewMode: config.viewMode,
        baseUrl: detectedUrl,
        readyForCoreWorkflow: inventory.readyForCoreWorkflow,
        missingCoreNodes: inventory.missingCoreNodes,
        requiredCapabilities: config.viewMode === STAGE3_VIEW_MODES.FRONT_SIDE
          ? {
              sideHairRepair: true,
              ipAdapterAvailable: inventory.capabilities.ipAdapter.available,
              ipAdapterMissingNodes: inventory.capabilities.ipAdapter.missingNodes,
              controlNetRequired: false
            }
          : {
              ipAdapterAvailable: inventory.capabilities.ipAdapter.available,
              ipAdapterMissingNodes: inventory.capabilities.ipAdapter.missingNodes,
              controlNetAvailable: inventory.capabilities.controlNet.available,
              controlNetMissingNodes: inventory.capabilities.controlNet.missingNodes,
              preprocessors: inventory.capabilities.controlNet.preprocessors
            },
        resolvedToolchain,
        resolvedPlans,
        resolvedInputs
      });
      const planFingerprint = resolved.ready
        ? stableFingerprint({
            inventoryFingerprint,
            resolvedToolchain,
            resolvedPlans,
            resolvedInputs
          })
        : '';
      frozenToolchain = resolved.ready ? Object.freeze({
        inventoryFingerprint,
        planFingerprint,
        resolvedToolchain,
        resolvedPlans,
        resolvedInputs
      }) : null;
      return {
        ready: resolved.ready,
        baseUrl: detectedUrl,
        inventoryFingerprint,
        missing: [...resolved.missing],
        ...(resolved.ready ? {
          planFingerprint,
          resolvedToolchain: { ...resolvedToolchain },
          resolvedPlans: structuredClone(resolvedPlans),
          resolvedInputs: structuredClone(resolvedInputs)
        } : {})
      };
    },
    generateView,
    repairView,
    runPhotoshopCutout,
    verifyAlpha,
    prepareFrontReport,
    reviewBackPreflight,
    reviewView,
    reviewJoint,
    registerApprovedBundle,
    loadApprovedRegistry,
    onTransition,
    loadAttemptLedger,
    acquireTaskLock,
    releaseTaskLock
  };
}

module.exports = {
  DEFAULT_COMFY_ROOT,
  DEFAULT_PHOTOSHOP,
  STAGE3_VIEW_MODES,
  createRuntimeDependencies,
  defaultConfig,
  fileHash,
  normalizeStage3ViewMode,
  resolveSd15Toolchain,
  safeSegment,
  stage3ViewModeContract
};

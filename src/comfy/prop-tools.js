const fs = require('node:fs');
const path = require('node:path');

const PROP_AGENT_KEY = 'prop';

const PROP_TOOL_IDS = Object.freeze({
  TURNAROUND_HYBRID: 'prop.turnaround_hybrid_v1',
  PARAMETERIZED_PLANAR_ROUND: 'prop.geometry_planar_round_v1'
});

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const PARAMETERIZED_PLANAR_ROUND_FILES = Object.freeze({
  geometryManifest: 'assets/prop-geometry/planar-round-v3/manifest.json',
  obj: 'assets/prop-geometry/planar-round-v3/prop_planar_round_3d_v3.obj',
  bestWorkflow: 'workflows/prop_geometry_photoreal_v3_api.json',
  bestReview: 'logs/prop-geometry-photoreal-v3-review.json',
  latestFailedWorkflow: 'workflows/prop_geometry_photoreal_v4_api.json',
  latestFailedReview: 'logs/prop-geometry-photoreal-v4-review.json'
});

const SUPPORTED_PROP_GEOMETRY_CLASSES = Object.freeze(['planar_round']);

const PLANAR_ROUND_TEMPLATE_INPUTS = Object.freeze({
  bases: Object.freeze({
    front: 'prop_planar_round_front_base_v5.png',
    side: 'prop_planar_round_side_base_v5.png',
    back: 'prop_planar_round_back_base_v5.png'
  }),
  materials: Object.freeze({
    front: 'prop_planar_round_front_material_v1.png',
    side: 'prop_planar_round_side_material_v1.png',
    back: 'prop_planar_round_back_material_v1.png'
  }),
  masks: Object.freeze({
    front: 'prop_planar_round_front_material_mask_v1.png',
    side: 'prop_planar_round_side_material_mask_v1.png',
    back: 'prop_planar_round_back_material_mask_v1.png'
  })
});

const PROP_APPROVAL_EVIDENCE = Object.freeze({
  report: 'logs/prop-planar-round-photoreal-v5.json',
  reportSha256: '39CE4BE223D95713C0892ADE60507DD3D9A784FFC729F7322DFED2D72A2214D8',
  generationWorkflowSha256: '27CB3AF27A7B5ADCA2B18CC55DD827E40FE77533FE47BE83A7E8C1E947E81330',
  materialWorkflowSha256: '393A59FBAEF6F68A24E4053A33B3041FA42007DF6F0B221C21BCC86D67EA6CF8',
  imageSha256: Object.freeze({
    front: '38B147ACC869550E06E26A8C49D313AF35CD4C1D9D7366237C799183AE3DC04A',
    side: 'DA274657B21A11B0168949D4D54B32A7767E28EC2CE09C990F7512A5FF767C8F',
    back: '63D4A8FE04E2F205E57F2765E1EFEBAC20BE681AEF21FFD4B1054C66624DA76E'
  })
});

const REQUIRED_PROP_NODES = Object.freeze([
  'CheckpointLoaderSimple',
  'CLIPTextEncode',
  'KSampler',
  'VAEDecodeTiled',
  'VAEEncodeTiled',
  'SaveImage',
  'LoadImage',
  'LoadImageMask',
  'ColorTransfer',
  'ImageBlend',
  'FeatherMask',
  'ImageCompositeMasked',
  'AdjustContrast'
]);

function assertPropToolAccess(caller) {
  if (caller !== PROP_AGENT_KEY) {
    throw new Error(`道具专属 ComfyUI 工具拒绝 ${caller || 'unknown'} Agent 调用。`);
  }
}

function choosePropCheckpoint(checkpoints = []) {
  const available = Array.isArray(checkpoints) ? checkpoints : [];
  return available.find((name) => /deliberate/i.test(name))
    || available.find((name) => /dreamshaper|product|object|design/i.test(name))
    || '';
}

function choosePropRefineCheckpoint(checkpoints = []) {
  const available = Array.isArray(checkpoints) ? checkpoints : [];
  return available.find((name) => /realistic.?vision/i.test(name))
    || available.find((name) => /photo|realistic|juggernaut/i.test(name))
    || choosePropCheckpoint(available);
}

function choosePropIpAdapter(models = []) {
  const available = Array.isArray(models) ? models : [];
  return available.find((name) => /plus_sd15/i.test(name) && !/faceid/i.test(name))
    || available.find((name) => /^ip-adapter_sd15\.safetensors$/i.test(name))
    || '';
}

function chooseClipVision(models = []) {
  const available = Array.isArray(models) ? models : [];
  return available.find((name) => /vit-h-14-laion/i.test(name))
    || available.find((name) => /vit-h/i.test(name))
    || available[0]
    || '';
}

function choosePropCannyControlNet(models = []) {
  const available = Array.isArray(models) ? models : [];
  return available.find((name) => /canny.*fp16.*\.safetensors$/i.test(name))
    || available.find((name) => /canny.*\.safetensors$/i.test(name))
    || available.find((name) => /canny/i.test(name))
    || '';
}

function choosePropDetailLora(models = []) {
  const available = Array.isArray(models) ? models : [];
  return available.find((name) => /more.?details/i.test(name))
    || available.find((name) => /detail|texture|sharp/i.test(name) && !/face|character|portrait/i.test(name))
    || '';
}

function legacyPropToolManifest(inventory = {}) {
  const nodeNames = new Set(inventory.nodeNames || []);
  const missingNodes = REQUIRED_PROP_NODES.filter((name) => !nodeNames.has(name));
  const checkpoint = choosePropCheckpoint(inventory.checkpoints);
  const refineCheckpoint = choosePropRefineCheckpoint(inventory.checkpoints);
  const ipAdapterModel = choosePropIpAdapter(inventory.capabilities?.ipAdapter?.models);
  const clipVisionModel = chooseClipVision(inventory.capabilities?.ipAdapter?.clipVisionModels);
  const cannyControlNet = choosePropCannyControlNet(inventory.capabilities?.controlNet?.models);
  const detailLora = choosePropDetailLora(inventory.capabilities?.lora?.models);
  const available = Boolean(
    checkpoint
    && refineCheckpoint
    && ipAdapterModel
    && clipVisionModel
    && cannyControlNet
    && detailLora
    && missingNodes.length === 0
  );
  const legacyTool = {
    id: PROP_TOOL_IDS.TURNAROUND_HYBRID,
    owner: PROP_AGENT_KEY,
    name: '道具母图与三视图混合 DAG',
    purpose: '先冻结道具正面设计母图；侧面和背面互相独立，仅共同读取母图的低权重设计特征，并由道具几何 ControlNet 模板锁定正交角度与完整轮廓。',
    outputViews: ['front', 'side', 'back'],
    available,
    dispatchable: false,
    status: available ? 'calibrating' : 'unavailable',
    requirements: [...REQUIRED_PROP_NODES, '道具适配 checkpoint', '写实细化 checkpoint', 'SD1.5 IP-Adapter Plus'],
    resources: {
      checkpoint,
      refineCheckpoint,
      ipAdapterModel,
      clipVisionModel,
      cannyControlNet,
      detailLora,
      anchorResolution: [640, 640],
      boardResolution: [960, 512],
      outputResolution: [512, 768]
    },
    unavailableReason: !checkpoint
      ? '没有识别到适合道具设计的 checkpoint。'
      : !refineCheckpoint ? '没有识别到写实细化 checkpoint。'
        : !ipAdapterModel ? '没有识别到 SD1.5 IP-Adapter Plus 模型。'
          : !clipVisionModel ? '没有识别到 CLIP Vision 模型。'
            : !cannyControlNet ? '没有识别到 Canny ControlNet 模型。'
              : missingNodes.length ? `缺少道具节点：${missingNodes.join('、')}。` : '',
    policy: 'prop_only_no_cross_agent_access',
    approval: {
      complete: false,
      approvedBy: '',
      workflowThreshold: 85,
      finalThreshold: 85,
      promptSimilarityScore: null,
      styleConsistencyScore: null,
      workflowScore: null,
      hardFailures: null
    },
    isolation: {
      foreignAgentDataAllowed: false,
      characterAssetsAllowed: false,
      sceneAssetsAllowed: false,
      sharedInputs: ['frozen_style_bible']
    },
    processingOrder: [
      'front_design_anchor',
      'style_only_ipadapter',
      'geometry_class_selection',
      'independent_side_controlnet',
      'independent_back_controlnet',
      'critic_gate'
    ]
  };
  const parameterizedFilesAvailable = Object.values(PARAMETERIZED_PLANAR_ROUND_FILES)
    .every((relativePath) => fs.existsSync(path.join(PROJECT_ROOT, relativePath)));
  const parameterizedTool = {
    id: PROP_TOOL_IDS.PARAMETERIZED_PLANAR_ROUND,
    owner: PROP_AGENT_KEY,
    name: 'Parameterized planar-round prop geometry and control-map pipeline',
    purpose: 'Build one immutable prop-only mesh, render independent orthographic Beauty/Depth/Normal/Canny/Mask passes, then run an isolated ComfyUI material lane.',
    outputViews: ['front', 'side', 'back'],
    available: parameterizedFilesAvailable,
    dispatchable: false,
    status: parameterizedFilesAvailable ? 'manual_takeover' : 'unavailable',
    requirements: [
      'local parameterized geometry renderer',
      'prop-only OBJ and control maps',
      'working Canny ControlNet',
      'photoreal material reference without semantic content leakage',
      'critic prompt and style scores >= 85'
    ],
    resources: {
      geometryClasses: [...SUPPORTED_PROP_GEOMETRY_CLASSES],
      geometryManifest: PARAMETERIZED_PLANAR_ROUND_FILES.geometryManifest,
      obj: PARAMETERIZED_PLANAR_ROUND_FILES.obj,
      controlPasses: ['beauty', 'depth', 'normal', 'canny', 'mask'],
      bestWorkflow: PARAMETERIZED_PLANAR_ROUND_FILES.bestWorkflow,
      bestCandidate: {
        promptSimilarityScore: 45,
        styleConsistencyScore: 38,
        review: PARAMETERIZED_PLANAR_ROUND_FILES.bestReview
      },
      latestFailedWorkflow: PARAMETERIZED_PLANAR_ROUND_FILES.latestFailedWorkflow,
      latestFailedReview: PARAMETERIZED_PLANAR_ROUND_FILES.latestFailedReview,
      outputResolution: [640, 640]
    },
    unavailableReason: parameterizedFilesAvailable
      ? 'Three calibration cycles failed the 85-point gate. Manual material-reference intervention is required before another run.'
      : 'Parameterized geometry assets or audit reports are missing.',
    policy: 'prop_only_no_cross_agent_access',
    approval: {
      complete: false,
      approvedBy: '',
      approvedAt: '',
      workflowThreshold: 85,
      finalThreshold: 85,
      promptSimilarityScore: 45,
      styleConsistencyScore: 38,
      workflowScore: null,
      failureCount: 3,
      manualTakeoverRequired: true,
      calibrationCycles: [
        {
          candidate: 'geometry_photoreal_v2',
          promptSimilarityScore: 22,
          styleConsistencyScore: 18,
          review: 'logs/prop-geometry-photoreal-v2-review.json'
        },
        {
          candidate: 'geometry_photoreal_v3',
          promptSimilarityScore: 45,
          styleConsistencyScore: 38,
          review: 'logs/prop-geometry-photoreal-v3-review.json'
        },
        {
          candidate: 'geometry_photoreal_v4',
          promptSimilarityScore: 12,
          styleConsistencyScore: 35,
          review: 'logs/prop-geometry-photoreal-v4-review.json'
        }
      ],
      hardFailures: [
        'current SD1.5 checkpoint retains CGI material bias',
        'local depth ControlNet safetensors is truncated by 574118159 bytes',
        'whole-object photographic IP-Adapter reference leaks dial and decorative content'
      ]
    },
    isolation: {
      foreignAgentDataAllowed: false,
      characterAssetsAllowed: false,
      sceneAssetsAllowed: false,
      sharedInputs: ['frozen_style_bible']
    },
    processingOrder: [
      'geometry_class_selection',
      'parameterized_mesh_generation',
      'independent_orthographic_control_passes',
      'isolated_comfy_material_pass',
      'critic_gate',
      'manual_takeover_after_three_failures'
    ]
  };
  return [legacyTool, parameterizedTool];
}

function propToolManifest(inventory = {}) {
  const nodeNames = new Set(inventory.nodeNames || []);
  const missingNodes = REQUIRED_PROP_NODES.filter((name) => !nodeNames.has(name));
  const refineCheckpoint = choosePropRefineCheckpoint(inventory.checkpoints);
  const inputImages = new Set(inventory.capabilities?.ipAdapter?.inputImages || []);
  const requiredTemplateImages = Object.values(PLANAR_ROUND_TEMPLATE_INPUTS)
    .flatMap((group) => Object.values(group));
  const missingTemplateImages = requiredTemplateImages.filter((name) => !inputImages.has(name));
  const available = Boolean(refineCheckpoint && missingNodes.length === 0 && missingTemplateImages.length === 0);
  const currentTool = {
    id: PROP_TOOL_IDS.TURNAROUND_HYBRID,
    owner: PROP_AGENT_KEY,
    name: '道具独立低降噪三视图与遮罩材质 DAG',
    purpose: '仅处理 planar_round 道具；正面、侧面、背面分别读取独立几何底板，在同一专属 DAG 内低降噪写实化，并用冻结的共享材质层和独立遮罩完成一致的黄铜做旧。',
    outputViews: ['front', 'side', 'back'],
    available,
    dispatchable: false,
    status: available ? 'calibrating' : 'blocked',
    requirements: [...REQUIRED_PROP_NODES, '写实 SD1.5 checkpoint', ...requiredTemplateImages],
    resources: {
      checkpoint: refineCheckpoint,
      refineCheckpoint,
      geometryClasses: [...SUPPORTED_PROP_GEOMETRY_CLASSES],
      templateInputs: PLANAR_ROUND_TEMPLATE_INPUTS,
      approvedSeed: 2026071831,
      outputResolution: [640, 640]
    },
    unavailableReason: !refineCheckpoint
      ? '没有识别到道具写实化 checkpoint。'
      : missingNodes.length
        ? `缺少道具工作流节点：${missingNodes.join('、')}。`
        : missingTemplateImages.length
          ? `ComfyUI input 缺少已批准模板：${missingTemplateImages.join('、')}。`
          : '',
    policy: 'prop_only_no_cross_agent_access',
    approval: {
      complete: false,
      approvedBy: '',
      approvedAt: '',
      workflowThreshold: 85,
      finalThreshold: 85,
      promptSimilarityScore: null,
      styleConsistencyScore: null,
      workflowScore: null,
      hardFailures: ['仿真人风格未获人工确认'],
      evidence: PROP_APPROVAL_EVIDENCE
    },
    isolation: {
      foreignAgentDataAllowed: false,
      characterAssetsAllowed: false,
      sceneAssetsAllowed: false,
      sharedInputs: ['frozen_style_bible']
    },
    processingOrder: [
      'geometry_class_selection',
      'independent_front_img2img',
      'independent_side_img2img',
      'independent_back_img2img',
      'masked_shared_material_finish',
      'critic_gate'
    ]
  };
  return [currentTool, legacyPropToolManifest(inventory)[1]];
}

function selectPropTool({ caller, inventory, requestedToolId, geometryClass, allowCalibration = false }) {
  assertPropToolAccess(caller);
  const manifest = propToolManifest(inventory);
  const requested = requestedToolId
    ? manifest.find((tool) => tool.id === requestedToolId)
    : manifest.find((tool) => tool.id === PROP_TOOL_IDS.TURNAROUND_HYBRID);
  if (!requested) throw new Error(`道具 Agent 请求了未知工具：${requestedToolId || '未指定'}。`);
  if (requested.owner !== PROP_AGENT_KEY) throw new Error('道具工具所有者不匹配。');
  const normalizedGeometryClass = String(geometryClass || '').trim();
  if (!normalizedGeometryClass) throw new Error('道具任务缺少 geometryClass，禁止在未分类时调用专属模板。');
  if (!requested.resources.geometryClasses.includes(normalizedGeometryClass)) {
    throw new Error(`道具工作流不支持 geometryClass=${normalizedGeometryClass}；当前只批准 planar_round，必须人工接管或使用后续独立工具。`);
  }
  if (!requested.available) {
    throw new Error(requested.unavailableReason || '道具工作流缺少本机运行资源。');
  }
  if (!requested.dispatchable && !allowCalibration) {
    if (requested.status === 'manual_takeover') {
      throw new Error('Parameterized prop geometry reached three failed critic cycles and now requires manual takeover; the controller may inspect it but must not dispatch it.');
    }
    throw new Error('道具三视图工作流仍在校准，达到 85 分前不能由主控正式分派。');
  }
  return requested;
}

function requireString(value, label) {
  const normalized = String(value || '').trim();
  if (!normalized) throw new Error(`道具工作流缺少 ${label}。`);
  return normalized;
}

function boundedNumber(value, fallback, min, max) {
  const number = Number(value);
  return Math.max(min, Math.min(max, Number.isFinite(number) ? number : fallback));
}

function normalizedPrefix(value) {
  const prefix = requireString(value, '输出前缀').replace(/\\/g, '/');
  if (prefix.includes('..')) throw new Error('道具输出前缀不能包含路径回退。');
  return prefix;
}

function boardNegativePrompt(value) {
  const cleaned = requireString(value, '负向提示词')
    .replace(/\bduplicate subject\b/gi, '')
    .replace(/\bmultiple objects\b/gi, '')
    .replace(/\bcollage\b/gi, '')
    .replace(/\bcontact sheet\b/gi, '')
    .replace(/\bmultiple panels\b/gi, '')
    .replace(/\bsplit screen\b/gi, '')
    .replace(/,\s*,/g, ',')
    .replace(/^\s*,|,\s*$/g, '')
    .trim();
  return [
    cleaned,
    'more than three views',
    'fewer than three views',
    'repeated front view',
    'three front views',
    'three-quarter view',
    'top-down view',
    'overhead view',
    'dramatic perspective',
    'different object design between views',
    'inconsistent material',
    'hands',
    'people',
    'readable labels',
    'watermark'
  ].filter(Boolean).join(', ');
}

function tiledVaeInputs(samplesOrPixels, vae, mode) {
  return {
    [mode === 'encode' ? 'pixels' : 'samples']: samplesOrPixels,
    vae,
    tile_size: 512,
    overlap: 64,
    temporal_size: 64,
    temporal_overlap: 8
  };
}

function buildPropAnchorCandidatesWorkflow({
  caller,
  checkpoint,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  seed = 2026071701,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 30,
  cfg = 6.2,
  candidateCount = 4
}) {
  assertPropToolAccess(caller);
  const ckptName = requireString(checkpoint, '道具母图 checkpoint');
  const positive = requireString(positivePrompt, '母图正向提示词');
  const negative = requireString(negativePrompt, '母图负向提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const count = Math.trunc(boundedNumber(candidateCount, 4, 1, 6));
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['1', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          '(no people and no living beings:1.5)',
          'strict dead-on front elevation',
          'camera exactly perpendicular to the front face at object mid-height',
          'entire object and all attached parts fully inside frame with generous margin',
          'single closed assembled object',
          'centered symmetrical composition',
          'plain seamless warm gray studio background',
          'soft even product lighting',
          'no perspective distortion',
          positive
        ].join(', ')
      }
    },
    '3': {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['1', 1],
        text: [
          'nsfw',
          'nude',
          'naked',
          'topless',
          'exposed breasts',
          'nipples',
          'genitalia',
          'lingerie',
          'underwear',
          'erotic',
          'pornographic',
          'fetish',
          'suggestive pose',
          'person',
          'people',
          'woman',
          'man',
          'girl',
          'boy',
          'child',
          'face',
          'body',
          'skin',
          'human',
          'human model',
          'fashion photo',
          negative,
          'cropped object',
          'object touching frame',
          'macro close-up',
          'top-down',
          'overhead',
          'three-quarter view',
          'diagonal camera',
          'open object',
          'disassembled parts',
          'exploded view',
          'multiple objects',
          'duplicate object',
          'dramatic shadow',
          'text',
          'numbers',
          'logo',
          'watermark'
        ].join(', ')
      }
    }
  };
  for (let index = 0; index < count; index += 1) {
    const base = 10 + index * 10;
    workflow[String(base)] = {
      class_type: 'EmptyLatentImage',
      inputs: { width: 640, height: 640, batch_size: 1 }
    };
    workflow[String(base + 1)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: [String(base), 0],
        seed: (safeSeed + index * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(steps, 30, 20, 38)),
        cfg: boundedNumber(cfg, 6.2, 4.5, 8),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: 1
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 1), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 3)] = {
      class_type: 'SaveImage',
      inputs: {
        images: [String(base + 2), 0],
        filename_prefix: `${prefix}_anchor_candidate_${index + 1}`
      }
    };
  }
  return workflow;
}

function buildPropIndependentViewsWorkflow({
  caller,
  checkpoint,
  anchorImage,
  ipAdapterModel,
  clipVisionModel,
  positivePrompt,
  negativePrompt,
  consistencyPrompt,
  filenamePrefix,
  seed = 2026071721,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 30,
  cfg = 6.2,
  adapterWeight = 0.38
}) {
  assertPropToolAccess(caller);
  const ckptName = requireString(checkpoint, '道具视图 checkpoint');
  const inputImage = requireString(anchorImage, '已批准道具正面母图').replace(/\\/g, '/');
  if (inputImage.includes('..') || /^[a-z]:/i.test(inputImage)) {
    throw new Error('道具正面母图必须是 ComfyUI input 目录内的相对文件名。');
  }
  const adapterName = requireString(ipAdapterModel, 'IP-Adapter 模型');
  const clipName = requireString(clipVisionModel, 'CLIP Vision 模型');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const safeNegative = [
    'nsfw', 'nude', 'naked', 'topless', 'lingerie', 'underwear', 'erotic', 'pornographic',
    'person', 'people', 'woman', 'man', 'girl', 'boy', 'child', 'face', 'body', 'skin',
    'human', 'human model', 'hand', 'wrist', 'fashion photo',
    'cropped object', 'object touching frame', 'macro close-up', 'top-down', 'overhead',
    'three-quarter view', 'diagonal camera', 'disassembled parts', 'exploded view',
    'multiple objects', 'duplicate object', 'text', 'logo', 'watermark',
    negative
  ].join(', ');
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': { class_type: 'LoadImage', inputs: { image: inputImage } },
    '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: `${prefix}_front` } },
    '4': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipName } },
    '5': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: adapterName } },
    '6': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['1', 0],
        ipadapter: ['5', 0],
        image: ['2', 0],
        weight: boundedNumber(adapterWeight, 0.38, 0.25, 0.5),
        weight_type: 'style transfer precise',
        combine_embeds: 'average',
        start_at: 0,
        end_at: 0.55,
        embeds_scaling: 'V only',
        clip_vision: ['4', 0]
      }
    },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: safeNegative } }
  };
  const views = [
    {
      view: 'side',
      prompt: [
        '(strict 90-degree left side orthographic product view:1.6)',
        '(true thin side profile and case thickness clearly visible:1.5)',
        'front dial is edge-on and not readable',
        'camera exactly perpendicular to the object side at mid-height'
      ].join(', ')
    },
    {
      view: 'back',
      prompt: [
        '(strict 180-degree back orthographic product view:1.6)',
        '(complete rear construction clearly visible:1.5)',
        'front dial is fully hidden',
        'camera exactly perpendicular to the object rear at mid-height'
      ].join(', ')
    }
  ];
  views.forEach(({ view, prompt }, index) => {
    const base = 20 + index * 10;
    workflow[String(base)] = {
      class_type: 'EmptyLatentImage',
      inputs: { width: 640, height: 640, batch_size: 1 }
    };
    workflow[String(base + 1)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['1', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          '(no people and no living beings:1.5)',
          prompt,
          'entire object and all attached parts fully inside frame with generous margin',
          'single closed assembled object',
          'centered composition',
          'plain seamless warm gray studio background',
          'soft even product lighting',
          positive,
          consistency
        ].join(', ')
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['6', 0],
        positive: [String(base + 1), 0],
        negative: ['7', 0],
        latent_image: [String(base), 0],
        seed: (safeSeed + index * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(steps, 30, 20, 38)),
        cfg: boundedNumber(cfg, 6.2, 4.5, 8),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: 1
      }
    };
    workflow[String(base + 3)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 2), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 4)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 3), 0], filename_prefix: `${prefix}_${view}` }
    };
  });
  return workflow;
}

function buildPropGuidedIndependentViewsWorkflow({
  caller,
  checkpoint,
  anchorImage,
  sideGuideImage,
  backGuideImage,
  ipAdapterModel,
  clipVisionModel,
  cannyControlNet,
  positivePrompt,
  negativePrompt,
  consistencyPrompt,
  filenamePrefix,
  seed = 2026071731,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 30,
  cfg = 6.2,
  adapterWeight = 0.48,
  controlStrength = 1.1
}) {
  assertPropToolAccess(caller);
  const relativeInput = (value, label) => {
    const normalized = requireString(value, label).replace(/\\/g, '/');
    if (normalized.includes('..') || /^[a-z]:/i.test(normalized)) {
      throw new Error(`${label}必须是 ComfyUI input 目录内的相对文件名。`);
    }
    return normalized;
  };
  const ckptName = requireString(checkpoint, '道具视图 checkpoint');
  const anchor = relativeInput(anchorImage, '已批准道具正面母图');
  const sideGuide = relativeInput(sideGuideImage, '道具侧面几何模板');
  const backGuide = relativeInput(backGuideImage, '道具背面几何模板');
  const adapterName = requireString(ipAdapterModel, 'IP-Adapter 模型');
  const clipName = requireString(clipVisionModel, 'CLIP Vision 模型');
  const controlName = requireString(cannyControlNet, 'Canny ControlNet 模型');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const safeNegative = [
    'nsfw', 'nude', 'naked', 'topless', 'lingerie', 'underwear', 'erotic', 'pornographic',
    'person', 'people', 'woman', 'man', 'girl', 'boy', 'child', 'face', 'body', 'skin',
    'human', 'human model', 'hand', 'wrist', 'fashion photo',
    'wall clock', 'large clock', 'mounted clock', 'clock on wall', 'building clock',
    'cropped object', 'object touching frame', 'macro close-up', 'top-down', 'overhead',
    'three-quarter view', 'diagonal camera', 'disassembled parts', 'exploded view',
    'multiple objects', 'duplicate object', 'text', 'logo', 'watermark',
    negative
  ].join(', ');
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': { class_type: 'LoadImage', inputs: { image: anchor } },
    '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: `${prefix}_front` } },
    '4': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipName } },
    '5': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: adapterName } },
    '6': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['1', 0],
        ipadapter: ['5', 0],
        image: ['2', 0],
        weight: boundedNumber(adapterWeight, 0.48, 0.35, 0.65),
        weight_type: 'style transfer precise',
        combine_embeds: 'average',
        start_at: 0,
        end_at: 0.7,
        embeds_scaling: 'V only',
        clip_vision: ['4', 0]
      }
    },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: safeNegative } },
    '8': { class_type: 'ControlNetLoader', inputs: { control_net_name: controlName } }
  };
  const views = [
    {
      view: 'side',
      guide: sideGuide,
      strength: boundedNumber(controlStrength, 1.1, 0.8, 1.4),
      prompt: [
        '(strict 90-degree left side orthographic product view:1.7)',
        '(true thin side profile and pocket-watch case thickness clearly visible:1.6)',
        '(small handheld five-centimeter pocket watch:1.4)',
        'front dial edge-on and not readable',
        'crown and hanging bow visible at the top'
      ].join(', ')
    },
    {
      view: 'back',
      guide: backGuide,
      strength: boundedNumber(controlStrength - 0.05, 1.05, 0.8, 1.4),
      prompt: [
        '(strict 180-degree back orthographic product view:1.7)',
        '(complete circular pocket-watch rear caseback clearly visible:1.6)',
        '(small handheld five-centimeter pocket watch:1.4)',
        'front dial fully hidden',
        'crown and hanging bow visible at the top'
      ].join(', ')
    }
  ];
  views.forEach(({ view, guide, strength, prompt }, index) => {
    const base = 20 + index * 20;
    workflow[String(base)] = { class_type: 'LoadImage', inputs: { image: guide } };
    workflow[String(base + 1)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['1', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          '(no people and no living beings:1.5)',
          prompt,
          'entire object and all attached parts fully inside frame with generous margin',
          'centered composition',
          'plain seamless warm gray studio background',
          'soft even product lighting',
          positive,
          consistency
        ].join(', ')
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: [String(base + 1), 0],
        negative: ['7', 0],
        control_net: ['8', 0],
        image: [String(base), 0],
        strength,
        start_percent: 0,
        end_percent: 0.82,
        vae: ['1', 2]
      }
    };
    workflow[String(base + 3)] = {
      class_type: 'EmptyLatentImage',
      inputs: { width: 640, height: 640, batch_size: 1 }
    };
    workflow[String(base + 4)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['6', 0],
        positive: [String(base + 2), 0],
        negative: [String(base + 2), 1],
        latent_image: [String(base + 3), 0],
        seed: (safeSeed + index * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(steps, 30, 20, 38)),
        cfg: boundedNumber(cfg, 6.2, 4.5, 8),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: 1
      }
    };
    workflow[String(base + 5)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 4), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 6)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 5), 0], filename_prefix: `${prefix}_${view}` }
    };
  });
  return workflow;
}

function buildPropGuidedImg2ImgViewsWorkflow({
  caller,
  checkpoint,
  anchorImage,
  sideBaseImage,
  backBaseImage,
  sideGuideImage,
  backGuideImage,
  ipAdapterModel,
  clipVisionModel,
  cannyControlNet,
  positivePrompt,
  negativePrompt,
  consistencyPrompt,
  filenamePrefix,
  seed = 2026071741,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 22,
  cfg = 5.6,
  denoise = 0.28,
  adapterWeight = 0.52,
  controlStrength = 1.15
}) {
  assertPropToolAccess(caller);
  const relativeInput = (value, label) => {
    const normalized = requireString(value, label).replace(/\\/g, '/');
    if (normalized.includes('..') || /^[a-z]:/i.test(normalized)) {
      throw new Error(`${label}必须是 ComfyUI input 目录内的相对文件名。`);
    }
    return normalized;
  };
  const ckptName = requireString(checkpoint, '道具低降噪细化 checkpoint');
  const anchor = relativeInput(anchorImage, '已批准道具正面母图');
  const sideBase = relativeInput(sideBaseImage, '道具侧面底板');
  const backBase = relativeInput(backBaseImage, '道具背面底板');
  const sideGuide = relativeInput(sideGuideImage, '道具侧面几何模板');
  const backGuide = relativeInput(backGuideImage, '道具背面几何模板');
  const adapterName = requireString(ipAdapterModel, 'IP-Adapter 模型');
  const clipName = requireString(clipVisionModel, 'CLIP Vision 模型');
  const controlName = requireString(cannyControlNet, 'Canny ControlNet 模型');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const commonNegative = [
    'nsfw', 'nude', 'naked', 'topless', 'lingerie', 'underwear', 'erotic', 'pornographic',
    'person', 'people', 'woman', 'man', 'girl', 'boy', 'child', 'face', 'body', 'skin',
    'human', 'human model', 'hand', 'wrist', 'fashion photo',
    'wall clock', 'large clock', 'mounted clock', 'clock on wall', 'building clock',
    'gemstone', 'jewel', 'diamond', 'ruby', 'sapphire', 'blue stone',
    'Roman numerals', 'clock dial', 'watch dial', 'watch hands', 'hour markers',
    'dial ring', 'bezel ring', 'inner concentric ring', 'two-tone metal', 'chrome', 'silver accent',
    'red mark', 'stray colored mark',
    'ornate sunburst', 'baroque decoration', 'black background', 'striped background',
    'high saturation', 'mirror polish', 'dramatic specular', 'hard shadow',
    'cropped object', 'object touching frame', 'macro close-up', 'top-down', 'overhead',
    'three-quarter view', 'diagonal camera', 'disassembled parts', 'exploded view',
    'multiple objects', 'duplicate object', 'text', 'logo', 'watermark',
    negative
  ].join(', ');
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': { class_type: 'LoadImage', inputs: { image: anchor } },
    '3': { class_type: 'SaveImage', inputs: { images: ['2', 0], filename_prefix: `${prefix}_front` } },
    '4': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipName } },
    '5': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: adapterName } },
    '6': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['1', 0],
        ipadapter: ['5', 0],
        image: ['2', 0],
        weight: boundedNumber(adapterWeight, 0.52, 0.4, 0.7),
        weight_type: 'style transfer precise',
        combine_embeds: 'average',
        start_at: 0,
        end_at: 0.72,
        embeds_scaling: 'V only',
        clip_vision: ['4', 0]
      }
    },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: commonNegative } },
    '8': { class_type: 'ControlNetLoader', inputs: { control_net_name: controlName } }
  };
  const views = [
    {
      view: 'side',
      baseImage: sideBase,
      guideImage: sideGuide,
      prompt: [
        'RAW photorealistic small handheld antique brass pocket watch',
        'strict 90-degree left side orthographic product view',
        'thin closed case edge profile with believable five-millimeter thickness',
        'single aged brass case edge with clearly visible ribbed crown and circular hanging bow at the top',
        'no dial no markings no jewelry',
        'matte oxidized brass with restrained highlight',
        'uniform warm brown studio background',
        'soft diffuse product light'
      ].join(', ')
    },
    {
      view: 'back',
      baseImage: backBase,
      guideImage: backGuide,
      prompt: [
        'RAW photorealistic small handheld antique brass pocket watch',
        'strict 180-degree back orthographic product view',
        'plain solid closed circular rear caseback',
        'plain uninterrupted brushed metal rear surface with restrained edge wear only and no inner ring',
        'clearly visible ribbed crown and circular hanging bow at the top',
        'no dial no numerals no gemstone no ornate decoration',
        'matte oxidized brass with restrained highlight',
        'uniform warm brown studio background',
        'soft diffuse product light'
      ].join(', ')
    }
  ];
  views.forEach(({ view, baseImage, guideImage, prompt }, index) => {
    const base = 20 + index * 20;
    workflow[String(base)] = { class_type: 'LoadImage', inputs: { image: baseImage } };
    workflow[String(base + 1)] = {
      class_type: 'VAEEncodeTiled',
      inputs: tiledVaeInputs([String(base), 0], ['1', 2], 'encode')
    };
    workflow[String(base + 2)] = { class_type: 'LoadImage', inputs: { image: guideImage } };
    workflow[String(base + 3)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['1', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          '(no people and no living beings:1.5)',
          prompt,
          positive,
          consistency
        ].join(', ')
      }
    };
    workflow[String(base + 4)] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: [String(base + 3), 0],
        negative: ['7', 0],
        control_net: ['8', 0],
        image: [String(base + 2), 0],
        strength: boundedNumber(controlStrength - index * 0.05, 1.15, 0.85, 1.4),
        start_percent: 0,
        end_percent: 0.85,
        vae: ['1', 2]
      }
    };
    workflow[String(base + 5)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['6', 0],
        positive: [String(base + 4), 0],
        negative: [String(base + 4), 1],
        latent_image: [String(base + 1), 0],
        seed: (safeSeed + index * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(steps, 22, 14, 30)),
        cfg: boundedNumber(cfg, 5.6, 4.5, 7),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: boundedNumber(denoise, 0.28, 0.15, 0.38)
      }
    };
    workflow[String(base + 6)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 5), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 7)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 6), 0], filename_prefix: `${prefix}_${view}` }
    };
  });
  return workflow;
}

function buildPropTemplateDrivenViewsWorkflow({
  caller,
  checkpoint,
  frontBaseImage,
  sideBaseImage,
  backBaseImage,
  frontGuideImage,
  sideGuideImage,
  backGuideImage,
  ipAdapterModel,
  clipVisionModel,
  cannyControlNet,
  detailLora,
  positivePrompt,
  negativePrompt,
  consistencyPrompt,
  filenamePrefix,
  seed = 2026071751,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 22,
  cfg = 5.5,
  denoise = 0.27,
  adapterWeight = 0.56,
  controlStrength = 1.15,
  detailLoraStrength = 0.3,
  sharpenAlpha = 1.15,
  contrastFactor = 1.08
}) {
  assertPropToolAccess(caller);
  const detailStrength = boundedNumber(detailLoraStrength, 0.3, 0.1, 0.65);
  const relativeInput = (value, label) => {
    const normalized = requireString(value, label).replace(/\\/g, '/');
    if (normalized.includes('..') || /^[a-z]:/i.test(normalized)) {
      throw new Error(`${label}必须是 ComfyUI input 目录内的相对文件名。`);
    }
    return normalized;
  };
  const ckptName = requireString(checkpoint, '道具模板细化 checkpoint');
  const inputs = {
    frontBase: relativeInput(frontBaseImage, '道具正面底板'),
    sideBase: relativeInput(sideBaseImage, '道具侧面底板'),
    backBase: relativeInput(backBaseImage, '道具背面底板'),
    frontGuide: relativeInput(frontGuideImage, '道具正面几何模板'),
    sideGuide: relativeInput(sideGuideImage, '道具侧面几何模板'),
    backGuide: relativeInput(backGuideImage, '道具背面几何模板')
  };
  const adapterName = requireString(ipAdapterModel, 'IP-Adapter 模型');
  const clipName = requireString(clipVisionModel, 'CLIP Vision 模型');
  const controlName = requireString(cannyControlNet, 'Canny ControlNet 模型');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const commonNegative = [
    'nsfw', 'nude', 'naked', 'topless', 'lingerie', 'underwear', 'erotic', 'pornographic',
    'person', 'people', 'woman', 'man', 'girl', 'boy', 'child', 'face', 'body', 'skin',
    'human', 'human model', 'hand', 'wrist', 'fashion photo',
    'wall clock', 'large clock', 'mounted clock', 'clock on wall', 'building clock',
    'gemstone', 'jewel', 'diamond', 'ruby', 'sapphire', 'blue stone',
    'Roman numerals', 'clock dial', 'watch dial', 'watch hands', 'hour markers',
    'ornate sunburst', 'baroque decoration', 'black background', 'striped background',
    'high saturation', 'mirror polish', 'dramatic specular', 'hard shadow',
    'cropped object', 'object touching frame', 'macro close-up', 'top-down', 'overhead',
    'three-quarter view', 'diagonal camera', 'disassembled parts', 'exploded view',
    'multiple objects', 'duplicate object', 'text', 'logo', 'watermark',
    negative
  ].join(', ');
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '90': {
      class_type: 'LoraLoader',
      inputs: {
        model: ['1', 0],
        clip: ['1', 1],
        lora_name: requireString(detailLora, 'prop material detail LoRA'),
        strength_model: detailStrength,
        strength_clip: Math.min(detailStrength, 0.2)
      }
    },
    '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['90', 1], text: commonNegative } },
    '3': { class_type: 'ControlNetLoader', inputs: { control_net_name: controlName } },
    '4': { class_type: 'LoadImage', inputs: { image: inputs.frontBase } },
    '5': {
      class_type: 'VAEEncodeTiled',
      inputs: tiledVaeInputs(['4', 0], ['1', 2], 'encode')
    },
    '6': { class_type: 'LoadImage', inputs: { image: inputs.frontGuide } },
    '7': {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['90', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          '(strict dead-on front orthographic product view:1.6)',
          '(plain solid closed circular front lid:1.5)',
          '(one single diagonal scratch from upper right to lower left:1.4)',
          'small handheld five-centimeter antique pocket watch',
          'crown and circular hanging bow at the top',
          'no dial no numerals no gemstone no ornate decoration',
          'matte oxidized brass with restrained highlight',
          'uniform warm gray studio background',
          'soft diffuse product light',
          positive,
          consistency
        ].join(', ')
      }
    },
    '8': {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: ['7', 0],
        negative: ['2', 0],
        control_net: ['3', 0],
        image: ['6', 0],
        strength: boundedNumber(controlStrength, 1.15, 0.85, 1.4),
        start_percent: 0,
        end_percent: 0.85,
        vae: ['1', 2]
      }
    },
    '9': {
      class_type: 'KSampler',
      inputs: {
        model: ['90', 0],
        positive: ['8', 0],
        negative: ['8', 1],
        latent_image: ['5', 0],
        seed: safeSeed,
        steps: Math.trunc(boundedNumber(steps, 22, 14, 30)),
        cfg: boundedNumber(cfg, 5.5, 4.5, 7),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: boundedNumber(denoise, 0.27, 0.15, 0.38)
      }
    },
    '10': {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs(['9', 0], ['1', 2], 'decode')
    },
    '80': {
      class_type: 'ImageSharpen',
      inputs: {
        image: ['10', 0],
        sharpen_radius: 2,
        sigma: 1.0,
        alpha: boundedNumber(sharpenAlpha, 1.15, 0, 2.5)
      }
    },
    '81': {
      class_type: 'AdjustContrast',
      inputs: {
        images: ['80', 0],
        factor: boundedNumber(contrastFactor, 1.08, 0.8, 1.35)
      }
    },
    '11': { class_type: 'SaveImage', inputs: { images: ['81', 0], filename_prefix: `${prefix}_front` } },
    '12': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipName } },
    '13': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: adapterName } },
    '14': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['90', 0],
        ipadapter: ['13', 0],
        image: ['81', 0],
        weight: boundedNumber(adapterWeight, 0.56, 0.42, 0.7),
        weight_type: 'style transfer precise',
        combine_embeds: 'average',
        start_at: 0,
        end_at: 0.72,
        embeds_scaling: 'V only',
        clip_vision: ['12', 0]
      }
    }
  };
  const views = [
    {
      view: 'side',
      baseImage: inputs.sideBase,
      guideImage: inputs.sideGuide,
      prompt: [
        '(strict 90-degree left side orthographic product view:1.7)',
        '(thin closed case edge profile with believable five-millimeter thickness:1.6)',
        'small handheld antique pocket watch',
        'single aged brass case edge with clearly visible ribbed crown and circular hanging bow at the top',
        'no dial no markings no jewelry',
        'matte oxidized brass with restrained highlight',
        'uniform warm gray studio background',
        'soft diffuse product light'
      ].join(', ')
    },
    {
      view: 'back',
      baseImage: inputs.backBase,
      guideImage: inputs.backGuide,
      prompt: [
        '(strict 180-degree back orthographic product view:1.7)',
        '(plain solid closed circular rear caseback:1.6)',
        'small handheld antique pocket watch',
        'plain uninterrupted brushed metal rear surface with restrained edge wear only and no inner ring',
        'clearly visible ribbed crown and circular hanging bow at the top',
        'no dial no numerals no gemstone no ornate decoration',
        'matte oxidized brass with restrained highlight',
        'uniform warm gray studio background',
        'soft diffuse product light'
      ].join(', ')
    }
  ];
  views.forEach(({ view, baseImage, guideImage, prompt }, index) => {
    const base = 20 + index * 20;
    workflow[String(base)] = { class_type: 'LoadImage', inputs: { image: baseImage } };
    workflow[String(base + 1)] = {
      class_type: 'VAEEncodeTiled',
      inputs: tiledVaeInputs([String(base), 0], ['1', 2], 'encode')
    };
    workflow[String(base + 2)] = { class_type: 'LoadImage', inputs: { image: guideImage } };
    workflow[String(base + 3)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['90', 1],
        text: [
          '(object-only commercial catalog photograph:1.5)',
          '(one complete isolated inanimate prop:1.5)',
          prompt,
          positive,
          consistency
        ].join(', ')
      }
    };
    workflow[String(base + 4)] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: [String(base + 3), 0],
        negative: ['2', 0],
        control_net: ['3', 0],
        image: [String(base + 2), 0],
        strength: boundedNumber(controlStrength - index * 0.05, 1.15, 0.85, 1.4),
        start_percent: 0,
        end_percent: 0.85,
        vae: ['1', 2]
      }
    };
    workflow[String(base + 5)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['14', 0],
        positive: [String(base + 4), 0],
        negative: [String(base + 4), 1],
        latent_image: [String(base + 1), 0],
        seed: (safeSeed + (index + 1) * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(steps, 22, 14, 30)),
        cfg: boundedNumber(cfg, 5.5, 4.5, 7),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: boundedNumber(denoise, 0.27, 0.15, 0.38)
      }
    };
    workflow[String(base + 6)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 5), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 8)] = {
      class_type: 'ImageSharpen',
      inputs: {
        image: [String(base + 6), 0],
        sharpen_radius: 2,
        sigma: 1.0,
        alpha: boundedNumber(sharpenAlpha, 1.15, 0, 2.5)
      }
    };
    workflow[String(base + 9)] = {
      class_type: 'AdjustContrast',
      inputs: {
        images: [String(base + 8), 0],
        factor: boundedNumber(contrastFactor, 1.08, 0.8, 1.35)
      }
    };
    workflow[String(base + 7)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 9), 0], filename_prefix: `${prefix}_${view}` }
    };
  });
  return workflow;
}

function buildPropPhotorealPlanarRoundWorkflow({
  caller,
  geometryClass,
  checkpoint,
  positivePrompt,
  negativePrompt,
  consistencyPrompt,
  filenamePrefix,
  baseImages = PLANAR_ROUND_TEMPLATE_INPUTS.bases,
  materialImages = PLANAR_ROUND_TEMPLATE_INPUTS.materials,
  materialMasks = PLANAR_ROUND_TEMPLATE_INPUTS.masks,
  seed = 2026071831,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  steps = 18,
  cfg = 5.4,
  denoise = 0.28,
  colorTransferStrength = 0.14,
  materialBlendFactor = 0.42,
  contrastFactor = 0.97
}) {
  assertPropToolAccess(caller);
  if (String(geometryClass || '').trim() !== 'planar_round') {
    throw new Error('已批准的道具工作流只允许 geometryClass=planar_round。');
  }
  const relativeInput = (value, label) => {
    const normalized = requireString(value, label).replace(/\\/g, '/');
    if (normalized.includes('..') || /^[a-z]:/i.test(normalized)) {
      throw new Error(`${label}必须是 ComfyUI input 目录内的相对文件名。`);
    }
    return normalized;
  };
  const ckptName = requireString(checkpoint, '道具写实化 checkpoint');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const templates = {};
  for (const view of ['front', 'side', 'back']) {
    templates[view] = {
      base: relativeInput(baseImages?.[view], `${view} 几何底板`),
      material: relativeInput(materialImages?.[view], `${view} 材质层`),
      mask: relativeInput(materialMasks?.[view], `${view} 材质遮罩`)
    };
  }
  const safeNegative = [
    'nsfw', 'person', 'people', 'woman', 'man', 'face', 'body', 'skin', 'hand', 'wrist',
    'wall clock', 'watch dial', 'clock dial', 'clock hand', 'watch hands', 'sunburst pattern',
    'radial lines', 'numerals', 'hour markers', 'tick marks', 'gemstone', 'jewel',
    'two-tone material', 'chrome part', 'silver part', 'red mark', 'colored mark',
    'black outline', 'ink outline', 'line art', 'vector art', 'cartoon', 'anime',
    'plastic', 'mirror polish', 'hard shadow', 'dramatic perspective', 'top-down',
    'multiple objects', 'text', 'logo', 'watermark', 'blurry', negative
  ].join(', ');
  const commonPrompt = [
    '(RAW semi-photorealistic product photograph:1.4)',
    '(real PBR aged material:1.3)',
    'one complete isolated closed planar-round prop',
    'single coherent case connector crown and hanging bow construction',
    'softly mottled satin surface with faint fine brushing',
    'continuous low-contrast wear on the darkened outer rim',
    'uniform warm gray seamless background',
    'soft diffuse product lighting',
    'complete centered object with generous margin',
    positive,
    consistency
  ].join(', ');
  const viewPrompts = {
    front: `${commonPrompt}, strict dead-on front orthographic view, plain uninterrupted closed front face, no dial and no inner ring`,
    side: `${commonPrompt}, strict 90-degree left side orthographic edge view, the round case correctly appears as one narrow vertical capsule silhouette with believable thickness, no front face visible`,
    back: `${commonPrompt}, strict 180-degree back orthographic view, plain uninterrupted solid rear caseback, no dial and no inner ring`
  };
  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: safeNegative } }
  };
  ['front', 'side', 'back'].forEach((view, index) => {
    const base = 10 + index * 20;
    workflow[String(base)] = { class_type: 'LoadImage', inputs: { image: templates[view].base } };
    workflow[String(base + 1)] = {
      class_type: 'VAEEncodeTiled',
      inputs: tiledVaeInputs([String(base), 0], ['1', 2], 'encode')
    };
    workflow[String(base + 2)] = {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['1', 1], text: viewPrompts[view] }
    };
    workflow[String(base + 3)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: [String(base + 2), 0],
        negative: ['2', 0],
        latent_image: [String(base + 1), 0],
        seed: safeSeed,
        steps: Math.trunc(boundedNumber(steps, 18, 14, 24)),
        cfg: boundedNumber(cfg, 5.4, 4.5, 6.5),
        sampler_name: requireString(samplerName, '采样器'),
        scheduler: requireString(scheduler, '调度器'),
        denoise: boundedNumber(denoise, 0.28, 0.22, 0.31)
      }
    };
    workflow[String(base + 4)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 3), 0], ['1', 2], 'decode')
    };
    workflow[String(base + 5)] = {
      class_type: 'ColorTransfer',
      inputs: {
        image_target: [String(base + 4), 0],
        image_ref: [String(base), 0],
        method: 'reinhard_lab',
        source_stats: 'per_frame',
        strength: boundedNumber(colorTransferStrength, 0.14, 0, 0.35)
      }
    };
    workflow[String(base + 6)] = { class_type: 'LoadImage', inputs: { image: templates[view].material } };
    workflow[String(base + 7)] = {
      class_type: 'ImageBlend',
      inputs: {
        image1: [String(base + 5), 0],
        image2: [String(base + 6), 0],
        blend_factor: boundedNumber(materialBlendFactor, 0.42, 0.2, 0.55),
        blend_mode: 'soft_light'
      }
    };
    workflow[String(base + 8)] = {
      class_type: 'LoadImageMask',
      inputs: { image: templates[view].mask, channel: 'red' }
    };
    workflow[String(base + 9)] = {
      class_type: 'FeatherMask',
      inputs: { mask: [String(base + 8), 0], left: 2, top: 2, right: 2, bottom: 2 }
    };
    workflow[String(base + 10)] = {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: [String(base + 5), 0],
        source: [String(base + 7), 0],
        x: 0,
        y: 0,
        resize_source: false,
        mask: [String(base + 9), 0]
      }
    };
    workflow[String(base + 11)] = {
      class_type: 'AdjustContrast',
      inputs: { images: [String(base + 10), 0], factor: boundedNumber(contrastFactor, 0.97, 0.9, 1.05) }
    };
    workflow[String(base + 12)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 11), 0], filename_prefix: `${prefix}_${view}` }
    };
  });
  return workflow;
}

function buildPropTurnaroundWorkflow({
  caller,
  checkpoint,
  refineCheckpoint,
  ipAdapterModel,
  clipVisionModel,
  positivePrompt,
  negativePrompt,
  layoutPrompt,
  consistencyPrompt,
  filenamePrefix,
  seed = 2026071701,
  samplerName = 'dpmpp_2m_sde',
  scheduler = 'karras',
  anchorSteps = 28,
  boardSteps = 30,
  refineSteps = 20,
  cfg = 6.5,
  adapterWeight = 0.55,
  refineDenoise = 0.22,
  saveAuditImages = true
}) {
  assertPropToolAccess(caller);
  const ckptName = requireString(checkpoint, '道具设计 checkpoint');
  const refineCkptName = requireString(refineCheckpoint || checkpoint, '写实细化 checkpoint');
  const adapterName = requireString(ipAdapterModel, 'IP-Adapter 模型');
  const clipName = requireString(clipVisionModel, 'CLIP Vision 模型');
  const positive = requireString(positivePrompt, '正向提示词');
  const negative = requireString(negativePrompt, '负向提示词');
  const layout = requireString(layoutPrompt, '布局提示词');
  const consistency = requireString(consistencyPrompt, '一致性提示词');
  const prefix = normalizedPrefix(filenamePrefix);
  const safeSeed = Math.max(0, Math.trunc(Number(seed) || 0));
  const sampleInputs = {
    sampler_name: requireString(samplerName, '采样器'),
    scheduler: requireString(scheduler, '调度器')
  };
  const anchorPositive = [
    'single isolated prop product reference',
    'strict dead-on front orthographic view',
    'camera centered at object mid-height',
    'no perspective distortion',
    'complete silhouette visible',
    'plain warm gray background',
    positive,
    consistency
  ].join(', ');
  const boardPositive = [
    'professional technical product turnaround board',
    'exactly three equal vertical columns with clean empty gutters',
    'LEFT column strict dead-on front orthographic view',
    'CENTER column strict 90-degree left side orthographic view showing true thickness',
    'RIGHT column strict 180-degree back orthographic view',
    'the exact same single object design and identical scale in every column',
    'camera centered at object mid-height',
    'flat neutral product-reference lighting',
    layout,
    positive,
    consistency
  ].join(', ');
  const sheetNegative = boardNegativePrompt(negative);

  const workflow = {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckptName } },
    '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: anchorPositive } },
    '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: negative } },
    '4': { class_type: 'EmptyLatentImage', inputs: { width: 640, height: 640, batch_size: 1 } },
    '5': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
        seed: safeSeed,
        steps: Math.trunc(boundedNumber(anchorSteps, 28, 20, 36)),
        cfg: boundedNumber(cfg, 6.5, 4.5, 8),
        ...sampleInputs,
        denoise: 1
      }
    },
    '6': {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs(['5', 0], ['1', 2], 'decode')
    },
    '8': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipName } },
    '9': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: adapterName } },
    '10': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['1', 0],
        ipadapter: ['9', 0],
        image: ['6', 0],
        weight: boundedNumber(adapterWeight, 0.55, 0.35, 0.7),
        weight_type: 'style transfer precise',
        combine_embeds: 'average',
        start_at: 0,
        end_at: 0.65,
        embeds_scaling: 'V only',
        clip_vision: ['8', 0]
      }
    },
    '11': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: boardPositive } },
    '12': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: sheetNegative } },
    '13': { class_type: 'EmptyLatentImage', inputs: { width: 960, height: 512, batch_size: 1 } },
    '14': {
      class_type: 'KSampler',
      inputs: {
        model: ['10', 0],
        positive: ['11', 0],
        negative: ['12', 0],
        latent_image: ['13', 0],
        seed: (safeSeed + 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(boardSteps, 30, 22, 38)),
        cfg: boundedNumber(cfg, 6.5, 4.5, 8),
        ...sampleInputs,
        denoise: 1
      }
    },
    '15': {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs(['14', 0], ['1', 2], 'decode')
    },
    '20': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: refineCkptName } },
    '21': { class_type: 'CLIPTextEncode', inputs: { clip: ['20', 1], text: negative } }
  };

  if (saveAuditImages) {
    workflow['7'] = { class_type: 'SaveImage', inputs: { images: ['6', 0], filename_prefix: `${prefix}_anchor_audit` } };
    workflow['16'] = { class_type: 'SaveImage', inputs: { images: ['15', 0], filename_prefix: `${prefix}_board_audit` } };
  }

  const views = [
    {
      view: 'front',
      x: 0,
      prompt: 'strict dead-on front orthographic product view, exact front design, no perspective, complete object centered'
    },
    {
      view: 'side',
      x: 320,
      prompt: 'strict 90-degree left side orthographic product view, true side thickness clearly visible, no front face visible'
    },
    {
      view: 'back',
      x: 640,
      prompt: 'strict 180-degree back orthographic product view, rear construction clearly visible, no front face visible'
    }
  ];

  views.forEach(({ view, x, prompt }, index) => {
    const base = 100 + index * 10;
    workflow[String(base)] = {
      class_type: 'ImageCrop',
      inputs: { image: ['15', 0], width: 320, height: 512, x, y: 0 }
    };
    workflow[String(base + 1)] = {
      class_type: 'ImageScale',
      inputs: {
        image: [String(base), 0],
        upscale_method: 'lanczos',
        width: 512,
        height: 768,
        crop: 'disabled'
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'VAEEncodeTiled',
      inputs: tiledVaeInputs([String(base + 1), 0], ['20', 2], 'encode')
    };
    workflow[String(base + 3)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['20', 1],
        text: [
          'RAW photorealistic product reference',
          prompt,
          'preserve the exact silhouette proportions material wear color and signature details from the input crop',
          positive,
          consistency
        ].join(', ')
      }
    };
    workflow[String(base + 4)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['20', 0],
        positive: [String(base + 3), 0],
        negative: ['21', 0],
        latent_image: [String(base + 2), 0],
        seed: (safeSeed + (index + 2) * 104729) % 2_147_483_647,
        steps: Math.trunc(boundedNumber(refineSteps, 20, 12, 28)),
        cfg: boundedNumber(cfg, 6.5, 4.5, 8),
        ...sampleInputs,
        denoise: boundedNumber(refineDenoise, 0.22, 0.12, 0.3)
      }
    };
    workflow[String(base + 5)] = {
      class_type: 'VAEDecodeTiled',
      inputs: tiledVaeInputs([String(base + 4), 0], ['20', 2], 'decode')
    };
    workflow[String(base + 6)] = {
      class_type: 'SaveImage',
      inputs: { images: [String(base + 5), 0], filename_prefix: `${prefix}_${view}` }
    };
  });

  return workflow;
}

module.exports = {
  PROP_AGENT_KEY,
  PROP_TOOL_IDS,
  PLANAR_ROUND_TEMPLATE_INPUTS,
  PROP_APPROVAL_EVIDENCE,
  REQUIRED_PROP_NODES,
  SUPPORTED_PROP_GEOMETRY_CLASSES,
  assertPropToolAccess,
  boardNegativePrompt,
  buildPropAnchorCandidatesWorkflow,
  buildPropGuidedIndependentViewsWorkflow,
  buildPropGuidedImg2ImgViewsWorkflow,
  buildPropIndependentViewsWorkflow,
  buildPropPhotorealPlanarRoundWorkflow,
  buildPropTemplateDrivenViewsWorkflow,
  buildPropTurnaroundWorkflow,
  chooseClipVision,
  choosePropCannyControlNet,
  choosePropCheckpoint,
  choosePropIpAdapter,
  choosePropRefineCheckpoint,
  propToolManifest,
  selectPropTool
};

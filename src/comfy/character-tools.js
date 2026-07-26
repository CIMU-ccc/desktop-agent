const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CHARACTER_AGENT_KEY = 'character';
const APPROVED_IDENTITY_IMAGE = 'character_identity_approved_v1.png';
const APPROVED_FRONT_FULL_BODY_IMAGE = 'character_front_full_body_approved_v1.png';

const CHARACTER_TOOL_IDS = Object.freeze({
  FACE_IDENTITY_BASELINE: 'character.face_identity_baseline',
  FRONT_FULL_BODY: 'character.front_full_body',
  FRONT_SIDE_ASSET_BUNDLE: 'character.front_side_asset_bundle',
  SIDE_BACK_TURNAROUND: 'character.side_back_turnaround',
  FACE_REFERENCE_FOUR_VIEW: 'character.face_reference_four_view',
  INTERNAL_IDENTITY_FOUR_VIEW: 'character.internal_identity_four_view',
  OPENPOSE_FACE_FOUR_VIEW: 'character.openpose_face_four_view',
  OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW: 'character.openpose_identity_outfit_four_view',
  OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW: 'character.openpose_reactor_identity_four_view',
  IDENTITY_MASTER: 'character.identity_master'
});

const STAGE3_APPROVAL_POLICY = 'approval_gated_read_only_asset_bundle';
const STAGE3_APPROVAL_PROFILES = Object.freeze({
  FRONT_SIDE: Object.freeze({
    id: 'front_side_v1',
    toolId: CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE,
    views: Object.freeze(['front', 'side']),
    reportKeys: Object.freeze(['front', 'side', 'joint']),
    viewStages: Object.freeze({ front: 'front_full_body', side: 'side_full_body' }),
    jointStage: 'front_side_joint',
    pendingViews: Object.freeze(['back']),
    upgradeTarget: 'front_side_back_v1'
  }),
  FRONT_SIDE_BACK: Object.freeze({
    id: 'front_side_back_v1',
    toolId: CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND,
    views: Object.freeze(['front', 'side', 'back']),
    reportKeys: Object.freeze(['front', 'side', 'back', 'joint']),
    viewStages: Object.freeze({
      front: 'front_full_body',
      side: 'side_full_body',
      back: 'back_full_body'
    }),
    jointStage: 'turnaround_joint',
    pendingViews: Object.freeze([]),
    upgradeTarget: ''
  })
});

const STAGE3_REQUIRED_METRICS = Object.freeze({
  front_full_body: Object.freeze([
    'identity_preservation', 'full_body_framing', 'anatomy_quality',
    'transparent_background_quality'
  ]),
  side_full_body: Object.freeze([
    'identity_preservation', 'side_view_accuracy', 'anatomy_quality',
    'wardrobe_continuity', 'transparent_background_quality'
  ]),
  back_full_body: Object.freeze([
    'back_view_accuracy', 'body_proportion_continuity', 'wardrobe_back_consistency',
    'anatomy_quality', 'transparent_background_quality'
  ]),
  front_side_joint: Object.freeze([
    'front_side_style', 'identity_consistency', 'body_proportion_consistency',
    'wardrobe_consistency', 'hair_silhouette_consistency'
  ]),
  turnaround_joint: Object.freeze([
    'front_side_back_style', 'body_proportion_consistency',
    'wardrobe_consistency', 'hair_silhouette_consistency'
  ])
});

function assertCharacterToolAccess(caller) {
  if (caller !== CHARACTER_AGENT_KEY) {
    throw new Error(`人物专属 ComfyUI 工具拒绝 ${caller || 'unknown'} Agent 调用。`);
  }
}

function faceReferenceCandidates(inventory) {
  return (inventory.capabilities?.ipAdapter?.inputImages || []).filter((name) =>
    /face|crop|identity_approved|character_identity|脸|面部|头像|head/i.test(name)
  );
}

function characterToolManifest(inventory) {
  const ipAdapter = inventory.capabilities?.ipAdapter || {};
  const controlNet = inventory.capabilities?.controlNet || {};
  const reactor = inventory.capabilities?.reactor || {};
  const faceReferences = faceReferenceCandidates(inventory);
  const openPoseModels = (controlNet.models || []).filter((name) => /openpose/i.test(name));
  // Prefer safetensors: it has a validated header and cannot execute pickled Python
  // payloads. Keep legacy .pth only as a last-resort compatibility candidate.
  const openPoseModel = openPoseModels.find((name) => /fp16.*\.safetensors$/i.test(name))
    || openPoseModels.find((name) => /\.safetensors$/i.test(name))
    || openPoseModels.find((name) => /\.pth$/i.test(name))
    || '';
  const hasOpenPosePreprocessor = (controlNet.preprocessors || []).some((name) => /openpose/i.test(name));
  const poseSheets = (ipAdapter.inputImages || []).filter((name) => /three.?view|turnaround|三视图/i.test(name));
  const heroPoseImages = (ipAdapter.inputImages || []).filter((name) =>
    !/face|crop|脸|面部|头像|head|三视图|C\d+_/i.test(name)
  );
  const approvedIdentityAvailable = (ipAdapter.inputImages || []).includes(APPROVED_IDENTITY_IMAGE);
  const approvedFrontAvailable = (ipAdapter.inputImages || []).includes(APPROVED_FRONT_FULL_BODY_IMAGE);
  return [
    {
      id: CHARACTER_TOOL_IDS.FACE_IDENTITY_BASELINE,
      owner: CHARACTER_AGENT_KEY,
      name: '人物正面身份基准 DAG',
      purpose: '冻结人工认可的正脸原图作为身份母版；候选图只能接受批判审核，不能反向覆盖母版。',
      outputViews: ['identity_master', 'candidates'],
      available: false,
      requirements: ['人工认可的正脸参考图', 'FaceID Plus V2', 'ReActor（仅候选，不写入母版）'],
      resources: { faceReferences, approvedIdentityImage: APPROVED_IDENTITY_IMAGE, reactorSwapModel: reactor.swapModels?.[0] || '' },
      unavailableReason: !faceReferences.length ? '缺少人工认可的正脸参考图。' : '',
      stage: 'identity_baseline',
      status: approvedIdentityAvailable ? 'approved' : 'blocked',
      dispatchable: false,
      approvedAsset: approvedIdentityAvailable ? APPROVED_IDENTITY_IMAGE : undefined,
      approval: approvedIdentityAvailable ? { score: 88, threshold: 85, immutable: true } : undefined,
      policy: 'immutable_reference_master'
    },
    {
      id: CHARACTER_TOOL_IDS.FRONT_FULL_BODY,
      owner: CHARACTER_AGENT_KEY,
      name: '人物正面全身透明资产 DAG',
      purpose: '在已通过的正面身份基准之后生成严格正面全身图，并由本地抠图阶段输出透明 PNG。',
      outputViews: ['front_full_body_rgba'],
      available: false,
      requirements: ['已通过的正面身份基准', '人物全身姿态模板', 'FaceID Plus V2', 'OpenPose'],
      resources: { faceReferences, openPoseModel, heroPoseImages, approvedFrontImage: APPROVED_FRONT_FULL_BODY_IMAGE },
      unavailableReason: !openPoseModel ? 'OpenPose ControlNet 不可用。' : '',
      stage: 'front_full_body',
      status: approvedFrontAvailable ? 'approved' : 'blocked',
      dispatchable: false,
      approvedAsset: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : undefined,
      approval: approvedFrontAvailable ? { score: 85, threshold: 85, identity: 87, framing: 90, anatomy: 85, alpha: 91 } : undefined,
      dependsOn: CHARACTER_TOOL_IDS.FACE_IDENTITY_BASELINE,
      policy: 'character_only_no_cross_agent_access',
      processingOrder: ['comfy_body', 'comfy_face_fusion', 'critic_gate', 'photoshop_cutout', 'critic_alpha_gate'],
      photoshopScope: 'background_removal_only'
    },
    {
      id: CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE,
      owner: CHARACTER_AGENT_KEY,
      name: '人物正面与侧面透明资产包',
      purpose: '将已批准的正面和侧面作为独立、只读、哈希绑定的双视图资产包；背面暂停且不得被隐式视为已批准。',
      outputViews: ['front_full_body_rgba', 'side_full_body_rgba'],
      available: false,
      requirements: ['已批准正面身份', '已批准正面全身透明资产', '已批准侧面透明资产', '正侧双视图联合审核'],
      resources: {
        approvedIdentityImage: approvedIdentityAvailable ? APPROVED_IDENTITY_IMAGE : '',
        approvedFrontImage: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : ''
      },
      unavailableReason: approvedIdentityAvailable && approvedFrontAvailable
        ? '正侧双视图尚未完成独立注册。'
        : '缺少已批准的身份或正面全身资产。',
      stage: 'front_side_asset_bundle',
      status: 'pending',
      dispatchable: false,
      dependsOn: CHARACTER_TOOL_IDS.FRONT_FULL_BODY,
      policy: STAGE3_APPROVAL_POLICY,
      isolation: {
        sideDoesNotReadBack: true,
        backOutputMayFeedSide: false,
        sharedInputs: ['approved_identity', 'approved_front_body', 'frozen_style_bible'],
        foreignAgentDataAllowed: false
      },
      approval: {
        profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE.id,
        complete: false,
        threshold: 85,
        requiredViews: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE.views],
        requiredReports: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE.reportKeys],
        requiredAssetHashes: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE.views],
        pendingViews: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE.pendingViews],
        upgradeTarget: STAGE3_APPROVAL_PROFILES.FRONT_SIDE.upgradeTarget
      },
      processingOrder: ['approved_front', 'independent_side', 'per_view_critic', 'photoshop_cutout', 'front_side_joint_critic'],
      photoshopScope: 'background_removal_only'
    },
    {
      id: CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND,
      owner: CHARACTER_AGENT_KEY,
      name: '人物侧面与背面透明资产阶段',
      purpose: '从已批准的正面身份与正面全身资产独立生成侧面和背面，完成三视图闭环。',
      outputViews: ['side_full_body_rgba', 'back_full_body_rgba'],
      available: false,
      requirements: ['已批准正面身份', '已批准正面全身透明资产', 'OpenPose', '服装锚定', 'Photoshop背景抠图'],
      resources: {
        approvedIdentityImage: approvedIdentityAvailable ? APPROVED_IDENTITY_IMAGE : '',
        approvedFrontImage: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : '',
        openPoseModel,
        poseSheets
      },
      unavailableReason: approvedIdentityAvailable && approvedFrontAvailable
        ? '第三阶段已规划，尚未完成侧面与背面实测审批。'
        : '缺少已批准的身份或正面全身资产。',
      stage: 'side_back_turnaround',
      status: 'pending',
      dispatchable: false,
      dependsOn: CHARACTER_TOOL_IDS.FRONT_FULL_BODY,
      policy: STAGE3_APPROVAL_POLICY,
      isolation: {
        sideAndBackAreIndependent: true,
        sideOutputMayFeedBack: false,
        backOutputMayFeedSide: false,
        sharedInputs: ['approved_identity', 'approved_front_body', 'frozen_style_bible'],
        foreignAgentDataAllowed: false
      },
      approval: {
        profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.id,
        complete: false,
        threshold: 85,
        requiredViews: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.views],
        requiredReports: ['front', 'side', 'back', 'joint'],
        requiredAssetHashes: ['front', 'side', 'back'],
        pendingViews: []
      },
      processingOrder: ['independent_side', 'independent_back', 'per_view_critic', 'photoshop_cutout', 'joint_consistency_critic'],
      photoshopScope: 'background_removal_only'
    },
    {
      id: CHARACTER_TOOL_IDS.FACE_REFERENCE_FOUR_VIEW,
      owner: CHARACTER_AGENT_KEY,
      name: '人脸参考四视图单图 DAG',
      purpose: '同一人脸裁剪图直接驱动 hero/front/side/back 四个独立分支。',
      outputViews: ['hero', 'front', 'side', 'back'],
      available: Boolean(ipAdapter.available && faceReferences.length),
      requirements: ['IPAdapterAdvanced', '普通 SD1.5 IP-Adapter', '明确归属人物的人脸裁剪图'],
      resources: { faceReferences },
      unavailableReason: !ipAdapter.available
        ? 'IP-Adapter 节点或模型不可用。'
        : !faceReferences.length ? '没有识别到人脸裁剪参考图。' : ''
    },
    {
      id: CHARACTER_TOOL_IDS.INTERNAL_IDENTITY_FOUR_VIEW,
      owner: CHARACTER_AGENT_KEY,
      name: '内部身份锚点四视图单图 DAG',
      purpose: '没有人物参考图时，在同一 DAG 内生成身份锚点并输出四视图。',
      outputViews: ['hero', 'front', 'side', 'back'],
      available: Boolean(ipAdapter.available),
      requirements: ['IPAdapterAdvanced', '普通 SD1.5 IP-Adapter'],
      resources: {},
      unavailableReason: ipAdapter.available ? '' : 'IP-Adapter 节点或模型不可用。',
      risk: '身份、服装和角度一致性低于人脸参考工具，不能用于承诺 99 分。'
    },
    {
      id: CHARACTER_TOOL_IDS.OPENPOSE_FACE_FOUR_VIEW,
      owner: CHARACTER_AGENT_KEY,
      name: 'OpenPose + 人脸参考四视图单图 DAG',
      purpose: '用固定姿态模板锁定完整全身和正侧背角度，同时用人脸参考锁定身份。',
      outputViews: ['hero', 'front', 'side', 'back'],
      available: Boolean(ipAdapter.available && controlNet.available && openPoseModel && hasOpenPosePreprocessor && poseSheets.length && heroPoseImages.length && faceReferences.length),
      requirements: ['IP-Adapter', 'OpenPose ControlNet', 'OpenPose 预处理器', '一张正侧背三视图姿态板', '一张 Hero 全身姿态图', '人脸裁剪参考图'],
      resources: { faceReferences, openPoseModel, poseSheets, heroPoseImages, approvedFrontImage: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : '' },
      unavailableReason: !controlNet.available || !openPoseModel
        ? 'OpenPose ControlNet 不可用。'
        : !hasOpenPosePreprocessor ? 'OpenPose 预处理器不可用。'
          : !poseSheets.length ? '缺少正侧背三视图姿态板。'
            : !heroPoseImages.length ? '缺少 Hero 全身姿态图。'
            : !faceReferences.length ? '缺少人物人脸裁剪参考图。' : ''
    },
    {
      id: CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW,
      owner: CHARACTER_AGENT_KEY,
      name: 'OpenPose + identity/outfit dual-anchor four-view DAG',
      purpose: 'Face crop locks identity, approved full-body master locks wardrobe/body, and OpenPose locks each pose in one character-only DAG.',
      outputViews: ['hero', 'front', 'side', 'back'],
      available: Boolean(ipAdapter.available && controlNet.available && openPoseModel && hasOpenPosePreprocessor && poseSheets.length && heroPoseImages.length && faceReferences.length),
      requirements: ['two IP-Adapter patches', 'OpenPose ControlNet', 'OpenPose preprocessor', 'turnaround pose sheet', 'approved full-body master', 'face crop'],
      resources: { faceReferences, openPoseModel, poseSheets, heroPoseImages, approvedFrontImage: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : '' },
      unavailableReason: !controlNet.available || !openPoseModel
        ? 'OpenPose ControlNet is unavailable.'
        : !hasOpenPosePreprocessor ? 'OpenPose preprocessor is unavailable.'
          : !poseSheets.length ? 'Turnaround pose sheet is missing.'
            : !heroPoseImages.length ? 'Approved full-body master is missing.'
              : !faceReferences.length ? 'Face crop is missing.' : '',
      risk: 'The full-body master must be approved because every view inherits it.'
    },
    {
      id: CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW,
      owner: CHARACTER_AGENT_KEY,
      name: 'OpenPose + dual anchor + ReActor identity repair DAG',
      purpose: 'Character-only production flow: pose, face and wardrobe constraints plus final local face repair for visible-face views.',
      outputViews: ['hero', 'front', 'side', 'back'],
      available: Boolean(ipAdapter.available && controlNet.available && reactor.available && openPoseModel && hasOpenPosePreprocessor && poseSheets.length && heroPoseImages.length && faceReferences.length),
      requirements: ['IP-Adapter', 'OpenPose ControlNet', 'ReActorFaceSwap', 'local face-swap model', 'approved full-body master', 'face crop'],
      resources: { faceReferences, openPoseModel, poseSheets, heroPoseImages, approvedFrontImage: approvedFrontAvailable ? APPROVED_FRONT_FULL_BODY_IMAGE : '', reactorSwapModel: reactor.swapModels?.[0] || '' },
      unavailableReason: !reactor.available ? 'Local ReActor face repair is unavailable.' : '',
      risk: 'Use only with an authorized character reference; back view intentionally skips face repair.'
    },
    {
      id: CHARACTER_TOOL_IDS.IDENTITY_MASTER,
      owner: CHARACTER_AGENT_KEY,
      name: '人物全身母图生产 DAG',
      purpose: '只生产一张待人工或批判模型确认的完整全身母图，不直接交付三视图。',
      outputViews: ['master'],
      available: Boolean(ipAdapter.available),
      requirements: ['IP-Adapter（有参考图时）或基础人物 checkpoint'],
      resources: { faceReferences },
      unavailableReason: ipAdapter.available ? '' : 'IP-Adapter 节点或模型不可用。',
      stage: 'preflight'
    }
  ];
}

function buildCharacterOpenPoseWorkflow({
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  faceReferenceImage,
  poseSheetImage,
  heroPoseImage,
  ipAdapterModel,
  clipVisionModel,
  openPoseModel,
  controlStrength = 0.9,
  useOutfitReference = false,
  outfitWeight = 0.8,
  useFaceSwap = false,
  reactorSwapModel = 'inswapper_128.onnx'
}) {
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '11': { class_type: 'LoadImage', inputs: { image: faceReferenceImage } },
    '12': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '14': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } },
    '15': { class_type: 'ControlNetLoader', inputs: { control_net_name: openPoseModel } },
    '16': { class_type: 'LoadImage', inputs: { image: poseSheetImage } },
    '17': { class_type: 'LoadImage', inputs: { image: heroPoseImage } },
    '10': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['4', 0], ipadapter: ['14', 0], image: ['11', 0], clip_vision: ['12', 0],
        weight: 1, weight_type: 'linear', combine_embeds: 'average', start_at: 0,
        end_at: 0.9, embeds_scaling: 'V only'
      }
    }
  };
  let patchedModel = ['10', 0];
  if (useOutfitReference) {
    workflow['13'] = {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['10', 0], ipadapter: ['14', 0], image: ['17', 0], clip_vision: ['12', 0],
        weight: outfitWeight, weight_type: 'style transfer precise', combine_embeds: 'average', start_at: 0,
        end_at: 0.85, embeds_scaling: 'K+V w/ C penalty'
      }
    };
    patchedModel = ['13', 0];
  }
  const maleSubject = /\b(man|male|gentleman)\b/i.test(positivePrompt);
  const constrainedNegativePrompt = maleSubject
    ? `${negativePrompt}, woman, female body, feminine clothing, skirt, dress, high heels, pumps, women's shoes`
    : negativePrompt;
  const viewDefinitions = [
    { view: 'hero', instruction: 'full body hero view, natural confident neutral standing pose, head and both shoes fully visible', negative: '', source: ['17', 0] },
    { view: 'front', instruction: 'strict full body front orthographic A-pose, directly facing camera, symmetrical straight legs, arms down and hands outside pockets, head and both shoes fully visible', negative: 'back view, rear view, walking, crossed legs, hands in pockets', cropX: 0 },
    { view: 'side', instruction: 'strict full body left side orthographic profile, exactly ninety-degree profile, straight legs, arms down, flat-soled shoes fully visible', negative: 'front view, back view, three-quarter view, walking, high heels', cropX: 512 },
    { view: 'back', instruction: 'strict full body rear orthographic view, facing completely away from camera, only back of head and back of clothes visible, straight legs, arms down, both shoes fully visible, no face', negative: 'front view, face visible, eyes, nose, mouth, chest, shirt front, three-quarter view, looking at camera', cropX: 1024 }
  ];
  viewDefinitions.forEach((definition, index) => {
    const base = 200 + index * 20;
    let poseImage = definition.source;
    if (!poseImage) {
      workflow[String(base)] = {
        class_type: 'ImageCrop',
        inputs: { image: ['16', 0], width: 512, height: 1024, x: definition.cropX, y: 0 }
      };
      poseImage = [String(base), 0];
    }
    workflow[String(base + 1)] = {
      class_type: 'OpenposePreprocessor',
      inputs: {
        image: poseImage,
        detect_hand: 'disable', detect_body: 'enable', detect_face: 'disable',
        resolution: 512, scale_stick_for_xinsr_cn: 'disable'
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'ImageScale',
      inputs: {
        image: [String(base + 1), 0], upscale_method: 'nearest-exact',
        width: plan.width, height: plan.height, crop: 'disabled'
      }
    };
    workflow[String(base + 3)] = {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['4', 1], text: `${definition.instruction}${maleSubject ? ", flat men's shoes" : ''}, ${positivePrompt}` }
    };
    workflow[String(base + 4)] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: [String(base + 3), 0], negative: [String(base + 9), 0], control_net: ['15', 0],
        image: [String(base + 2), 0], strength: controlStrength,
        start_percent: 0, end_percent: 0.95, vae: ['4', 2]
      }
    };
    workflow[String(base + 9)] = {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['4', 1], text: `${constrainedNegativePrompt}${definition.negative ? `, ${definition.negative}` : ''}` }
    };
    workflow[String(base + 5)] = {
      class_type: 'EmptyLatentImage',
      inputs: { batch_size: 1, width: plan.width, height: plan.height }
    };
    workflow[String(base + 6)] = {
      class_type: 'KSampler',
      inputs: {
        cfg: plan.cfg, denoise: 1, latent_image: [String(base + 5), 0], model: patchedModel,
        negative: [String(base + 4), 1], positive: [String(base + 4), 0],
        sampler_name: plan.samplerName, scheduler: plan.scheduler,
        seed: (plan.seed + index * 104729) % 2_147_483_647, steps: plan.steps
      }
    };
    workflow[String(base + 7)] = { class_type: 'VAEDecode', inputs: { samples: [String(base + 6), 0], vae: ['4', 2] } };
    let deliveryImage = [String(base + 7), 0];
    if (useFaceSwap && definition.view !== 'back') {
      workflow[String(base + 10)] = {
        class_type: 'ReActorFaceSwap',
        inputs: {
          enabled: true, input_image: [String(base + 7), 0], source_image: ['11', 0],
          swap_model: reactorSwapModel, facedetection: 'retinaface_resnet50',
          face_restore_model: 'none', face_restore_visibility: 1, codeformer_weight: 0.5,
          detect_gender_input: 'no', detect_gender_source: 'no',
          input_faces_index: '0', source_faces_index: '0', console_log_level: 1
        }
      };
      deliveryImage = [String(base + 10), 0];
    }
    workflow[String(base + 8)] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: `${filenamePrefix}_${definition.view}`, images: deliveryImage }
    };
  });
  return workflow;
}

function buildCharacterPoseStageWorkflow({
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  faceReferenceImage,
  poseSheetImage,
  openPoseModel,
  reactorSwapModel = 'inswapper_128.onnx',
  controlStrength = 1.35
}) {
  assertCharacterToolAccess('character');
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': {
      class_type: 'IPAdapterUnifiedLoaderFaceID',
      inputs: { model: ['4', 0], preset: 'FACEID PLUS V2', lora_strength: 0.6, provider: 'CPU' }
    },
    '6': { class_type: 'LoadImage', inputs: { image: faceReferenceImage } },
    '7': {
      class_type: 'IPAdapterFaceID',
      inputs: {
        model: ['5', 0], ipadapter: ['5', 1], image: ['6', 0], weight: 0.8,
        weight_faceidv2: 2, weight_type: 'linear', combine_embeds: 'concat',
        start_at: 0, end_at: 1, embeds_scaling: 'V only'
      }
    },
    '8': { class_type: 'ControlNetLoader', inputs: { control_net_name: openPoseModel } },
    '9': { class_type: 'LoadImage', inputs: { image: poseSheetImage } },
    '10': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } }
  };
  const views = [
    { view: 'front', cropX: 0, instruction: 'strict full body front orthographic neutral A-pose, directly facing camera, arms straight slightly away from torso, hands visible, straight parallel legs' },
    { view: 'side', cropX: 512, instruction: 'strict full body left side orthographic neutral pose, exact ninety-degree profile, arms straight, hands visible, straight legs' },
    { view: 'back', cropX: 1024, instruction: 'strict full body rear orthographic neutral A-pose, facing fully away, no face visible, arms straight, hands visible, straight parallel legs' }
  ];
  views.forEach((definition, index) => {
    const base = 300 + index * 20;
    workflow[String(base)] = { class_type: 'ImageCrop', inputs: { image: ['9', 0], width: 512, height: 1024, x: definition.cropX, y: 0 } };
    workflow[String(base + 1)] = {
      class_type: 'OpenposePreprocessor',
      inputs: { image: [String(base), 0], detect_hand: 'disable', detect_body: 'enable', detect_face: 'disable', resolution: 512, scale_stick_for_xinsr_cn: 'disable' }
    };
    workflow[String(base + 2)] = {
      class_type: 'ImageScale',
      inputs: { image: [String(base + 1), 0], upscale_method: 'nearest-exact', width: plan.width, height: plan.height, crop: 'disabled' }
    };
    workflow[String(base + 3)] = { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: `${definition.instruction}, ${positivePrompt}` } };
    workflow[String(base + 4)] = {
      class_type: 'ControlNetApplyAdvanced',
      inputs: {
        positive: [String(base + 3), 0], negative: ['10', 0], control_net: ['8', 0], image: [String(base + 2), 0],
        strength: controlStrength, start_percent: 0, end_percent: 1, vae: ['4', 2]
      }
    };
    workflow[String(base + 5)] = { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, width: plan.width, height: plan.height } };
    workflow[String(base + 6)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['7', 0], positive: [String(base + 4), 0], negative: [String(base + 4), 1], latent_image: [String(base + 5), 0],
        seed: (plan.seed + index * 104729) % 2_147_483_647, steps: plan.steps, cfg: plan.cfg,
        sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1
      }
    };
    workflow[String(base + 7)] = { class_type: 'VAEDecode', inputs: { samples: [String(base + 6), 0], vae: ['4', 2] } };
    let delivery = [String(base + 7), 0];
    if (definition.view !== 'back') {
      workflow[String(base + 8)] = {
        class_type: 'ReActorFaceSwap',
        inputs: {
          enabled: true, input_image: delivery, source_image: ['6', 0], swap_model: reactorSwapModel,
          facedetection: 'retinaface_resnet50', face_restore_model: 'none', face_restore_visibility: 1,
          codeformer_weight: 0.5, detect_gender_input: 'no', detect_gender_source: 'no',
          input_faces_index: '0', source_faces_index: '0', console_log_level: 1
        }
      };
      delivery = [String(base + 8), 0];
    }
    workflow[String(base + 9)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_${definition.view}`, images: delivery } };
  });
  return workflow;
}

function buildCharacterFaceStageWorkflow({
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  sourceFaceImage = '',
  useFaceSwap = false,
  reactorSwapModel = 'inswapper_128.onnx'
}) {
  assertCharacterToolAccess('character');
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '7': { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, width: 512, height: 512 } },
    '8': {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0], positive: ['5', 0], negative: ['6', 0], latent_image: ['7', 0],
        seed: plan.seed, steps: plan.steps, cfg: plan.cfg,
        sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1
      }
    },
    '9': { class_type: 'VAEDecode', inputs: { samples: ['8', 0], vae: ['4', 2] } }
  };
  let output = ['9', 0];
  if (useFaceSwap) {
    if (!sourceFaceImage) throw new Error('启用脸部迁移时必须提供已批准身份参考图。');
    workflow['10'] = { class_type: 'LoadImage', inputs: { image: sourceFaceImage } };
    workflow['11'] = {
      class_type: 'ReActorFaceSwap',
      inputs: {
        enabled: true, input_image: output, source_image: ['10', 0], swap_model: reactorSwapModel,
        facedetection: 'retinaface_resnet50', face_restore_model: 'none', face_restore_visibility: 1,
        codeformer_weight: 0.5, detect_gender_input: 'no', detect_gender_source: 'no',
        input_faces_index: '0', source_faces_index: '0', console_log_level: 1
      }
    };
    output = ['11', 0];
  }
  workflow['12'] = { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: output } };
  return workflow;
}

function buildCharacterIdentityBaselineWorkflow({
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  faceReferenceImage,
  candidateCount = 3,
  reactorSwapModel = 'inswapper_128.onnx'
}) {
  assertCharacterToolAccess('character');
  if (!faceReferenceImage) throw new Error('人物正面身份基准必须提供已授权的正脸参考图。');
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': {
      class_type: 'IPAdapterUnifiedLoaderFaceID',
      inputs: { model: ['4', 0], preset: 'FACEID PLUS V2', lora_strength: 0.75, provider: 'CPU' }
    },
    '6': { class_type: 'LoadImage', inputs: { image: faceReferenceImage } },
    '7': {
      class_type: 'IPAdapterFaceID',
      inputs: {
        model: ['5', 0], ipadapter: ['5', 1], image: ['6', 0], weight: 0.85,
        weight_faceidv2: 2.25, weight_type: 'linear', combine_embeds: 'concat',
        start_at: 0, end_at: 1, embeds_scaling: 'V only'
      }
    },
    '8': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '9': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } }
  };
  for (let index = 0; index < Math.max(1, Math.min(4, candidateCount)); index += 1) {
    const base = 100 + index * 10;
    workflow[String(base)] = {
      class_type: 'EmptyLatentImage',
      inputs: { batch_size: 1, width: 512, height: 640 }
    };
    workflow[String(base + 1)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['7', 0], positive: ['8', 0], negative: ['9', 0], latent_image: [String(base), 0],
        seed: (plan.seed + index * 104729) % 2_147_483_647, steps: Math.max(30, plan.steps),
        cfg: Math.min(6, plan.cfg), sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1
      }
    };
    workflow[String(base + 2)] = { class_type: 'VAEDecode', inputs: { samples: [String(base + 1), 0], vae: ['4', 2] } };
    workflow[String(base + 3)] = {
      class_type: 'ReActorFaceSwap',
      inputs: {
        enabled: true, input_image: [String(base + 2), 0], source_image: ['6', 0],
        swap_model: reactorSwapModel, facedetection: 'retinaface_resnet50', face_restore_model: 'none',
        face_restore_visibility: 1, codeformer_weight: 0.5, detect_gender_input: 'no',
        detect_gender_source: 'no', input_faces_index: '0', source_faces_index: '0', console_log_level: 1
      }
    };
    workflow[String(base + 4)] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: `${filenamePrefix}_candidate${index + 1}`, images: [String(base + 3), 0] }
    };
  }
  return workflow;
}

function buildCharacterIdentityRefinementWorkflow({
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  identityMasterImage,
  denoiseLevels = [0.08, 0.12, 0.16]
}) {
  assertCharacterToolAccess('character');
  if (!identityMasterImage) throw new Error('低降噪身份精修必须使用已冻结的身份母版。');
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'LoadImage', inputs: { image: identityMasterImage } },
    '6': {
      class_type: 'ImageScale',
      inputs: { image: ['5', 0], upscale_method: 'lanczos', width: 512, height: 512, crop: 'center' }
    },
    '7': { class_type: 'VAEEncode', inputs: { pixels: ['6', 0], vae: ['4', 2] } },
    '8': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '9': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } }
  };
  denoiseLevels.slice(0, 4).forEach((denoise, index) => {
    const base = 100 + index * 10;
    workflow[String(base)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['4', 0], positive: ['8', 0], negative: ['9', 0], latent_image: ['7', 0],
        seed: (plan.seed + index * 104729) % 2_147_483_647, steps: Math.max(30, plan.steps),
        cfg: Math.min(5, plan.cfg), sampler_name: plan.samplerName, scheduler: plan.scheduler,
        denoise: Math.max(0.01, Math.min(0.3, Number(denoise)))
      }
    };
    workflow[String(base + 1)] = { class_type: 'VAEDecode', inputs: { samples: [String(base), 0], vae: ['4', 2] } };
    workflow[String(base + 2)] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: `${filenamePrefix}_d${String(denoise).replace('.', '')}`, images: [String(base + 1), 0] }
    };
  });
  return workflow;
}

function buildCharacterFrontFullBodyWorkflow({
  plan, positivePrompt, negativePrompt, filenamePrefix,
  identityMasterImage, poseReferenceImage, openPoseModel,
  candidateCount = 3, poseCrop = null
}) {
  assertCharacterToolAccess('character');
  if (!identityMasterImage || !poseReferenceImage) throw new Error('正面全身阶段缺少身份母版或姿态模板。');
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'IPAdapterUnifiedLoaderFaceID', inputs: { model: ['4', 0], preset: 'FACEID PLUS V2', lora_strength: 0.7, provider: 'CPU' } },
    '6': { class_type: 'LoadImage', inputs: { image: identityMasterImage } },
    '7': { class_type: 'IPAdapterFaceID', inputs: { model: ['5', 0], ipadapter: ['5', 1], image: ['6', 0], weight: 0.85, weight_faceidv2: 2.2, weight_type: 'linear', combine_embeds: 'concat', start_at: 0, end_at: 1, embeds_scaling: 'V only' } },
    '8': { class_type: 'LoadImage', inputs: { image: poseReferenceImage } },
    '10': { class_type: 'ImageScale', inputs: { image: ['9', 0], upscale_method: 'nearest-exact', width: 640, height: 1024, crop: 'disabled' } },
    '11': { class_type: 'ControlNetLoader', inputs: { control_net_name: openPoseModel } },
    '12': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '13': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '14': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['12', 0], negative: ['13', 0], control_net: ['11', 0], image: ['10', 0], strength: 1.15, start_percent: 0, end_percent: 0.95, vae: ['4', 2] } }
  };
  let poseInput = ['8', 0];
  if (poseCrop) {
    workflow['15'] = { class_type: 'ImageCrop', inputs: { image: ['8', 0], width: poseCrop.width, height: poseCrop.height, x: poseCrop.x, y: poseCrop.y } };
    poseInput = ['15', 0];
  }
  workflow['9'] = { class_type: 'OpenposePreprocessor', inputs: { image: poseInput, detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: 512, scale_stick_for_xinsr_cn: 'disable' } };
  for (let index = 0; index < Math.max(1, Math.min(4, candidateCount)); index += 1) {
    const base = 100 + index * 10;
    workflow[String(base)] = { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, width: 640, height: 1024 } };
    workflow[String(base + 1)] = { class_type: 'KSampler', inputs: { model: ['7', 0], positive: ['14', 0], negative: ['14', 1], latent_image: [String(base), 0], seed: (plan.seed + index * 104729) % 2_147_483_647, steps: Math.max(32, plan.steps), cfg: Math.min(5.5, plan.cfg), sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1 } };
    workflow[String(base + 2)] = { class_type: 'VAEDecode', inputs: { samples: [String(base + 1), 0], vae: ['4', 2] } };
    workflow[String(base + 3)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_candidate${index + 1}`, images: [String(base + 2), 0] } };
  }
  return workflow;
}

function buildCharacterFaceFusionWorkflow({
  plan, positivePrompt, negativePrompt, filenamePrefix,
  bodyImage, identityMasterImage, faceMaskImage,
  denoiseLevels = [0.12, 0.18, 0.24]
}) {
  assertCharacterToolAccess('character');
  if (!bodyImage || !identityMasterImage || !faceMaskImage) {
    throw new Error('ComfyUI 人脸融合需要身体底板、批准身份母版和局部人脸蒙版。');
  }
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'IPAdapterUnifiedLoaderFaceID', inputs: { model: ['4', 0], preset: 'FACEID PLUS V2', lora_strength: 0.65, provider: 'CPU' } },
    '6': { class_type: 'LoadImage', inputs: { image: identityMasterImage } },
    '7': { class_type: 'IPAdapterFaceID', inputs: { model: ['5', 0], ipadapter: ['5', 1], image: ['6', 0], weight: 0.78, weight_faceidv2: 1.8, weight_type: 'linear', combine_embeds: 'concat', start_at: 0, end_at: 1, embeds_scaling: 'V only' } },
    '8': { class_type: 'LoadImage', inputs: { image: bodyImage } },
    '9': { class_type: 'LoadImage', inputs: { image: faceMaskImage } },
    '10': { class_type: 'ImageToMask', inputs: { image: ['9', 0], channel: 'red' } },
    '11': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '12': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '13': { class_type: 'InpaintModelConditioning', inputs: { positive: ['11', 0], negative: ['12', 0], vae: ['4', 2], pixels: ['8', 0], mask: ['10', 0], noise_mask: true } }
  };
  denoiseLevels.slice(0, 4).forEach((denoise, index) => {
    const base = 100 + index * 10;
    workflow[String(base)] = { class_type: 'KSampler', inputs: { model: ['7', 0], positive: ['13', 0], negative: ['13', 1], latent_image: ['13', 2], seed: (plan.seed + index * 104729) % 2_147_483_647, steps: Math.max(32, plan.steps), cfg: Math.min(5, plan.cfg), sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise } };
    workflow[String(base + 1)] = { class_type: 'VAEDecode', inputs: { samples: [String(base), 0], vae: ['4', 2] } };
    workflow[String(base + 2)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_d${String(denoise).replace('.', '')}`, images: [String(base + 1), 0] } };
  });
  return workflow;
}

function buildCharacterFaceCompositeWorkflow({
  filenamePrefix, bodyImage, identityMasterImage,
  variants = [
    { width: 145, height: 180, x: 348, y: 70 },
    { width: 155, height: 190, x: 343, y: 65 },
    { width: 165, height: 200, x: 338, y: 60 }
  ]
}) {
  assertCharacterToolAccess('character');
  const workflow = {
    '4': { class_type: 'LoadImage', inputs: { image: bodyImage } },
    '5': { class_type: 'LoadImage', inputs: { image: identityMasterImage } },
    '6': { class_type: 'ImageCrop', inputs: { image: ['5', 0], width: 330, height: 430, x: 90, y: 30 } }
  };
  variants.slice(0, 4).forEach((variant, index) => {
    const base = 100 + index * 10;
    workflow[String(base)] = { class_type: 'ImageScale', inputs: { image: ['6', 0], upscale_method: 'lanczos', width: variant.width, height: variant.height, crop: 'disabled' } };
    workflow[String(base + 1)] = { class_type: 'SolidMask', inputs: { value: 1, width: variant.width, height: variant.height } };
    workflow[String(base + 2)] = { class_type: 'FeatherMask', inputs: { mask: [String(base + 1), 0], left: 18, top: 18, right: 18, bottom: 18 } };
    workflow[String(base + 3)] = { class_type: 'ImageCompositeMasked', inputs: { destination: ['4', 0], source: [String(base), 0], x: variant.x, y: variant.y, resize_source: false, mask: [String(base + 2), 0] } };
    workflow[String(base + 4)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_candidate${index + 1}`, images: [String(base + 3), 0] } };
  });
  return workflow;
}

function buildCharacterHeadUpscaleReinsertWorkflow({ filenamePrefix, bodyImage }) {
  assertCharacterToolAccess('character');
  return {
    '4': { class_type: 'LoadImage', inputs: { image: bodyImage } },
    '5': { class_type: 'ImageScale', inputs: { image: ['4', 0], upscale_method: 'lanczos', width: 1536, height: 2560, crop: 'disabled' } },
    '6': { class_type: 'ImageCrop', inputs: { image: ['4', 0], width: 270, height: 270, x: 285, y: 45 } },
    '7': { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x-UltraSharp.pth' } },
    '8': { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['7', 0], image: ['6', 0] } },
    '9': { class_type: 'ImageScale', inputs: { image: ['8', 0], upscale_method: 'lanczos', width: 540, height: 540, crop: 'disabled' } },
    '10': { class_type: 'SolidMask', inputs: { value: 1, width: 540, height: 540 } },
    '11': { class_type: 'FeatherMask', inputs: { mask: ['10', 0], left: 64, top: 64, right: 64, bottom: 64 } },
    '12': { class_type: 'ImageCompositeMasked', inputs: { destination: ['5', 0], source: ['9', 0], x: 570, y: 90, resize_source: false, mask: ['11', 0] } },
    '13': { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: ['12', 0] } }
  };
}

function buildCharacterSideStageWorkflow({
  caller,
  sourceImage = 'character_turnaround_source.png',
  sourceCrop = { x: 1008, y: 0, width: 565, height: 941 },
  filenamePrefix = 'DesktopAgent/character_stage3_side_comfy_source'
}) {
  assertCharacterToolAccess(caller);
  if (!sourceImage || /back_(?:output|candidate|approved)|stage3_back/i.test(sourceImage)) {
    throw new Error('侧面工作流禁止读取任何背面阶段输出。');
  }
  const crop = {
    x: Number(sourceCrop?.x),
    y: Number(sourceCrop?.y),
    width: Number(sourceCrop?.width),
    height: Number(sourceCrop?.height)
  };
  if (!Object.values(crop).every(Number.isInteger)
    || crop.x < 0 || crop.y < 0 || crop.width < 1 || crop.height < 1) {
    throw new Error('侧面素材裁切参数无效。');
  }
  return {
    '4': { class_type: 'LoadImage', inputs: { image: sourceImage } },
    '5': { class_type: 'ImageCrop', inputs: { image: ['4', 0], width: crop.width, height: crop.height, x: crop.x, y: crop.y } },
    '6': { class_type: 'ImageScale', inputs: { image: ['5', 0], upscale_method: 'lanczos', width: 768, height: 1280, crop: 'disabled' } },
    '7': { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: ['6', 0] } }
  };
}

function buildCharacterSideGenerationWorkflow({
  caller,
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  identityMasterImage = APPROVED_IDENTITY_IMAGE,
  approvedFrontImage = APPROVED_FRONT_FULL_BODY_IMAGE,
  sidePoseSheetImage = 'strict_male_side_pose_sheet.png',
  sidePoseCrop = { x: 1660, y: 0, width: 450, height: 1440 },
  ipAdapterModel = 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel = 'CLIP-ViT-H.safetensors',
  openPoseModel = 'control_v11p_sd15_openpose_fp16.safetensors',
  cannyModel = 'control_v11p_sd15_canny_fp16.safetensors',
  identityWeight = 0.42,
  outfitWeight = 0.72,
  openPoseStrength = 1.2,
  cannyStrength = 0.22
}) {
  assertCharacterToolAccess(caller);
  if (/back_(?:output|candidate|approved)|stage3_back/i.test(sidePoseSheetImage)) {
    throw new Error('侧面生成工作流禁止读取任何背面阶段输出。');
  }
  return {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '7': { class_type: 'LoadImage', inputs: { image: identityMasterImage } },
    '8': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '9': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } },
    '10': { class_type: 'IPAdapterAdvanced', inputs: { model: ['4', 0], ipadapter: ['9', 0], image: ['7', 0], clip_vision: ['8', 0], weight: identityWeight, weight_type: 'linear', combine_embeds: 'average', start_at: 0, end_at: 0.7, embeds_scaling: 'V only' } },
    '11': { class_type: 'LoadImage', inputs: { image: approvedFrontImage } },
    '12': { class_type: 'ImageCrop', inputs: { image: ['11', 0], width: 363, height: 933, x: 258, y: 250 } },
    '13': { class_type: 'IPAdapterAdvanced', inputs: { model: ['10', 0], ipadapter: ['9', 0], image: ['12', 0], clip_vision: ['8', 0], weight: outfitWeight, weight_type: 'style transfer precise', combine_embeds: 'average', start_at: 0, end_at: 0.78, embeds_scaling: 'K+V w/ C penalty' } },
    '14': { class_type: 'LoadImage', inputs: { image: sidePoseSheetImage } },
    '15': { class_type: 'ImageCrop', inputs: { image: ['14', 0], width: sidePoseCrop.width, height: sidePoseCrop.height, x: sidePoseCrop.x, y: sidePoseCrop.y } },
    '16': { class_type: 'OpenposePreprocessor', inputs: { image: ['15', 0], detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: 512, scale_stick_for_xinsr_cn: 'disable' } },
    '17': { class_type: 'ImageScale', inputs: { image: ['16', 0], upscale_method: 'nearest-exact', width: 512, height: 896, crop: 'disabled' } },
    '18': { class_type: 'ControlNetLoader', inputs: { control_net_name: openPoseModel } },
    '19': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['5', 0], negative: ['6', 0], control_net: ['18', 0], image: ['17', 0], strength: openPoseStrength, start_percent: 0, end_percent: 1, vae: ['4', 2] } },
    '20': { class_type: 'CannyEdgePreprocessor', inputs: { image: ['15', 0] } },
    '21': { class_type: 'ImageScale', inputs: { image: ['20', 0], upscale_method: 'nearest-exact', width: 512, height: 896, crop: 'disabled' } },
    '22': { class_type: 'ControlNetLoader', inputs: { control_net_name: cannyModel } },
    '23': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['19', 0], negative: ['19', 1], control_net: ['22', 0], image: ['21', 0], strength: cannyStrength, start_percent: 0, end_percent: 0.3, vae: ['4', 2] } },
    '24': { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, width: 512, height: 896 } },
    '25': { class_type: 'KSampler', inputs: { model: ['13', 0], positive: ['23', 0], negative: ['23', 1], latent_image: ['24', 0], seed: plan.seed, steps: plan.steps, cfg: plan.cfg, sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1 } },
    '26': { class_type: 'VAEDecode', inputs: { samples: ['25', 0], vae: ['4', 2] } },
    '27': { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: ['26', 0] } }
  };
}

const SIDE_HAIR_REPAIR_CANVAS = Object.freeze({ width: 768, height: 1280 });
const SIDE_HAIR_REPAIR_SOURCE_SIZE = 256;
const SIDE_HAIR_REPAIR_WORKING_SIZE = 512;
const FORBIDDEN_BACK_LANE_NAME = /(?:^|[\\/_.\-\s])(?:back|rear)(?:$|[\\/_.\-\s])|stage3[_-]?back|back(?:view|side|hair|stage|lane|output|candidate|approved|base|repair)|背面|背部|后视|後視/i;

function buildCharacterSideHairRepairWorkflow({
  caller,
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  baseSideImage,
  approvedFrontImage = APPROVED_FRONT_FULL_BODY_IMAGE,
  hairMaskImage,
  sideHairRoi = { x: 224, y: 48, width: SIDE_HAIR_REPAIR_SOURCE_SIZE, height: SIDE_HAIR_REPAIR_SOURCE_SIZE },
  frontHairCrop = { x: 258, y: 70, width: SIDE_HAIR_REPAIR_SOURCE_SIZE, height: SIDE_HAIR_REPAIR_SOURCE_SIZE },
  denoiseLevels = [0.2, 0.26, 0.32],
  ipAdapterModel = 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel = 'CLIP-ViT-H.safetensors',
  ipAdapterWeight = 0.32,
  inpaintGrow = 6
}) {
  assertCharacterToolAccess(caller);

  const namedInputs = {
    baseSideImage,
    approvedFrontImage,
    hairMaskImage,
    filenamePrefix,
    checkpoint: plan?.checkpoint,
    ipAdapterModel,
    clipVisionModel
  };
  Object.entries(namedInputs).forEach(([label, value]) => {
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Character side-hair repair requires a non-empty ${label}.`);
    }
    if (FORBIDDEN_BACK_LANE_NAME.test(value)) {
      throw new Error(`Character side-hair repair forbids back-lane paths or names in ${label}.`);
    }
  });

  const normalizeRoi = (value, label) => {
    const roi = {
      x: Number(value?.x),
      y: Number(value?.y),
      width: Number(value?.width),
      height: Number(value?.height)
    };
    if (!Object.values(roi).every(Number.isInteger)
      || roi.x < 0 || roi.y < 0
      || roi.width !== SIDE_HAIR_REPAIR_SOURCE_SIZE
      || roi.height !== SIDE_HAIR_REPAIR_SOURCE_SIZE
      || roi.x + roi.width > SIDE_HAIR_REPAIR_CANVAS.width
      || roi.y + roi.height > SIDE_HAIR_REPAIR_CANVAS.height) {
      throw new Error(`${label} must be one 256x256 source region inside the 768x1280 approved canvas.`);
    }
    return roi;
  };
  const sideRoi = normalizeRoi(sideHairRoi, 'sideHairRoi');
  const frontRoi = normalizeRoi(frontHairCrop, 'frontHairCrop');

  if (!Array.isArray(denoiseLevels) || denoiseLevels.length < 1 || denoiseLevels.length > 3) {
    throw new Error('Character side-hair repair requires 1 to 3 low-denoise candidates.');
  }
  const normalizedDenoise = denoiseLevels.map(Number);
  if (normalizedDenoise.some((value) => !Number.isFinite(value) || value < 0.18 || value > 0.42)
    || new Set(normalizedDenoise).size !== normalizedDenoise.length) {
    throw new Error('Character side-hair repair denoise levels must be unique values from 0.18 through 0.42.');
  }
  if (!Number.isFinite(Number(ipAdapterWeight))
    || Number(ipAdapterWeight) < 0.28 || Number(ipAdapterWeight) > 0.65) {
    throw new Error('Character side-hair repair IP-Adapter weight must be from 0.28 through 0.65.');
  }
  if (!Number.isInteger(Number(inpaintGrow)) || Number(inpaintGrow) < 0 || Number(inpaintGrow) > 12) {
    throw new Error('Character side-hair repair latent mask growth must be an integer from 0 through 12.');
  }
  if (!plan || typeof plan.checkpoint !== 'string' || !plan.checkpoint
    || typeof plan.samplerName !== 'string' || !plan.samplerName
    || typeof plan.scheduler !== 'string' || !plan.scheduler
    || !Number.isSafeInteger(plan.seed) || plan.seed < 0 || plan.seed >= 2_147_483_647
    || !Number.isInteger(plan.steps) || plan.steps < 1 || plan.steps > 150
    || !Number.isFinite(plan.cfg) || plan.cfg < 1 || plan.cfg > 30) {
    throw new Error('Character side-hair repair received an invalid bounded generation plan.');
  }
  if (typeof positivePrompt !== 'string' || !positivePrompt.trim()
    || typeof negativePrompt !== 'string' || !negativePrompt.trim()) {
    throw new Error('Character side-hair repair requires positive and negative prompts.');
  }

  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'LoadImage', inputs: { image: baseSideImage } },
    '6': { class_type: 'LoadImage', inputs: { image: approvedFrontImage } },
    '7': {
      class_type: 'ImageCrop',
      inputs: { image: ['6', 0], width: frontRoi.width, height: frontRoi.height, x: frontRoi.x, y: frontRoi.y }
    },
    '8': {
      class_type: 'ImageScale',
      inputs: {
        image: ['7', 0], upscale_method: 'lanczos',
        width: SIDE_HAIR_REPAIR_WORKING_SIZE, height: SIDE_HAIR_REPAIR_WORKING_SIZE, crop: 'disabled'
      }
    },
    '9': {
      class_type: 'PrepImageForClipVision',
      inputs: { image: ['8', 0], interpolation: 'LANCZOS', crop_position: 'center', sharpening: 0 }
    },
    '10': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '11': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } },
    // The repair mask is an explicit black/white control input.  Crop it in
    // source space, then use nearest-neighbour scaling so the boundary remains
    // pixel-aligned while the 256x256 repair window works at 512x512.
    '12': {
      class_type: 'LoadImageMask', inputs: { image: hairMaskImage, channel: 'red' }
    },
    '13': {
      class_type: 'CropMask',
      inputs: { mask: ['12', 0], x: sideRoi.x, y: sideRoi.y, width: sideRoi.width, height: sideRoi.height }
    },
    '14': { class_type: 'MaskToImage', inputs: { mask: ['13', 0] } },
    '15': {
      class_type: 'ImageScale',
      inputs: {
        image: ['14', 0], upscale_method: 'nearest-exact',
        width: SIDE_HAIR_REPAIR_WORKING_SIZE, height: SIDE_HAIR_REPAIR_WORKING_SIZE, crop: 'disabled'
      }
    },
    '16': { class_type: 'ImageToMask', inputs: { image: ['15', 0], channel: 'red' } },
    '17': {
      class_type: 'ImageCrop',
      inputs: { image: ['5', 0], width: sideRoi.width, height: sideRoi.height, x: sideRoi.x, y: sideRoi.y }
    },
    '18': {
      class_type: 'ImageScale',
      inputs: {
        image: ['17', 0], upscale_method: 'lanczos',
        width: SIDE_HAIR_REPAIR_WORKING_SIZE, height: SIDE_HAIR_REPAIR_WORKING_SIZE, crop: 'disabled'
      }
    },
    '19': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['4', 0], ipadapter: ['11', 0], image: ['9', 0], clip_vision: ['10', 0],
        weight: Number(ipAdapterWeight), weight_type: 'style transfer precise', combine_embeds: 'average',
        start_at: 0, end_at: 0.55, embeds_scaling: 'V only', attn_mask: ['16', 0]
      }
    },
    '20': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '21': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    // Low-denoise local refinement must start from the approved hair pixels.
    // VAEEncodeForInpaint replaces the masked latent with neutral grey, which
    // cannot regrow hair at denoise 0.20. Preserve the source latent and attach
    // a bounded noise mask instead.
    '22': { class_type: 'VAEEncode', inputs: { pixels: ['18', 0], vae: ['4', 2] } },
    // Convert the working mask back to its exact 256x256 source-space shape.
    // Nearest-neighbour scaling prevents interpolation from expanding its edge.
    '23': { class_type: 'MaskToImage', inputs: { mask: ['16', 0] } },
    '24': {
      class_type: 'ImageScale',
      inputs: {
        image: ['23', 0], upscale_method: 'nearest-exact',
        width: sideRoi.width, height: sideRoi.height, crop: 'disabled'
      }
    },
    '25': { class_type: 'ImageToMask', inputs: { image: ['24', 0], channel: 'red' } },
    '26': {
      class_type: 'GrowMask',
      inputs: { mask: ['16', 0], expand: Number(inpaintGrow), tapered_corners: true }
    },
    '27': { class_type: 'SetLatentNoiseMask', inputs: { samples: ['22', 0], mask: ['26', 0] } }
  };

  normalizedDenoise.forEach((denoise, index) => {
    const base = 100 + index * 10;
    const samplerId = String(base);
    const decodeId = String(base + 1);
    const scaledId = String(base + 2);
    const compositeId = String(base + 3);
    const alphaId = String(base + 4);
    const saveId = String(base + 5);
    workflow[samplerId] = {
      class_type: 'KSampler',
      inputs: {
        model: ['19', 0], positive: ['20', 0], negative: ['21', 0], latent_image: ['27', 0],
        seed: (plan.seed + index * 104729) % 2_147_483_647,
        steps: Math.max(26, Math.min(36, plan.steps)),
        cfg: Math.max(3.5, Math.min(5, plan.cfg)),
        sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise
      }
    };
    workflow[decodeId] = { class_type: 'VAEDecode', inputs: { samples: [samplerId, 0], vae: ['4', 2] } };
    workflow[scaledId] = {
      class_type: 'ImageScale',
      inputs: {
        image: [decodeId, 0], upscale_method: 'lanczos',
        width: sideRoi.width, height: sideRoi.height, crop: 'disabled'
      }
    };
    // Compositing onto the untouched full-size base with the exact external
    // mask makes every RGB pixel outside that mask structurally immutable.
    workflow[compositeId] = {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: ['5', 0], source: [scaledId, 0], x: sideRoi.x, y: sideRoi.y,
        resize_source: false, mask: ['25', 0]
      }
    };
    // LoadImage exposes the original inverse-alpha mask on output 1.  Reusing
    // it after compositing restores the approved 768x1280 alpha byte-for-byte.
    workflow[alphaId] = {
      class_type: 'JoinImageWithAlpha',
      inputs: { image: [compositeId, 0], alpha: ['5', 1] }
    };
    workflow[saveId] = {
      class_type: 'SaveImage',
      inputs: {
        filename_prefix: `${filenamePrefix}_d${String(denoise).replace('.', '')}`,
        images: [alphaId, 0]
      }
    };
  });
  return workflow;
}

function buildCharacterBackStageWorkflow({
  caller,
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  approvedFrontImage = APPROVED_FRONT_FULL_BODY_IMAGE,
  backPoseSheetImage = 'character_pose_sheet.png',
  ipAdapterModel = 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel = 'CLIP-ViT-H.safetensors',
  openPoseModel = 'control_v11p_sd15_openpose_fp16.safetensors',
  backPoseCrop = { x: 1024, y: 0, width: 512, height: 1024 },
  outfitWeight = 0.3,
  outfitEnd = 0.55,
  controlStrength = 1,
  controlEnd = 0.85,
  useCannySilhouette = false,
  cannyModel = 'control_v11p_sd15_canny_fp16.safetensors',
  cannyStrength = 0.22
}) {
  assertCharacterToolAccess(caller);
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '7': { class_type: 'LoadImage', inputs: { image: approvedFrontImage } },
    '8': { class_type: 'ImageCrop', inputs: { image: ['7', 0], width: 363, height: 933, x: 258, y: 250 } },
    '9': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '10': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } },
    '11': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['4', 0], ipadapter: ['10', 0], image: ['8', 0], clip_vision: ['9', 0],
        weight: outfitWeight, weight_type: 'style transfer precise', combine_embeds: 'average',
        start_at: 0, end_at: outfitEnd, embeds_scaling: 'V only'
      }
    },
    '12': { class_type: 'ControlNetLoader', inputs: { control_net_name: openPoseModel } },
    '13': { class_type: 'LoadImage', inputs: { image: backPoseSheetImage } },
    '14': { class_type: 'ImageCrop', inputs: { image: ['13', 0], width: backPoseCrop.width, height: backPoseCrop.height, x: backPoseCrop.x, y: backPoseCrop.y } },
    '15': { class_type: 'OpenposePreprocessor', inputs: { image: ['14', 0], detect_hand: 'enable', detect_body: 'enable', detect_face: 'disable', resolution: 512, scale_stick_for_xinsr_cn: 'disable' } },
    '16': { class_type: 'ImageScale', inputs: { image: ['15', 0], upscale_method: 'nearest-exact', width: 512, height: 896, crop: 'disabled' } },
    '17': { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['5', 0], negative: ['6', 0], control_net: ['12', 0], image: ['16', 0], strength: controlStrength, start_percent: 0, end_percent: controlEnd, vae: ['4', 2] } },
    '18': { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, width: 512, height: 896 } },
    '19': { class_type: 'KSampler', inputs: { model: ['11', 0], positive: ['17', 0], negative: ['17', 1], latent_image: ['18', 0], seed: plan.seed, steps: plan.steps, cfg: plan.cfg, sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise: 1 } },
    '20': { class_type: 'VAEDecode', inputs: { samples: ['19', 0], vae: ['4', 2] } },
    '21': { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: ['20', 0] } }
  };
  if (useCannySilhouette) {
    workflow['22'] = { class_type: 'CannyEdgePreprocessor', inputs: { image: ['7', 0] } };
    workflow['23'] = { class_type: 'ImageScale', inputs: { image: ['22', 0], upscale_method: 'nearest-exact', width: 512, height: 896, crop: 'disabled' } };
    workflow['24'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: cannyModel } };
    workflow['25'] = { class_type: 'ControlNetApplyAdvanced', inputs: { positive: ['17', 0], negative: ['17', 1], control_net: ['24', 0], image: ['23', 0], strength: cannyStrength, start_percent: 0, end_percent: 0.35, vae: ['4', 2] } };
    workflow['19'].inputs.positive = ['25', 0];
    workflow['19'].inputs.negative = ['25', 1];
  }
  return workflow;
}

function buildCharacterBackRepairWorkflow({
  caller,
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  baseBackImage,
  approvedFrontImage = APPROVED_FRONT_FULL_BODY_IMAGE,
  repairRegion,
  denoiseLevels = [0.22, 0.3, 0.38],
  ipAdapterModel = 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel = 'CLIP-ViT-H.safetensors',
  outfitWeight = 0.22,
  useOutfitAnchor = true,
  outfitAnchorCrop = { x: 258, y: 250, width: 363, height: 933 },
  feather = 12
}) {
  assertCharacterToolAccess(caller);
  if (!baseBackImage || /side/i.test(baseBackImage)) {
    throw new Error('背面修复工作流只允许读取独立背面底图，禁止读取侧面输出。');
  }
  const region = {
    x: Number(repairRegion?.x),
    y: Number(repairRegion?.y),
    width: Number(repairRegion?.width),
    height: Number(repairRegion?.height)
  };
  if (!Object.values(region).every(Number.isInteger)
    || region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1
    || region.x + region.width > 512 || region.y + region.height > 896) {
    throw new Error('背面局部修复蒙版必须位于 512x896 画布内。');
  }
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'LoadImage', inputs: { image: baseBackImage } },
    '11': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '12': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '13': { class_type: 'SolidMask', inputs: { value: 0, width: 512, height: 896 } },
    '14': { class_type: 'SolidMask', inputs: { value: 1, width: region.width, height: region.height } },
    '15': { class_type: 'MaskComposite', inputs: { destination: ['13', 0], source: ['14', 0], x: region.x, y: region.y, operation: 'add' } },
    '16': { class_type: 'FeatherMask', inputs: { mask: ['15', 0], left: feather, top: feather, right: feather, bottom: feather } },
    '17': { class_type: 'InpaintModelConditioning', inputs: { positive: ['11', 0], negative: ['12', 0], vae: ['4', 2], pixels: ['5', 0], mask: ['16', 0], noise_mask: true } }
  };
  let modelRef = ['4', 0];
  if (useOutfitAnchor) {
    const anchorCrop = {
      x: Number(outfitAnchorCrop?.x),
      y: Number(outfitAnchorCrop?.y),
      width: Number(outfitAnchorCrop?.width),
      height: Number(outfitAnchorCrop?.height)
    };
    if (!Object.values(anchorCrop).every(Number.isInteger)
      || anchorCrop.x < 0 || anchorCrop.y < 0
      || anchorCrop.width < 1 || anchorCrop.height < 1) {
      throw new Error('Character back-repair outfit anchor crop must use positive integer coordinates.');
    }
    workflow['6'] = { class_type: 'LoadImage', inputs: { image: approvedFrontImage } };
    workflow['7'] = {
      class_type: 'ImageCrop',
      inputs: {
        image: ['6', 0],
        width: anchorCrop.width,
        height: anchorCrop.height,
        x: anchorCrop.x,
        y: anchorCrop.y
      }
    };
    workflow['8'] = { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } };
    workflow['9'] = { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } };
    workflow['10'] = {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['4', 0], ipadapter: ['9', 0], image: ['7', 0], clip_vision: ['8', 0],
        weight: outfitWeight, weight_type: 'style transfer precise', combine_embeds: 'average',
        start_at: 0, end_at: 0.55, embeds_scaling: 'V only'
      }
    };
    modelRef = ['10', 0];
  }
  denoiseLevels.slice(0, 4).forEach((denoise, index) => {
    const base = 100 + index * 10;
    workflow[String(base)] = {
      class_type: 'KSampler',
      inputs: {
        model: modelRef, positive: ['17', 0], negative: ['17', 1], latent_image: ['17', 2],
        seed: (plan.seed + index * 104729) % 2_147_483_647,
        steps: Math.max(28, plan.steps), cfg: Math.min(5.5, plan.cfg),
        sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise
      }
    };
    workflow[String(base + 1)] = { class_type: 'VAEDecode', inputs: { samples: [String(base), 0], vae: ['4', 2] } };
    workflow[String(base + 2)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_d${String(denoise).replace('.', '')}`, images: [String(base + 1), 0] } };
  });
  return workflow;
}

function buildCharacterBackBootRepairWorkflow({
  caller,
  plan,
  positivePrompt,
  negativePrompt,
  filenamePrefix,
  baseBackImage,
  approvedFrontImage = APPROVED_FRONT_FULL_BODY_IMAGE,
  baseCanvas = { width: 512, height: 896 },
  baseCrop = { x: 125, y: 670, width: 270, height: 215 },
  approvedFrontCanvas = { width: 768, height: 1280 },
  approvedFrontBootCrop = { x: 270, y: 1000, width: 340, height: 220 },
  workingCanvas = { width: 640, height: 512 },
  workingRepairStartY = 119,
  sourceRepairStartY = 70,
  denoiseLevels = [0.34, 0.42, 0.5],
  ipAdapterModel = 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel = 'CLIP-ViT-H.safetensors',
  cannyModel = 'control_v11p_sd15_canny_fp16.safetensors',
  outfitWeight = 0.34,
  outfitEnd = 0.44,
  useCanny = false,
  cannyStrength = 0.24,
  cannyEnd = 0.32,
  workingSubjectGrow = 20,
  sourceSubjectGrow = 8,
  outsoleGuide = null,
  sourceOutsoleBoxes = null,
  feather = { workingTop: 18, workingSide: 12, workingBottom: 6, sourceTop: 6, sourceSide: 5, sourceBottom: 3 }
}) {
  assertCharacterToolAccess(caller);
  if (!baseBackImage || /side/i.test(baseBackImage) || !/back/i.test(baseBackImage)) {
    throw new Error('Back boot repair only accepts its own back-lane base image; side outputs are forbidden.');
  }
  if (!approvedFrontImage || /side|back/i.test(approvedFrontImage) || !/front|approved/i.test(approvedFrontImage)) {
    throw new Error('Back boot repair footwear anchor must be the approved front image.');
  }
  const canvas = (value, label) => {
    const normalized = { width: Number(value?.width), height: Number(value?.height) };
    if (!Object.values(normalized).every(Number.isInteger)
      || normalized.width < 1 || normalized.height < 1) {
      throw new Error(`${label} must use positive integer dimensions.`);
    }
    return normalized;
  };
  const box = (value, bounds, label) => {
    const normalized = {
      x: Number(value?.x), y: Number(value?.y),
      width: Number(value?.width), height: Number(value?.height)
    };
    if (!Object.values(normalized).every(Number.isInteger)
      || normalized.x < 0 || normalized.y < 0
      || normalized.width < 1 || normalized.height < 1
      || normalized.x + normalized.width > bounds.width
      || normalized.y + normalized.height > bounds.height) {
      throw new Error(`${label} must stay inside its declared source canvas.`);
    }
    return normalized;
  };
  const backBounds = canvas(baseCanvas, 'Back canvas');
  const frontBounds = canvas(approvedFrontCanvas, 'Approved-front canvas');
  const workBounds = canvas(workingCanvas, 'Back boot working canvas');
  const backBox = box(baseCrop, backBounds, 'Back boot crop');
  const anchorBox = box(approvedFrontBootCrop, frontBounds, 'Approved-front boot crop');
  const workingStart = Number(workingRepairStartY);
  const sourceStart = Number(sourceRepairStartY);
  if (workBounds.width < 256 || workBounds.width > 1024
    || workBounds.height < 256 || workBounds.height > 1024
    || workBounds.width % 8 !== 0 || workBounds.height % 8 !== 0
    || !Number.isInteger(workingStart) || workingStart < 0 || workingStart >= workBounds.height
    || !Number.isInteger(sourceStart) || sourceStart < 0 || sourceStart >= backBox.height) {
    throw new Error('Back boot repair working canvas or mask boundary is invalid.');
  }
  const featherValues = [
    feather?.workingTop, feather?.workingSide, feather?.workingBottom,
    feather?.sourceTop, feather?.sourceSide, feather?.sourceBottom
  ].map(Number);
  if (featherValues.some((value) => !Number.isInteger(value) || value < 0 || value > 64)
    || !Number.isFinite(Number(outfitWeight)) || Number(outfitWeight) < 0 || Number(outfitWeight) > 1.5
    || !Number.isFinite(Number(outfitEnd)) || Number(outfitEnd) < 0 || Number(outfitEnd) > 1
    || !Number.isFinite(Number(cannyStrength)) || Number(cannyStrength) < 0 || Number(cannyStrength) > 1.5
    || !Number.isFinite(Number(cannyEnd)) || Number(cannyEnd) < 0 || Number(cannyEnd) > 1
    || !Number.isInteger(Number(workingSubjectGrow)) || Number(workingSubjectGrow) < 0 || Number(workingSubjectGrow) > 96
    || !Number.isInteger(Number(sourceSubjectGrow)) || Number(sourceSubjectGrow) < 0 || Number(sourceSubjectGrow) > 32) {
    throw new Error('Back boot repair feather and conditioning strengths are outside safe bounds.');
  }
  const levels = denoiseLevels.slice(0, 4).map(Number);
  if (!levels.length || levels.some((value) => !Number.isFinite(value) || value < 0.2 || value > 0.75)) {
    throw new Error('Back boot repair denoise levels must stay between 0.2 and 0.75.');
  }
  // Keep the 270x215 source aspect ratio at 640x512.  The old square 512x512
  // resize made both legs taller/narrower and systematically suppressed sole
  // width.  The approved-front crop is separately padded to a square before
  // CLIP Vision so IPAdapter does not center-crop away the outer boot edges.
  const anchorScaledWidth = 512;
  const anchorScaledHeight = Math.max(8, Math.round(anchorBox.height * anchorScaledWidth / anchorBox.width / 8) * 8);
  const anchorPadTop = Math.floor((512 - anchorScaledHeight) / 2);
  const anchorPadBottom = 512 - anchorScaledHeight - anchorPadTop;
  if (anchorScaledHeight > 512 || anchorPadTop < 0 || anchorPadBottom < 0) {
    throw new Error('Approved-front boot crop cannot be safely padded for CLIP Vision.');
  }

  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': { class_type: 'LoadImage', inputs: { image: baseBackImage } },
    '6': {
      class_type: 'ImageCrop',
      inputs: { image: ['5', 0], width: backBox.width, height: backBox.height, x: backBox.x, y: backBox.y }
    },
    '7': {
      class_type: 'ImageScale', inputs: {
        image: ['6', 0], upscale_method: 'lanczos',
        width: workBounds.width, height: workBounds.height, crop: 'disabled'
      }
    },
    '8': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '9': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '10': { class_type: 'SolidMask', inputs: { value: 0, width: workBounds.width, height: workBounds.height } },
    '11': { class_type: 'SolidMask', inputs: { value: 1, width: workBounds.width, height: workBounds.height - workingStart } },
    '12': {
      class_type: 'MaskComposite',
      inputs: { destination: ['10', 0], source: ['11', 0], x: 0, y: workingStart, operation: 'add' }
    },
    '13': {
      class_type: 'FeatherMask',
      inputs: {
        mask: ['12', 0], left: feather.workingSide, top: feather.workingTop,
        right: feather.workingSide, bottom: feather.workingBottom
      }
    },
    // LoadImage exposes transparent pixels as a mask.  Invert it to obtain the
    // subject silhouette, crop it to the repair patch and grow it slightly so
    // the model can add a thicker outsole without touching the middle/background.
    '14': {
      class_type: 'CropMask',
      inputs: { mask: ['5', 1], x: backBox.x, y: backBox.y, width: backBox.width, height: backBox.height }
    },
    '15': { class_type: 'InvertMask', inputs: { mask: ['14', 0] } },
    '16': { class_type: 'MaskToImage', inputs: { mask: ['15', 0] } },
    '17': {
      class_type: 'ImageScale', inputs: {
        image: ['16', 0], upscale_method: 'bilinear',
        width: workBounds.width, height: workBounds.height, crop: 'disabled'
      }
    },
    '18': { class_type: 'ImageToMask', inputs: { image: ['17', 0], channel: 'red' } },
    '19': { class_type: 'GrowMask', inputs: { mask: ['18', 0], expand: Number(workingSubjectGrow), tapered_corners: true } },
    '20': {
      class_type: 'MaskComposite',
      inputs: { destination: ['13', 0], source: ['19', 0], x: 0, y: 0, operation: 'multiply' }
    },
    '21': {
      class_type: 'InpaintModelConditioning',
      inputs: { positive: ['8', 0], negative: ['9', 0], vae: ['4', 2], pixels: ['7', 0], mask: ['20', 0], noise_mask: true }
    },
    '22': { class_type: 'LoadImage', inputs: { image: approvedFrontImage } },
    '23': {
      class_type: 'ImageCrop',
      inputs: { image: ['22', 0], width: anchorBox.width, height: anchorBox.height, x: anchorBox.x, y: anchorBox.y }
    },
    '24': {
      class_type: 'ImageScale',
      inputs: {
        image: ['23', 0], upscale_method: 'lanczos',
        width: anchorScaledWidth, height: anchorScaledHeight, crop: 'disabled'
      }
    },
    '25': {
      class_type: 'ImagePadForOutpaint', inputs: {
        image: ['24', 0], left: 0, top: anchorPadTop, right: 0, bottom: anchorPadBottom, feathering: 0
      }
    },
    '26': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '27': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } },
    '28': {
      class_type: 'IPAdapterAdvanced',
      inputs: {
        model: ['4', 0], ipadapter: ['27', 0], image: ['25', 0], clip_vision: ['26', 0],
        weight: outfitWeight, weight_type: 'style transfer precise', combine_embeds: 'average',
        start_at: 0, end_at: outfitEnd, embeds_scaling: 'V only'
      }
    },
    '29': { class_type: 'GrowMask', inputs: { mask: ['15', 0], expand: Number(sourceSubjectGrow), tapered_corners: true } },
    '30': {
      class_type: 'FeatherMask', inputs: {
        mask: ['29', 0], left: feather.sourceSide, top: feather.sourceTop,
        right: feather.sourceSide, bottom: feather.sourceBottom
      }
    },
    '31': { class_type: 'SolidMask', inputs: { value: 0, width: backBox.width, height: backBox.height } },
    '32': { class_type: 'SolidMask', inputs: { value: 1, width: backBox.width, height: backBox.height - sourceStart } },
    '33': {
      class_type: 'MaskComposite',
      inputs: { destination: ['31', 0], source: ['32', 0], x: 0, y: sourceStart, operation: 'add' }
    },
    // Multiply by the hard y>=740 band after feathering.  This is the
    // deterministic guard that prevents any repair pixel from changing the
    // approved head, body, coat or upper trousers.
    '34': {
      class_type: 'MaskComposite',
      inputs: { destination: ['30', 0], source: ['33', 0], x: 0, y: 0, operation: 'multiply' }
    }
  };
  let guideImageRef = ['7', 0];
  if (outsoleGuide) {
    const guideBoxes = ['left', 'right'].map((key) => box(outsoleGuide[key], workBounds, `${key} outsole guide`));
    const guideColor = Number(outsoleGuide.color ?? 0x16191d);
    if (!Number.isInteger(guideColor) || guideColor < 0 || guideColor > 0xffffff) {
      throw new Error('Outsole guide color must be a 24-bit integer.');
    }
    workflow['40'] = {
      class_type: 'EmptyImage',
      inputs: { width: workBounds.width, height: workBounds.height, batch_size: 1, color: guideColor }
    };
    workflow['41'] = { class_type: 'SolidMask', inputs: { value: 0, width: workBounds.width, height: workBounds.height } };
    workflow['42'] = { class_type: 'SolidMask', inputs: { value: 1, width: guideBoxes[0].width, height: guideBoxes[0].height } };
    workflow['43'] = {
      class_type: 'MaskComposite', inputs: {
        destination: ['41', 0], source: ['42', 0], x: guideBoxes[0].x, y: guideBoxes[0].y, operation: 'add'
      }
    };
    workflow['44'] = { class_type: 'SolidMask', inputs: { value: 1, width: guideBoxes[1].width, height: guideBoxes[1].height } };
    workflow['45'] = {
      class_type: 'MaskComposite', inputs: {
        destination: ['43', 0], source: ['44', 0], x: guideBoxes[1].x, y: guideBoxes[1].y, operation: 'add'
      }
    };
    workflow['46'] = {
      class_type: 'FeatherMask',
      inputs: { mask: ['45', 0], left: 5, top: 3, right: 5, bottom: 2 }
    };
    workflow['47'] = {
      class_type: 'ImageCompositeMasked',
      inputs: { destination: ['7', 0], source: ['40', 0], x: 0, y: 0, resize_source: false, mask: ['46', 0] }
    };
    workflow['48'] = {
      class_type: 'MaskComposite',
      inputs: { destination: ['20', 0], source: ['46', 0], x: 0, y: 0, operation: 'add' }
    };
    guideImageRef = ['47', 0];
    workflow['21'].inputs.pixels = guideImageRef;
    workflow['21'].inputs.mask = ['48', 0];
  }
  let sourceZoneRef = ['33', 0];
  if (sourceOutsoleBoxes) {
    const zones = ['left', 'right'].map((key) => box(sourceOutsoleBoxes[key], {
      width: backBox.width,
      height: backBox.height
    }, `${key} source outsole zone`));
    workflow['49'] = { class_type: 'SolidMask', inputs: { value: 0, width: backBox.width, height: backBox.height } };
    workflow['50'] = { class_type: 'SolidMask', inputs: { value: 1, width: zones[0].width, height: zones[0].height } };
    workflow['51'] = {
      class_type: 'MaskComposite', inputs: {
        destination: ['49', 0], source: ['50', 0], x: zones[0].x, y: zones[0].y, operation: 'add'
      }
    };
    workflow['52'] = { class_type: 'SolidMask', inputs: { value: 1, width: zones[1].width, height: zones[1].height } };
    workflow['53'] = {
      class_type: 'MaskComposite', inputs: {
        destination: ['51', 0], source: ['52', 0], x: zones[1].x, y: zones[1].y, operation: 'add'
      }
    };
    workflow['54'] = {
      class_type: 'FeatherMask',
      inputs: { mask: ['53', 0], left: 2, top: 2, right: 2, bottom: 1 }
    };
    workflow['55'] = {
      class_type: 'MaskComposite',
      inputs: { destination: ['54', 0], source: ['33', 0], x: 0, y: 0, operation: 'multiply' }
    };
    sourceZoneRef = ['55', 0];
  }
  let conditioningRef = ['21', 0];
  let negativeConditioningRef = ['21', 1];
  if (useCanny) {
    workflow['35'] = {
      class_type: 'CannyEdgePreprocessor', inputs: {
        image: guideImageRef, low_threshold: 100, high_threshold: 210,
        resolution: Math.max(workBounds.width, workBounds.height)
      }
    };
    workflow['36'] = { class_type: 'ControlNetLoader', inputs: { control_net_name: cannyModel } };
    workflow['37'] = {
      class_type: 'ControlNetApplyAdvanced', inputs: {
        positive: ['21', 0], negative: ['21', 1], control_net: ['36', 0], image: ['35', 0],
        strength: cannyStrength, start_percent: 0, end_percent: cannyEnd, vae: ['4', 2]
      }
    };
    conditioningRef = ['37', 0];
    negativeConditioningRef = ['37', 1];
  }
  levels.forEach((denoise, index) => {
    const base = 100 + index * 20;
    workflow[String(base)] = {
      class_type: 'KSampler',
      inputs: {
        model: ['28', 0], positive: conditioningRef, negative: negativeConditioningRef, latent_image: ['21', 2],
        seed: (plan.seed + index * 104729) % 2_147_483_647,
        steps: Math.max(40, plan.steps), cfg: Math.min(5.2, Math.max(4.6, plan.cfg)),
        sampler_name: plan.samplerName, scheduler: plan.scheduler, denoise
      }
    };
    workflow[String(base + 1)] = { class_type: 'VAEDecode', inputs: { samples: [String(base), 0], vae: ['4', 2] } };
    workflow[String(base + 2)] = {
      class_type: 'ImageScale',
      inputs: { image: [String(base + 1), 0], upscale_method: 'lanczos', width: backBox.width, height: backBox.height, crop: 'disabled' }
    };
    workflow[String(base + 3)] = {
      class_type: 'ImageToMask',
      inputs: { image: [String(base + 2), 0], channel: 'red' }
    };
    workflow[String(base + 4)] = {
      class_type: 'ThresholdMask',
      // The generated subject is near-black while the neutral studio pixels
      // are much lighter.  Build alpha from actual generated boot pixels so a
      // grown geometry allowance cannot turn background into opaque halos.
      inputs: { mask: [String(base + 3), 0], value: 0.2 }
    };
    workflow[String(base + 5)] = { class_type: 'InvertMask', inputs: { mask: [String(base + 4), 0] } };
    workflow[String(base + 6)] = {
      class_type: 'GrowMask',
      inputs: { mask: [String(base + 5), 0], expand: 1, tapered_corners: true }
    };
    workflow[String(base + 7)] = {
      class_type: 'FeatherMask',
      inputs: { mask: [String(base + 6), 0], left: 1, top: 1, right: 1, bottom: 1 }
    };
    workflow[String(base + 8)] = {
      class_type: 'MaskComposite',
      inputs: { destination: [String(base + 7), 0], source: ['34', 0], x: 0, y: 0, operation: 'multiply' }
    };
    workflow[String(base + 13)] = {
      class_type: 'MaskComposite',
      inputs: { destination: [String(base + 8), 0], source: sourceZoneRef, x: 0, y: 0, operation: 'multiply' }
    };
    workflow[String(base + 9)] = {
      class_type: 'ImageCompositeMasked',
      inputs: {
        destination: ['5', 0], source: [String(base + 2), 0], x: backBox.x, y: backBox.y,
        resize_source: false, mask: [String(base + 13), 0]
      }
    };
    workflow[String(base + 10)] = {
      class_type: 'MaskComposite',
      // LoadImage's MASK is 1 for transparent pixels. Subtract the grown
      // generated boot foreground so newly thickened soles retain alpha.
      inputs: {
        destination: ['5', 1], source: [String(base + 13), 0], x: backBox.x, y: backBox.y,
        operation: 'subtract'
      }
    };
    workflow[String(base + 11)] = {
      class_type: 'JoinImageWithAlpha',
      inputs: { image: [String(base + 9), 0], alpha: [String(base + 10), 0] }
    };
    workflow[String(base + 12)] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: `${filenamePrefix}_d${String(denoise).replace('.', '')}`, images: [String(base + 11), 0] }
    };
  });
  return workflow;
}

function buildCharacterBackFabricPatchWorkflow({
  caller,
  baseBackImage,
  filenamePrefix = 'DesktopAgent/character_stage3_back_fabric_patch',
  threshold = 0.28,
  variants = [
    { source: { x: 205, y: 205, width: 102, height: 110 }, target: { x: 148, y: 312, width: 222, height: 92 }, feather: 10 },
    { source: { x: 200, y: 220, width: 112, height: 90 }, target: { x: 150, y: 318, width: 220, height: 82 }, feather: 8 },
    { source: { x: 210, y: 230, width: 92, height: 80 }, target: { x: 155, y: 325, width: 210, height: 72 }, feather: 6 }
  ]
}) {
  assertCharacterToolAccess(caller);
  if (!baseBackImage || /side/i.test(baseBackImage)) {
    throw new Error('背面布料补片工作流禁止读取侧面阶段输出。');
  }
  const workflow = {
    '4': { class_type: 'LoadImage', inputs: { image: baseBackImage } },
    '5': { class_type: 'ImageToMask', inputs: { image: ['4', 0], channel: 'red' } },
    '6': { class_type: 'ThresholdMask', inputs: { mask: ['5', 0], value: threshold } },
    '7': { class_type: 'InvertMask', inputs: { mask: ['6', 0] } },
    '8': { class_type: 'GrowMask', inputs: { mask: ['7', 0], expand: -2, tapered_corners: true } }
  };
  variants.slice(0, 4).forEach((variant, index) => {
    const { source, target } = variant;
    for (const box of [source, target]) {
      if (![box?.x, box?.y, box?.width, box?.height].every(Number.isInteger)
        || box.x < 0 || box.y < 0 || box.width < 1 || box.height < 1
        || box.x + box.width > 512 || box.y + box.height > 896) {
        throw new Error('背面布料补片坐标必须位于 512x896 画布内。');
      }
    }
    const base = 100 + index * 10;
    workflow[String(base)] = { class_type: 'CropMask', inputs: { mask: ['8', 0], x: target.x, y: target.y, width: target.width, height: target.height } };
    workflow[String(base + 1)] = { class_type: 'FeatherMask', inputs: { mask: [String(base), 0], left: variant.feather, top: variant.feather, right: variant.feather, bottom: variant.feather } };
    workflow[String(base + 2)] = { class_type: 'ImageCrop', inputs: { image: ['4', 0], width: source.width, height: source.height, x: source.x, y: source.y } };
    workflow[String(base + 3)] = { class_type: 'ImageScale', inputs: { image: [String(base + 2), 0], upscale_method: 'lanczos', width: target.width, height: target.height, crop: 'disabled' } };
    workflow[String(base + 4)] = { class_type: 'ImageCompositeMasked', inputs: { destination: ['4', 0], source: [String(base + 3), 0], x: target.x, y: target.y, resize_source: false, mask: [String(base + 1), 0] } };
    workflow[String(base + 5)] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_v${index + 1}`, images: [String(base + 4), 0] } };
  });
  return workflow;
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;

function exactObjectKeys(value, expectedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).sort().join('|') === [...expectedKeys].sort().join('|');
}

function exactStringSet(value, expectedValues) {
  return Array.isArray(value)
    && value.every((item) => typeof item === 'string')
    && [...new Set(value)].sort().join('|') === [...expectedValues].sort().join('|');
}

function approvalProfileForTool(tool) {
  if (tool?.id === STAGE3_APPROVAL_PROFILES.FRONT_SIDE.toolId) {
    return STAGE3_APPROVAL_PROFILES.FRONT_SIDE;
  }
  if (tool?.id === STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.toolId) {
    return STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK;
  }
  return null;
}

function stageReportPassed(report, threshold, expectedStage) {
  const result = report?.result || report;
  const required = STAGE3_REQUIRED_METRICS[expectedStage] || [];
  const declared = new Set(Array.isArray(result?.requiredMetrics) ? result.requiredMetrics : []);
  const metricList = Array.isArray(result?.metrics) ? result.metrics : [];
  const metricKeys = metricList.map((metric) => metric?.key).filter((key) => typeof key === 'string');
  if (metricKeys.length !== new Set(metricKeys).size) return false;
  const metrics = new Map(metricList.map((metric) => [metric.key, metric]));
  return result?.stage === expectedStage
    && result?.passed === true
    && typeof result.stageScore === 'number'
    && Number.isInteger(result.stageScore)
    && result.stageScore >= threshold
    && Array.isArray(result.missingMetrics)
    && result.missingMetrics.length === 0
    && Array.isArray(result.hardFailures)
    && result.hardFailures.length === 0
    && required.every((key) => declared.has(key))
    && required.every((key) => typeof metrics.get(key)?.score === 'number'
      && Number.isInteger(metrics.get(key).score)
      && metrics.get(key).score >= threshold);
}

function approvalCompleteForProfile(tool, profile) {
  if (!profile || tool?.id !== profile.toolId || tool?.policy !== STAGE3_APPROVAL_POLICY) return false;
  if (tool.status !== 'approved') return false;
  const approval = tool.approval || {};
  if (approval.complete !== true) return false;
  const isLegacyFullProfile = profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK
    && approval.profile === undefined;
  if (!isLegacyFullProfile && approval.profile !== profile.id) return false;
  if (profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE) {
    if (typeof approval.threshold !== 'number' || !Number.isFinite(approval.threshold) || approval.threshold < 85
      || !exactStringSet(approval.requiredViews, profile.views)
      || !exactStringSet(approval.requiredReports, profile.reportKeys)
      || !exactStringSet(approval.requiredAssetHashes, profile.views)
      || !exactStringSet(approval.pendingViews, profile.pendingViews)
      || approval.upgradeTarget !== profile.upgradeTarget) {
      return false;
    }
  } else {
    if (approval.requiredViews !== undefined && !exactStringSet(approval.requiredViews, profile.views)) return false;
    if (approval.requiredReports !== undefined && !exactStringSet(approval.requiredReports, profile.reportKeys)) return false;
    if (approval.requiredAssetHashes !== undefined && !exactStringSet(approval.requiredAssetHashes, profile.views)) return false;
  }
  const approvedAssets = tool.approvedAssets || {};
  const threshold = Math.max(85, Number.isFinite(Number(approval.threshold)) ? Number(approval.threshold) : 85);
  const assetHashes = approval.assetHashes || {};
  if (profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE
    && (!exactObjectKeys(approvedAssets, profile.views) || !exactObjectKeys(assetHashes, profile.views))) {
    return false;
  }
  const normalizedHashes = {};
  for (const view of profile.views) {
    if (!String(approvedAssets[view]?.filename || approvedAssets[view]?.path || '').trim()) return false;
    const assetHash = String(approvedAssets[view]?.sha256 || '');
    const approvedHash = String(assetHashes[view] || '');
    if (!SHA256_PATTERN.test(assetHash) || assetHash.toLowerCase() !== approvedHash.toLowerCase()) return false;
    normalizedHashes[view] = approvedHash.toLowerCase();
  }
  const reports = approval.reports || {};
  if (profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE && !exactObjectKeys(reports, profile.reportKeys)) return false;
  for (const view of profile.views) {
    if (!stageReportPassed(reports[view], threshold, profile.viewStages[view])) return false;
  }
  if (!stageReportPassed(reports.joint, threshold, profile.jointStage)) return false;
  for (const view of profile.views) {
    const reportHash = String(reports[view]?.assetSha256 || reports[view]?.assetHash || '');
    if (reportHash.toLowerCase() !== normalizedHashes[view]) return false;
  }
  const jointHashes = reports.joint?.assetHashes || {};
  if (profile === STAGE3_APPROVAL_PROFILES.FRONT_SIDE && !exactObjectKeys(jointHashes, profile.views)) return false;
  return profile.views.every((view) =>
    String(jointHashes[view] || '').toLowerCase() === normalizedHashes[view]
  );
}

function frontSideApprovalComplete(tool) {
  return approvalCompleteForProfile(tool, STAGE3_APPROVAL_PROFILES.FRONT_SIDE);
}

function stage3ApprovalComplete(tool) {
  const profile = approvalProfileForTool(tool);
  if (profile) return approvalCompleteForProfile(tool, profile);
  // Any future tool declaring this approval policy must be explicitly added to
  // approvalProfileForTool. Unknown approval-gated tools fail closed.
  if (tool?.policy === STAGE3_APPROVAL_POLICY) return false;
  return true;
}

function readApprovedStage3Assets(tool) {
  if (tool?.id !== CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND) {
    throw new Error('CHARACTER_STAGE3_TOOL_REQUIRED: approved turnaround assets can only be read from the stage-3 bundle.');
  }
  if (!stage3ApprovalComplete(tool)) {
    throw new Error('CHARACTER_STAGE3_APPROVAL_INCOMPLETE: approved assets remain unavailable until all hashes and critic reports pass.');
  }
  return structuredClone(tool.approvedAssets);
}

function readApprovedFrontSideAssets(tool) {
  if (tool?.id !== CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE) {
    throw new Error('CHARACTER_FRONT_SIDE_TOOL_REQUIRED: approved front/side assets can only be read from the front-side bundle.');
  }
  if (!frontSideApprovalComplete(tool)) {
    throw new Error('CHARACTER_FRONT_SIDE_APPROVAL_INCOMPLETE: approved assets remain unavailable until front, side and front-side joint evidence pass.');
  }
  return structuredClone(tool.approvedAssets);
}

function pathIsWithinRoot(filePath, rootPath) {
  const relative = path.relative(rootPath, filePath);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function hashApprovedPng(filePath, allowedRoots) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.png') {
    throw new Error('CHARACTER_STAGE3_ASSET_INVALID: every approved asset must be an absolute PNG path.');
  }
  const resolved = path.resolve(filePath);
  const realPath = fs.realpathSync(resolved);
  const roots = (Array.isArray(allowedRoots) ? allowedRoots : [])
    .filter((root) => typeof root === 'string' && path.isAbsolute(root))
    .map((root) => fs.realpathSync(path.resolve(root)));
  if (!roots.length || !roots.some((root) => pathIsWithinRoot(realPath, root))) {
    throw new Error('CHARACTER_STAGE3_ASSET_OUTSIDE_ALLOWED_ROOT: approved assets must stay inside an explicitly allowed local directory.');
  }
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error('CHARACTER_STAGE3_ASSET_INVALID: symbolic links and non-files are not accepted as approved assets.');
  }
  if (stat.size < 8 || stat.size > 50 * 1024 * 1024) {
    throw new Error('CHARACTER_STAGE3_ASSET_INVALID: approved PNG size is outside the 8-byte to 50MB safety range.');
  }
  const bytes = fs.readFileSync(resolved);
  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!bytes.subarray(0, 8).equals(pngSignature)) {
    throw new Error('CHARACTER_STAGE3_ASSET_INVALID: file extension is PNG but the file signature is not.');
  }
  return {
    path: realPath,
    filename: path.basename(realPath),
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  };
}

function registerApprovedStage3Bundle({ tool, assetPaths, reports, allowedRoots, threshold = 85 }) {
  if (tool?.id !== CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND) {
    throw new Error('CHARACTER_STAGE3_TOOL_REQUIRED: only the stage-3 turnaround manifest entry can register this bundle.');
  }
  const approvedAssets = Object.fromEntries(
    ['front', 'side', 'back'].map((view) => [view, hashApprovedPng(assetPaths?.[view], allowedRoots)])
  );
  const assetHashes = Object.fromEntries(
    Object.entries(approvedAssets).map(([view, asset]) => [view, asset.sha256])
  );
  const registered = {
    ...structuredClone(tool),
    available: true,
    unavailableReason: '',
    status: 'approved',
    dispatchable: false,
    approvedAssets,
    approval: {
      profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.id,
      complete: true,
      threshold: Math.max(85, Number.isFinite(Number(threshold)) ? Number(threshold) : 85),
      requiredViews: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.views],
      requiredReports: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.reportKeys],
      requiredAssetHashes: [...STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.views],
      pendingViews: [],
      assetHashes,
      reports: structuredClone(reports || {})
    }
  };
  if (!stage3ApprovalComplete(registered)) {
    throw new Error('CHARACTER_STAGE3_APPROVAL_INCOMPLETE: local SHA-256 bindings or required side/back/joint critic evidence did not pass.');
  }
  return registered;
}

function registerApprovedFrontSideBundle({ tool, assetPaths, reports, allowedRoots, threshold = 85 }) {
  const profile = STAGE3_APPROVAL_PROFILES.FRONT_SIDE;
  if (tool?.id !== profile.toolId) {
    throw new Error('CHARACTER_FRONT_SIDE_TOOL_REQUIRED: only the front-side manifest entry can register this bundle.');
  }
  if (!exactObjectKeys(assetPaths, profile.views) || !exactObjectKeys(reports, profile.reportKeys)) {
    throw new Error('CHARACTER_FRONT_SIDE_VIEW_SET_MISMATCH: registration accepts exactly front and side assets plus front, side and joint reports.');
  }
  const approvedAssets = Object.fromEntries(
    profile.views.map((view) => [view, hashApprovedPng(assetPaths?.[view], allowedRoots)])
  );
  const assetHashes = Object.fromEntries(
    Object.entries(approvedAssets).map(([view, asset]) => [view, asset.sha256])
  );
  const registered = {
    ...structuredClone(tool),
    available: true,
    unavailableReason: '',
    status: 'approved',
    dispatchable: false,
    approvedAssets,
    approval: {
      profile: profile.id,
      complete: true,
      threshold: Math.max(85, Number.isFinite(Number(threshold)) ? Number(threshold) : 85),
      requiredViews: [...profile.views],
      requiredReports: [...profile.reportKeys],
      requiredAssetHashes: [...profile.views],
      pendingViews: [...profile.pendingViews],
      upgradeTarget: profile.upgradeTarget,
      assetHashes,
      reports: structuredClone(reports || {})
    }
  };
  if (!frontSideApprovalComplete(registered)) {
    throw new Error('CHARACTER_FRONT_SIDE_APPROVAL_INCOMPLETE: local SHA-256 bindings or required front/side/joint critic evidence did not pass.');
  }
  return registered;
}

function assertCharacterToolDispatchable(tool) {
  if (!tool) throw new Error('CHARACTER_TOOL_MISSING: no character tool was selected.');
  if (tool.dispatchable === false) {
    throw new Error(`CHARACTER_TOOL_NOT_DISPATCHABLE: ${tool.id} is read-only or approval-gated and cannot be queued.`);
  }
  const approvalProfile = approvalProfileForTool(tool);
  if ((approvalProfile || tool.policy === STAGE3_APPROVAL_POLICY) && !stage3ApprovalComplete(tool)) {
    throw new Error('CHARACTER_STAGE3_APPROVAL_INCOMPLETE: the declared approval profile, asset hashes and critic reports must all pass before integration.');
  }
  if (approvalProfile) {
    throw new Error('CHARACTER_STAGE3_READ_ONLY: approved character assets may be read by the character Agent but must never be queued as a generation workflow.');
  }
  return tool;
}

function selectCharacterTool({ caller, inventory, requestedToolId, referenceImage }) {
  assertCharacterToolAccess(caller);
  const tools = characterToolManifest(inventory);
  if (requestedToolId) {
    const requested = tools.find((tool) => tool.id === requestedToolId);
    if (requested) assertCharacterToolDispatchable(requested);
    if (!requested) throw new Error(`未知人物专属工具：${requestedToolId}`);
    if (!requested.available) throw new Error(`人物工具 ${requested.name} 当前不可用：${requested.unavailableReason}`);
    return requested;
  }
  const hasExactReference = Boolean(referenceImage && faceReferenceCandidates(inventory).includes(referenceImage));
  const preferredIds = hasExactReference
    ? [CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW, CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW, CHARACTER_TOOL_IDS.OPENPOSE_FACE_FOUR_VIEW, CHARACTER_TOOL_IDS.FACE_REFERENCE_FOUR_VIEW]
    : [CHARACTER_TOOL_IDS.INTERNAL_IDENTITY_FOUR_VIEW];
  const selected = preferredIds
    .map((id) => tools.find((tool) => tool.id === id && tool.available && tool.dispatchable !== false))
    .find(Boolean);
  if (!selected) throw new Error('没有可用的人物专属 ComfyUI 工具。');
  return assertCharacterToolDispatchable(selected);
}

module.exports = {
  APPROVED_FRONT_FULL_BODY_IMAGE,
  APPROVED_IDENTITY_IMAGE,
  CHARACTER_AGENT_KEY,
  CHARACTER_TOOL_IDS,
  STAGE3_APPROVAL_POLICY,
  STAGE3_APPROVAL_PROFILES,
  STAGE3_REQUIRED_METRICS,
  assertCharacterToolAccess,
  assertCharacterToolDispatchable,
  characterToolManifest,
  buildCharacterOpenPoseWorkflow,
  buildCharacterFaceStageWorkflow,
  buildCharacterIdentityBaselineWorkflow,
  buildCharacterIdentityRefinementWorkflow,
  buildCharacterFrontFullBodyWorkflow,
  buildCharacterFaceFusionWorkflow,
  buildCharacterFaceCompositeWorkflow,
  buildCharacterHeadUpscaleReinsertWorkflow,
  buildCharacterSideStageWorkflow,
  buildCharacterSideGenerationWorkflow,
  buildCharacterSideHairRepairWorkflow,
  buildCharacterBackStageWorkflow,
  buildCharacterBackRepairWorkflow,
  buildCharacterBackBootRepairWorkflow,
  buildCharacterBackFabricPatchWorkflow,
  buildCharacterPoseStageWorkflow,
  faceReferenceCandidates,
  frontSideApprovalComplete,
  inspectApprovedStage3Asset: hashApprovedPng,
  registerApprovedFrontSideBundle,
  registerApprovedStage3Bundle,
  readApprovedFrontSideAssets,
  readApprovedStage3Assets,
  stage3ApprovalComplete,
  selectCharacterTool
};

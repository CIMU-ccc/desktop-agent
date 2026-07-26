const { z } = require('zod');
const { invokeStructuredAgent } = require('./structured');
const { logEvent } = require('../system-log');

const CHARACTER_STAGE_THRESHOLD = 85;

const STAGE_METRICS = Object.freeze({
  face: ['script_fidelity', 'identity_clarity', 'technical_quality', 'style_readiness'],
  face_reproduction: ['reference_identity_similarity', 'facial_structure_fidelity', 'technical_quality', 'style_fidelity'],
  front_full_body: ['identity_preservation', 'full_body_framing', 'anatomy_quality', 'transparent_background_quality'],
  side_full_body: ['identity_preservation', 'side_view_accuracy', 'anatomy_quality', 'wardrobe_continuity', 'transparent_background_quality'],
  side_hair_geometry: ['hair_direction_match', 'crown_occipital_volume_match', 'hair_texture_style_match', 'head_identity_preservation'],
  back_full_body: ['back_view_accuracy', 'body_proportion_continuity', 'wardrobe_back_consistency', 'anatomy_quality', 'transparent_background_quality'],
  back_boot_repair: ['boot_style_consistency', 'boot_sole_thickness', 'footwear_anatomy', 'repair_seam_quality'],
  back_preflight: ['back_view_accuracy', 'body_proportion_continuity', 'wardrobe_back_consistency', 'anatomy_quality'],
  front_side_joint: ['front_side_style', 'identity_consistency', 'body_proportion_consistency', 'wardrobe_consistency', 'hair_silhouette_consistency'],
  turnaround_joint: ['front_side_back_style', 'body_proportion_consistency', 'wardrobe_consistency', 'hair_silhouette_consistency'],
  pose: ['identity_preservation', 'view_accuracy', 'pose_accuracy', 'anatomy_quality'],
  wardrobe: ['garment_spec_fidelity', 'cross_view_consistency', 'identity_preservation', 'pose_preservation'],
  final: ['identity_consistency', 'pose_consistency', 'wardrobe_consistency', 'background_style', 'technical_quality']
});

const metricSchema = z.object({
  key: z.string().min(1),
  score: z.number().int().min(0).max(100),
  evidence: z.array(z.string().min(1)).min(1).max(5)
});

const hardFailureSchema = z.object({
  code: z.string().min(1),
  views: z.array(z.string()).default([]),
  expected: z.string().min(1),
  observed: z.string().min(1),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']),
  repairInstruction: z.string().min(1)
});

const characterStageCriticSchema = z.object({
  metrics: z.array(metricSchema).min(1),
  hardFailures: z.array(hardFailureSchema).max(5).default([]),
  strengths: z.array(z.string()).max(3).default([]),
  repairInstructions: z.array(z.string()).max(3).default([]),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']),
  confidence: z.number().int().min(0).max(100)
});

const STAGE_GUIDANCE = Object.freeze({
  front_full_body: 'The first image is the approved frontal identity master. The second image is the deliverable frontal full-body transparent PNG. Optional later images labeled identity_detail or alpha_mask/checkerboard are evidence crops of that same deliverable, not separate candidates: use identity_detail only for identity inspection and alpha evidence only for transparency inspection. Strictly check same-person identity, complete head-to-toe framing, frontal anatomy, intact hands and feet, and real alpha transparency without halos or missing body pixels.',
  side_full_body: 'Evidence can be separate images or labeled comparison composites. In identity_comparison, the order is immutable approved frontal identity, mutable side-profile crop, then—when explicitly labeled—approved character-bible side geometry. In body_wardrobe_comparison, LEFT is the immutable approved frontal full-body reference and RIGHT is the strict side-view RGBA candidate over checkerboard. The approved front and character-bible geometry are authorities, never repair targets. Every hard failure must use views=["side"]. Determine 90-degree head yaw from facial landmarks: only one eye/one ear and a clean nose-lips-chin silhouette. When an approved side geometry reference is present, use it as the authority for side hair, ear/headset visibility and profile geometry rather than inferring those details from the front. An open-front coat may expose its near-side front edge at true profile. Perspective naturally changes the hair outline. Check complete anatomy and unchanged black wardrobe/body proportions. The local alphaVerification pixel scan is authoritative for transparency.',
  side_hair_geometry: 'This is an incremental hair-only quality gate. The evidence order is immutable approved front head, mutable side candidate head, immutable approved character-bible side geometry. The character-bible side geometry is authoritative for side fringe direction, crown height, occipital volume, ear/headset visibility and side-profile hair silhouette; the front head is authoritative for identity, black color and texture family. Judge only hair and preservation of the visible head identity. Do not rescore body, wardrobe, pose or shoes because they are outside the locked repair ROI. Every hard failure must use views=["side"].',
  back_full_body: 'The first image is the approved frontal full-body asset and the second is one strict 180-degree back-view RGBA candidate. No face is expected or allowed. Compare body-relative garment length after normalizing by head height. Check exact rear direction, slim body continuity, absence of a coat belt, tailcoat or cape, black coat/trousers/boots continuity, anatomy, and clean alpha transparency.',
  back_boot_repair: 'This is an incremental boot-only repair gate. The evidence strip is LEFT approved-front boots, CENTER previous rejected rear boots, RIGHT repaired rear boots. Judge only whether RIGHT matches the boot category, ankle-height shaft, rugged thick outsole, plausible anatomy and seamless blending. Do not rescore protected pixels above the repair boundary.',
  back_preflight: 'LEFT is the approved frontal full-body asset and RIGHT is one raw strict back-view candidate before background removal. Ignore transparency. Check 180-degree rear direction, compatible proportions, unchanged unbelted black coat/trousers/boots and intact anatomy. Do not demand front-only details from a rear view.',
  front_side_joint: 'Images contain the immutable approved front identity/wardrobe authority, the strict side candidate, and—when explicitly labeled—the approved side-profile geometry reference from the character bible. The back view is paused and must not be inferred, requested, scored or treated as missing. Judge only front-to-side continuity: photorealistic production style, same-person identity, stable height/shoulder/body proportions, identical wardrobe construction and color, and compatible black-hair length, texture and silhouette. Perspective changes visible contours, so require physically compatible continuity rather than pixel-identical outlines. When an approved side-profile geometry reference is present, it is authoritative for side hair direction, crown/back volume and profile visibility; do not override it by guessing side geometry from the front image. Inspect hair from the dedicated head-detail row, where the order is approved front head, mutable side candidate head, approved character-bible side geometry. A single projecting black near-side outer-coat collar/lapel is normal in strict profile and must not be mislabeled as a new shirt collar when its color and material connect to the approved black outer coat; the black high-neck inner layer remains underneath. The approved front and character-bible geometry reference cannot be modified and must never appear as repair targets. Attribute every joint mismatch to the mutable side candidate with hardFailure.views=["side"].',
  turnaround_joint: 'Images are the approved front, approved side and approved back deliverables in that order. Judge cross-view style, body proportions, wardrobe and compatible hair continuity. Apply physically correct view-dependent visibility and do not demand pixel-identical contours.',
  face: '只评角色脸部候选是否符合剧本、清晰完整、具有稳定可辨识特征，并适合作为后续唯一身份锚点。背景和服装不是本阶段目标；没有原始真人参考时不得声称还原真人。',
  face_reproduction: '第一张图是原始人脸参考，第二张图是生成结果的人脸裁剪。只比较眼睛、鼻子、嘴唇、脸型、眉形、年龄感和可辨识度，并检查融合与皮肤技术质量；不得评价服装、身体、姿态或背景。',
  pose: '第一张图是已批准身份锚点，后续依次是各视角。只评身份保持、视角方向、标准中性站姿和人体结构；不按最终服装规格扣分。',
  wardrobe: '第一张图是已批准服装锚点，其余是各视角换装结果。严格评服装结构、颜色材质、跨视图一致性，并确认脸和姿势未被破坏。',
  final: '对最终商业交付重新检查身份、姿态、服装、背景风格和技术质量；任何短板都不得用平均分掩盖。'
});

function normalizeStageHardFailures(stage, failures) {
  return failures.map((failure) => {
    if (stage === 'side_full_body' || stage === 'side_hair_geometry' || stage === 'front_side_joint') {
      return { ...failure, views: ['side'] };
    }
    return failure;
  });
}

async function reviewCharacterStage({
  criticSettings,
  stage,
  characterSpec,
  images,
  localMetricOverrides = [],
  threshold = CHARACTER_STAGE_THRESHOLD,
  signal
}) {
  const required = STAGE_METRICS[stage];
  if (!required) throw new Error(`未知人物质量阶段：${stage}`);
  if (!images?.length) throw new Error(`${stage} 阶段没有可供审核的图片。`);
  const effectiveThreshold = Math.max(1, Math.min(100, Math.round(Number(threshold) || CHARACTER_STAGE_THRESHOLD)));
  const scopedSpec = stage === 'face' || stage === 'face_reproduction'
    ? { name: characterSpec.name, appearance: characterSpec.appearance, identityRules: characterSpec.identityRules, purpose: 'canonical face identity anchor' }
    : stage === 'pose'
      ? { name: characterSpec.name, appearance: characterSpec.appearance, identityRules: characterSpec.identityRules, poseStageWardrobe: characterSpec.poseStageWardrobe, poseRequirement: characterSpec.poseRequirement }
      : characterSpec;
  const content = [{
    type: 'text',
    text: [
      `人物阶段：${stage}`,
      `人工设置的商业通过阈值：每个必需子指标均不得低于 ${effectiveThreshold}。`,
      `必需指标键：${required.join(', ')}`,
      `本阶段角色规格：${JSON.stringify(scopedSpec)}`,
      `图片顺序：${images.map((item) => item.label).join(' -> ')}`,
      STAGE_GUIDANCE[stage],
      '必须给出可从图片复核的证据。不合格时明确问题视角、预期、实际、根因和可执行修复动作。每个指标最多三条简短证据。不要自行给出 passed；程序将取必需指标最低分并检查硬失败。'
    ].join('\n')
  }];
  for (const item of images) {
    content.push({ type: 'text', text: `图片标签：${item.label}` });
    content.push({ type: 'image_url', image_url: { url: item.dataUrl, detail: item.detail || 'high' } });
  }
  const raw = await invokeStructuredAgent({
    settings: criticSettings,
    name: `character_${stage}_gate_critic`,
    systemPrompt: '你是商业漫剧人物资产的独立视觉批判模型。评分必须严格且可复核，输出必须满足结构化 Schema。你不参与创作，也不能用优点抵消任何关键短板。',
    schema: characterStageCriticSchema,
    input: content,
    signal,
    maxTokens: stage === 'side_hair_geometry' ? 700 : stage === 'front_side_joint' ? 1_000 : stage === 'side_full_body' ? 1_000 : 1_600
  });
  const validatedOverrides = localMetricOverrides.map((metric) => metricSchema.parse(metric));
  if (validatedOverrides.some((metric) => metric.key !== 'transparent_background_quality')) {
    throw new Error('本地人物质量覆盖只允许用于可像素验证的透明背景指标。');
  }
  const overrideKeys = new Set(validatedOverrides.map((metric) => metric.key));
  const metrics = [
    ...raw.metrics.filter((metric) => !overrideKeys.has(metric.key)),
    ...validatedOverrides
  ];
  const filteredFailures = raw.hardFailures.filter((failure) =>
    !(overrideKeys.has('transparent_background_quality') && /TRANSPARENCY|ALPHA/i.test(failure.code))
  );
  const hardFailures = normalizeStageHardFailures(stage, filteredFailures);
  const byKey = new Map(metrics.map((metric) => [metric.key, metric]));
  const missing = required.filter((key) => !byKey.has(key));
  const stageScore = missing.length ? 0 : Math.min(...required.map((key) => byKey.get(key).score));
  const passed = stageScore >= effectiveThreshold && hardFailures.length === 0;
  const result = {
    stage,
    threshold: effectiveThreshold,
    requiredMetrics: required,
    stageScore,
    passed,
    missingMetrics: missing,
    ...raw,
    metrics,
    hardFailures,
    localMetricOverrides: validatedOverrides.map((metric) => metric.key)
  };
  logEvent('critic.character_stage.reviewed', result);
  return result;
}

module.exports = {
  CHARACTER_STAGE_THRESHOLD,
  STAGE_METRICS,
  characterStageCriticSchema,
  normalizeStageHardFailures,
  reviewCharacterStage
};

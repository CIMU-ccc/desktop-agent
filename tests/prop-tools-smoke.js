const assert = require('node:assert/strict');
const {
  PROP_TOOL_IDS,
  assertPropToolAccess,
  boardNegativePrompt,
  buildPropAnchorCandidatesWorkflow,
  buildPropGuidedIndependentViewsWorkflow,
  buildPropGuidedImg2ImgViewsWorkflow,
  buildPropIndependentViewsWorkflow,
  buildPropPhotorealPlanarRoundWorkflow,
  buildPropTemplateDrivenViewsWorkflow,
  buildPropTurnaroundWorkflow,
  propToolManifest,
  selectPropTool
} = require('../src/comfy/prop-tools');

const inventory = {
  nodeNames: [
    'CheckpointLoaderSimple', 'EmptyLatentImage', 'CLIPTextEncode', 'KSampler',
    'VAEDecodeTiled', 'VAEEncodeTiled', 'ImageCrop', 'ImageScale', 'SaveImage',
    'IPAdapterAdvanced', 'IPAdapterModelLoader', 'CLIPVisionLoader',
    'LoraLoader', 'ControlNetLoader', 'ControlNetApplyAdvanced', 'LoadImage',
    'ImageSharpen', 'AdjustContrast', 'LoadImageMask', 'ColorTransfer',
    'ImageBlend', 'FeatherMask', 'ImageCompositeMasked'
  ],
  checkpoints: ['Deliberate_v2.safetensors', 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors'],
  capabilities: {
    ipAdapter: {
      models: ['ip-adapter-plus_sd15.safetensors', 'ip-adapter_sd15.safetensors'],
      clipVisionModels: ['CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors'],
      inputImages: [
        'prop_planar_round_front_base_v5.png',
        'prop_planar_round_side_base_v5.png',
        'prop_planar_round_back_base_v5.png',
        'prop_planar_round_front_material_v1.png',
        'prop_planar_round_side_material_v1.png',
        'prop_planar_round_back_material_v1.png',
        'prop_planar_round_front_material_mask_v1.png',
        'prop_planar_round_side_material_mask_v1.png',
        'prop_planar_round_back_material_mask_v1.png'
      ]
    },
    lora: {
      models: ['more_details.safetensors']
    },
    controlNet: {
      models: ['control_v11p_sd15_canny_fp16.safetensors']
    }
  }
};

const manifest = propToolManifest(inventory);
assert.equal(manifest[0].id, PROP_TOOL_IDS.TURNAROUND_HYBRID);
assert.equal(manifest[0].owner, 'prop');
assert.equal(manifest[0].available, true);
assert.equal(manifest[0].dispatchable, false);
assert.equal(manifest[0].status, 'calibrating');
assert.equal(manifest[0].approval.finalThreshold, 85);
assert.equal(manifest[0].approval.promptSimilarityScore, null);
assert.equal(manifest[0].approval.styleConsistencyScore, null);
assert.equal(manifest[0].resources.checkpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
assert.equal(manifest[0].resources.refineCheckpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
assert.deepEqual(manifest[0].resources.geometryClasses, ['planar_round']);
assert.equal(manifest[1].id, PROP_TOOL_IDS.PARAMETERIZED_PLANAR_ROUND);
assert.equal(manifest[1].owner, 'prop');
assert.equal(manifest[1].available, true);
assert.equal(manifest[1].dispatchable, false);
assert.equal(manifest[1].status, 'manual_takeover');
assert.equal(manifest[1].approval.failureCount, 3);
assert.equal(manifest[1].approval.manualTakeoverRequired, true);
assert.equal(manifest[1].approval.promptSimilarityScore, 45);
assert.equal(manifest[1].approval.styleConsistencyScore, 38);
assert.deepEqual(manifest[1].isolation.sharedInputs, ['frozen_style_bible']);
assert.throws(() => assertPropToolAccess('character'), /拒绝 character Agent/);
assert.throws(() => assertPropToolAccess('scene'), /拒绝 scene Agent/);
assert.throws(() => selectPropTool({ caller: 'prop', inventory }), /geometryClass/);
assert.throws(() => selectPropTool({ caller: 'prop', inventory, geometryClass: 'box' }), /geometryClass=box/);
assert.equal(selectPropTool({
  caller: 'prop',
  inventory,
  geometryClass: 'planar_round',
  allowCalibration: true
}).id, PROP_TOOL_IDS.TURNAROUND_HYBRID);
assert.throws(() => selectPropTool({
  caller: 'prop',
  inventory,
  requestedToolId: PROP_TOOL_IDS.PARAMETERIZED_PLANAR_ROUND,
  geometryClass: 'planar_round'
}), /manual takeover/);
assert.equal(selectPropTool({
  caller: 'prop',
  inventory,
  requestedToolId: PROP_TOOL_IDS.PARAMETERIZED_PLANAR_ROUND,
  geometryClass: 'planar_round',
  allowCalibration: true
}).id, PROP_TOOL_IDS.PARAMETERIZED_PLANAR_ROUND);

const approvedWorkflow = buildPropPhotorealPlanarRoundWorkflow({
  caller: 'prop',
  geometryClass: 'planar_round',
  checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  positivePrompt: 'one closed antique brass pocket watch with a short off-center diagonal wear mark',
  negativePrompt: 'people, hands, text, logo, low quality',
  consistencyPrompt: 'same round case ribbed crown connector hanging bow brass material and wear in all views',
  filenamePrefix: 'DesktopAgent/PropTest/approved'
});
assert.equal(approvedWorkflow['10'].inputs.image, 'prop_planar_round_front_base_v5.png');
assert.equal(approvedWorkflow['13'].inputs.denoise, 0.28);
assert.equal(approvedWorkflow['15'].class_type, 'ColorTransfer');
assert.equal(approvedWorkflow['17'].class_type, 'ImageBlend');
assert.equal(approvedWorkflow['20'].class_type, 'ImageCompositeMasked');
assert.equal(approvedWorkflow['22'].inputs.filename_prefix, 'DesktopAgent/PropTest/approved_front');
assert.equal(approvedWorkflow['42'].inputs.filename_prefix, 'DesktopAgent/PropTest/approved_side');
assert.equal(approvedWorkflow['62'].inputs.filename_prefix, 'DesktopAgent/PropTest/approved_back');
assert.throws(() => buildPropPhotorealPlanarRoundWorkflow({
  caller: 'prop',
  geometryClass: 'box',
  checkpoint: 'x',
  positivePrompt: 'x',
  negativePrompt: 'x',
  consistencyPrompt: 'x',
  filenamePrefix: 'x'
}), /planar_round/);

const negative = boardNegativePrompt('person, duplicate subject, collage, multiple panels, low quality');
assert.doesNotMatch(negative, /duplicate subject|collage|multiple panels/i);
assert.match(negative, /repeated front view/i);

const workflow = buildPropTurnaroundWorkflow({
  caller: 'prop',
  checkpoint: 'Deliberate_v2.safetensors',
  refineCheckpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  ipAdapterModel: 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors',
  positivePrompt: 'single antique brass pocket watch with a fixed crown short chain and diagonal lid scratch',
  negativePrompt: 'person, hands, text, logo, duplicate subject, collage, multiple panels, low quality',
  layoutPrompt: 'deliver separate front side and back orthographic product files at identical scale',
  consistencyPrompt: 'preserve the exact round silhouette crown chain length scratch oxidation and muted brass color',
  filenamePrefix: 'DesktopAgent/PropTest/turnaround'
});

assert.equal(workflow['4'].inputs.width, 640);
assert.equal(workflow['4'].inputs.height, 640);
assert.equal(workflow['10'].class_type, 'IPAdapterAdvanced');
assert.equal(workflow['10'].inputs.weight_type, 'style transfer precise');
assert.equal(workflow['13'].inputs.width, 960);
assert.equal(workflow['13'].inputs.height, 512);
assert.equal(workflow['100'].inputs.x, 0);
assert.equal(workflow['110'].inputs.x, 320);
assert.equal(workflow['120'].inputs.x, 640);
assert.equal(workflow['101'].inputs.width, 512);
assert.equal(workflow['101'].inputs.height, 768);
assert.equal(workflow['106'].inputs.filename_prefix, 'DesktopAgent/PropTest/turnaround_front');
assert.equal(workflow['116'].inputs.filename_prefix, 'DesktopAgent/PropTest/turnaround_side');
assert.equal(workflow['126'].inputs.filename_prefix, 'DesktopAgent/PropTest/turnaround_back');
assert.throws(() => buildPropTurnaroundWorkflow({
  caller: 'scene',
  checkpoint: 'x',
  refineCheckpoint: 'x',
  ipAdapterModel: 'x',
  clipVisionModel: 'x',
  positivePrompt: 'x',
  negativePrompt: 'x',
  layoutPrompt: 'x',
  consistencyPrompt: 'x',
  filenamePrefix: 'x'
}), /拒绝 scene Agent/);

const anchors = buildPropAnchorCandidatesWorkflow({
  caller: 'prop',
  checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  positivePrompt: 'closed antique brass pocket watch with a short chain',
  negativePrompt: 'people, hands, low quality',
  filenamePrefix: 'DesktopAgent/PropTest/anchors',
  candidateCount: 4
});
assert.equal(anchors['10'].inputs.width, 640);
assert.equal(anchors['10'].inputs.height, 640);
assert.equal(anchors['13'].inputs.filename_prefix, 'DesktopAgent/PropTest/anchors_anchor_candidate_1');
assert.equal(anchors['43'].inputs.filename_prefix, 'DesktopAgent/PropTest/anchors_anchor_candidate_4');

const independent = buildPropIndependentViewsWorkflow({
  caller: 'prop',
  checkpoint: 'Deliberate_v2.safetensors',
  anchorImage: 'prop_anchor.png',
  ipAdapterModel: 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors',
  positivePrompt: 'antique brass pocket watch',
  negativePrompt: 'people, low quality',
  consistencyPrompt: 'same round case crown loop ornate brass construction',
  filenamePrefix: 'DesktopAgent/PropTest/independent'
});
assert.equal(independent['2'].inputs.image, 'prop_anchor.png');
assert.equal(independent['3'].inputs.filename_prefix, 'DesktopAgent/PropTest/independent_front');
assert.equal(independent['6'].inputs.weight_type, 'style transfer precise');
assert.equal(independent['6'].inputs.weight, 0.38);
assert.equal(independent['24'].inputs.filename_prefix, 'DesktopAgent/PropTest/independent_side');
assert.equal(independent['34'].inputs.filename_prefix, 'DesktopAgent/PropTest/independent_back');
assert.throws(() => buildPropIndependentViewsWorkflow({
  caller: 'character',
  checkpoint: 'x',
  anchorImage: 'x.png',
  ipAdapterModel: 'x',
  clipVisionModel: 'x',
  positivePrompt: 'x',
  negativePrompt: 'x',
  consistencyPrompt: 'x',
  filenamePrefix: 'x'
}), /拒绝 character Agent/);

const guided = buildPropGuidedIndependentViewsWorkflow({
  caller: 'prop',
  checkpoint: 'Deliberate_v2.safetensors',
  anchorImage: 'prop_anchor.png',
  sideGuideImage: 'prop_side_guide.png',
  backGuideImage: 'prop_back_guide.png',
  ipAdapterModel: 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors',
  cannyControlNet: 'control_v11p_sd15_canny_fp16.safetensors',
  positivePrompt: 'small antique brass pocket watch',
  negativePrompt: 'people, low quality',
  consistencyPrompt: 'same round case crown loop and brass material',
  filenamePrefix: 'DesktopAgent/PropTest/guided'
});
assert.equal(guided['8'].inputs.control_net_name, 'control_v11p_sd15_canny_fp16.safetensors');
assert.equal(guided['20'].inputs.image, 'prop_side_guide.png');
assert.equal(guided['22'].class_type, 'ControlNetApplyAdvanced');
assert.equal(guided['26'].inputs.filename_prefix, 'DesktopAgent/PropTest/guided_side');
assert.equal(guided['40'].inputs.image, 'prop_back_guide.png');
assert.equal(guided['46'].inputs.filename_prefix, 'DesktopAgent/PropTest/guided_back');

const guidedImg2Img = buildPropGuidedImg2ImgViewsWorkflow({
  caller: 'prop',
  checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  anchorImage: 'prop_anchor.png',
  sideBaseImage: 'prop_side_base.png',
  backBaseImage: 'prop_back_base.png',
  sideGuideImage: 'prop_side_guide.png',
  backGuideImage: 'prop_back_guide.png',
  ipAdapterModel: 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors',
  cannyControlNet: 'control_v11p_sd15_canny_fp16.safetensors',
  detailLora: 'more_details.safetensors',
  positivePrompt: 'small antique brass pocket watch',
  negativePrompt: 'people, low quality',
  consistencyPrompt: 'same round case crown loop and brass material',
  filenamePrefix: 'DesktopAgent/PropTest/guided_img2img'
});
assert.equal(guidedImg2Img['20'].inputs.image, 'prop_side_base.png');
assert.equal(guidedImg2Img['21'].class_type, 'VAEEncodeTiled');
assert.equal(guidedImg2Img['22'].inputs.image, 'prop_side_guide.png');
assert.equal(guidedImg2Img['25'].inputs.denoise, 0.28);
assert.equal(guidedImg2Img['27'].inputs.filename_prefix, 'DesktopAgent/PropTest/guided_img2img_side');
assert.equal(guidedImg2Img['47'].inputs.filename_prefix, 'DesktopAgent/PropTest/guided_img2img_back');

const templateDriven = buildPropTemplateDrivenViewsWorkflow({
  caller: 'prop',
  checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  frontBaseImage: 'prop_front_base.png',
  sideBaseImage: 'prop_side_base.png',
  backBaseImage: 'prop_back_base.png',
  frontGuideImage: 'prop_front_guide.png',
  sideGuideImage: 'prop_side_guide.png',
  backGuideImage: 'prop_back_guide.png',
  ipAdapterModel: 'ip-adapter-plus_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors',
  cannyControlNet: 'control_v11p_sd15_canny_fp16.safetensors',
  detailLora: 'more_details.safetensors',
  positivePrompt: 'small antique brass pocket watch',
  negativePrompt: 'people, low quality',
  consistencyPrompt: 'same round case crown loop and brass material',
  filenamePrefix: 'DesktopAgent/PropTest/template'
});
assert.equal(templateDriven['4'].inputs.image, 'prop_front_base.png');
assert.equal(templateDriven['11'].inputs.filename_prefix, 'DesktopAgent/PropTest/template_front');
assert.equal(templateDriven['90'].class_type, 'LoraLoader');
assert.equal(templateDriven['90'].inputs.lora_name, 'more_details.safetensors');
assert.equal(templateDriven['14'].inputs.image[0], '81');
assert.equal(templateDriven['11'].inputs.images[0], '81');
assert.equal(templateDriven['20'].inputs.image, 'prop_side_base.png');
assert.equal(templateDriven['27'].inputs.images[0], '29');
assert.equal(templateDriven['27'].inputs.filename_prefix, 'DesktopAgent/PropTest/template_side');
assert.equal(templateDriven['47'].inputs.images[0], '49');
assert.equal(templateDriven['47'].inputs.filename_prefix, 'DesktopAgent/PropTest/template_back');

console.log('PROP_TOOLS_SMOKE_OK', {
  toolId: manifest[0].id,
  nodes: Object.keys(workflow).length,
  board: [workflow['13'].inputs.width, workflow['13'].inputs.height],
  output: [workflow['101'].inputs.width, workflow['101'].inputs.height],
  dispatchable: manifest[0].dispatchable
});

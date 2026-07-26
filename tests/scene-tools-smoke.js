const assert = require('node:assert/strict');
const {
  SCENE_TOOL_IDS,
  assertSceneToolAccess,
  buildSceneAnchoredRepairWorkflow,
  buildSceneEnvironmentWorkflow,
  buildSceneRegionalRepairWorkflow,
  sceneToolManifest
} = require('../src/comfy/scene-tools');

const inventory = {
  nodeNames: [
    'CheckpointLoaderSimple', 'EmptyLatentImage', 'CLIPTextEncode', 'KSampler',
    'LatentUpscale', 'VAEDecodeTiled', 'SaveImage'
  ],
  checkpoints: ['Deliberate_v2.safetensors', 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors']
};

const manifest = sceneToolManifest(inventory);
assert.equal(manifest[0].id, SCENE_TOOL_IDS.ENVIRONMENT_PANORAMA);
assert.equal(manifest[0].owner, 'scene');
assert.equal(manifest[0].available, true);
assert.equal(manifest[0].dispatchable, true);
assert.equal(manifest[0].status, 'approved');
assert.equal(manifest[0].approval.complete, true);
assert.equal(manifest[0].approval.finalThreshold, 85);
assert.equal(manifest[0].resources.checkpoint, 'Deliberate_v2.safetensors');
assert.equal(manifest[0].resources.refineCheckpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
assert.throws(() => assertSceneToolAccess('character'), /拒绝 character Agent/);
assert.throws(() => assertSceneToolAccess('prop'), /拒绝 prop Agent/);

const workflow = buildSceneEnvironmentWorkflow({
  caller: 'scene',
  checkpoint: 'Deliberate_v2.safetensors',
  refineCheckpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  positivePrompt: 'wide empty cinematic environment establishing shot with clear spatial layout',
  negativePrompt: 'people, portrait, text, logo, watermark, low quality',
  filenamePrefix: 'DesktopAgent/SceneTest/panorama',
  saveDraft: true
});
assert.equal(workflow['4'].inputs.width, 768);
assert.equal(workflow['4'].inputs.height, 432);
assert.equal(workflow['6'].inputs.width, 1152);
assert.equal(workflow['6'].inputs.height, 648);
assert.equal(workflow['7'].inputs.denoise, 0.4);
assert.deepEqual(workflow['7'].inputs.model, ['12', 0]);
assert.equal(workflow['12'].inputs.ckpt_name, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
assert.equal(workflow['8'].class_type, 'VAEDecodeTiled');
assert.equal(workflow['9'].class_type, 'SaveImage');
assert.equal(workflow['11'].class_type, 'SaveImage');

const anchored = buildSceneAnchoredRepairWorkflow({
  caller: 'scene',
  checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  anchorImage: 'desktop_agent_scene_anchor.png',
  positivePrompt: 'photorealistic wide office interior with subtle abstract data screens and rear server cabinets',
  negativePrompt: 'people, cyberpunk, cgi, text, logo, watermark',
  filenamePrefix: 'DesktopAgent/SceneTest/anchored'
});
assert.equal(anchored['2'].class_type, 'LoadImage');
assert.equal(anchored['5'].class_type, 'VAEEncodeTiled');
assert.equal(anchored['6'].inputs.denoise, 0.32);
assert.throws(() => buildSceneAnchoredRepairWorkflow({
  caller: 'prop', checkpoint: 'x', anchorImage: 'x.png', positivePrompt: 'x', negativePrompt: 'x', filenamePrefix: 'x'
}), /拒绝 prop Agent/);

const regional = buildSceneRegionalRepairWorkflow({
  caller: 'scene', checkpoint: 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
  anchorImage: 'anchor.png', serverMaskImage: 'server-mask.png', screenMaskImage: 'screen-mask.png',
  serverPrompt: 'photorealistic glass server cabinets',
  screenPrompt: 'photorealistic black monitors with subtle blue abstract waveform UI',
  negativePrompt: 'people, text, cyberpunk, cgi, watermark',
  filenamePrefix: 'DesktopAgent/SceneTest/regional'
});
assert.equal(regional['6'].class_type, 'InpaintModelConditioning');
assert.equal(regional['13'].class_type, 'InpaintModelConditioning');
assert.equal(regional['17'].class_type, 'ImageCompositeMasked');
assert.equal(regional['18'].class_type, 'SaveImage');

console.log('SCENE_TOOLS_SMOKE_OK', {
  toolId: manifest[0].id,
  nodes: Object.keys(workflow).length,
  final: [workflow['6'].inputs.width, workflow['6'].inputs.height],
  aspectRatio: workflow['6'].inputs.width / workflow['6'].inputs.height
});

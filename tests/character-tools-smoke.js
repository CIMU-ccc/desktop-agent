const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  CHARACTER_TOOL_IDS,
  STAGE3_APPROVAL_POLICY,
  STAGE3_APPROVAL_PROFILES,
  STAGE3_REQUIRED_METRICS,
  assertCharacterToolAccess,
  assertCharacterToolDispatchable,
  buildCharacterBackBootRepairWorkflow,
  buildCharacterBackRepairWorkflow,
  buildCharacterOpenPoseWorkflow,
  buildCharacterSideHairRepairWorkflow,
  buildCharacterSideStageWorkflow,
  characterToolManifest,
  frontSideApprovalComplete,
  readApprovedFrontSideAssets,
  readApprovedStage3Assets,
  registerApprovedFrontSideBundle,
  registerApprovedStage3Bundle,
  stage3ApprovalComplete,
  selectCharacterTool
} = require('../src/comfy/character-tools');
const { agentToolSchema } = require('../src/script/schemas');

const inventory = {
  capabilities: {
    ipAdapter: {
      available: true,
      models: ['ip-adapter_sd15.safetensors'],
      clipVisionModels: ['CLIP-ViT-H-14.safetensors'],
      inputImages: ['hero_face_crop.png', 'hero_reference.png', 'hero_turnaround.png']
    },
    controlNet: {
      available: true,
      models: ['control_v11p_sd15_openpose_fp16.safetensors'],
      preprocessors: ['OpenposePreprocessor']
    },
    reactor: {
      available: true,
      missingNodes: [],
      swapModels: ['inswapper_128.onnx']
    }
  }
};

const manifest = characterToolManifest(inventory);
const openPose = manifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.OPENPOSE_FACE_FOUR_VIEW);
const dualAnchor = manifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW);
const reactor = manifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW);
const identityStage = manifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.FACE_IDENTITY_BASELINE);
const frontStage = manifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.FRONT_FULL_BODY);
assert.equal(openPose.owner, 'character');
assert.equal(openPose.available, true);
assert.deepEqual(openPose.outputViews, ['hero', 'front', 'side', 'back']);
assert.equal(dualAnchor.owner, 'character');
assert.equal(dualAnchor.available, true);
assert.equal(reactor.owner, 'character');
assert.equal(reactor.available, true);
assert.equal(identityStage.dispatchable, false);
assert.equal(frontStage.dispatchable, false);
assert.equal(frontStage.status, 'blocked');
const approvedInventory = structuredClone(inventory);
approvedInventory.capabilities.ipAdapter.inputImages.push(
  'character_identity_approved_v1.png',
  'character_front_full_body_approved_v1.png'
);
const approvedManifest = characterToolManifest(approvedInventory);
const approvedFront = approvedManifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.FRONT_FULL_BODY);
const approvedTurnaround = approvedManifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW);
const frontSideStage = approvedManifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE);
const nextStage = approvedManifest.find((tool) => tool.id === CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND);
assert.equal(approvedFront.status, 'approved');
assert.equal(approvedFront.approvedAsset, 'character_front_full_body_approved_v1.png');
assert.equal(approvedFront.approval.score, 85);
assert.equal(approvedTurnaround.resources.approvedFrontImage, 'character_front_full_body_approved_v1.png');
assert.equal(frontSideStage.status, 'pending');
assert.equal(frontSideStage.dispatchable, false);
assert.equal(frontSideStage.policy, STAGE3_APPROVAL_POLICY);
assert.equal(frontSideStage.approval.profile, STAGE3_APPROVAL_PROFILES.FRONT_SIDE.id);
assert.deepEqual(frontSideStage.approval.requiredAssetHashes, ['front', 'side']);
assert.deepEqual(frontSideStage.approval.pendingViews, ['back']);
assert.equal(frontSideApprovalComplete(frontSideStage), false);
assert.throws(() => readApprovedFrontSideAssets(frontSideStage), /FRONT_SIDE_APPROVAL_INCOMPLETE/);
assert.equal(nextStage.status, 'pending');
assert.equal(nextStage.dispatchable, false);
assert.equal(nextStage.resources.approvedIdentityImage, 'character_identity_approved_v1.png');
assert.equal(nextStage.resources.approvedFrontImage, 'character_front_full_body_approved_v1.png');
assert.equal(nextStage.policy, 'approval_gated_read_only_asset_bundle');
assert.equal(nextStage.isolation.sideOutputMayFeedBack, false);
assert.equal(nextStage.approval.complete, false);
assert.equal(nextStage.approval.profile, STAGE3_APPROVAL_PROFILES.FRONT_SIDE_BACK.id);
assert.throws(() => assertCharacterToolDispatchable(nextStage), /CHARACTER_TOOL_NOT_DISPATCHABLE/);
assert.throws(() => selectCharacterTool({
  caller: 'character', inventory: approvedInventory, requestedToolId: CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND
}), /CHARACTER_TOOL_NOT_DISPATCHABLE/);
assert.equal(stage3ApprovalComplete({
  id: 'character.future_approval_bundle',
  owner: 'character',
  policy: STAGE3_APPROVAL_POLICY,
  status: 'approved',
  dispatchable: true,
  approval: { complete: true }
}), false, 'unknown approval-gated tools must fail closed');
assert.throws(() => assertCharacterToolAccess('scene'), /拒绝 scene Agent 调用/);
assert.throws(() => selectCharacterTool({ caller: 'prop', inventory }), /拒绝 prop Agent 调用/);
assert.equal(selectCharacterTool({
  caller: 'character', inventory, referenceImage: 'character_face_crop.png'
}).id, CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW);

function passedStageReport(stage, score, hashBinding) {
  const requiredMetrics = STAGE3_REQUIRED_METRICS[stage];
  return {
    stage,
    passed: true,
    stageScore: score,
    requiredMetrics,
    missingMetrics: [],
    hardFailures: [],
    metrics: requiredMetrics.map((key) => ({ key, score })),
    ...hashBinding
  };
}

const approvedHashes = {
  front: 'a'.repeat(64),
  side: 'b'.repeat(64),
  back: 'c'.repeat(64)
};
const fullyApprovedStage3 = {
  ...nextStage,
  available: true,
  status: 'approved',
  dispatchable: false,
  approvedAssets: {
    front: { filename: 'character_front_full_body_approved_v1.png', sha256: approvedHashes.front },
    side: { filename: 'character_side_full_body_approved_v1.png', sha256: approvedHashes.side },
    back: { filename: 'character_back_full_body_approved_v1.png', sha256: approvedHashes.back }
  },
  approval: {
    complete: true,
    threshold: 85,
    assetHashes: approvedHashes,
    reports: {
      front: passedStageReport('front_full_body', 85, { assetSha256: approvedHashes.front }),
      side: passedStageReport('side_full_body', 86, { assetSha256: approvedHashes.side }),
      back: passedStageReport('back_full_body', 87, { assetSha256: approvedHashes.back }),
      joint: passedStageReport('turnaround_joint', 85, { assetHashes: approvedHashes })
    }
  }
};
assert.equal(stage3ApprovalComplete(fullyApprovedStage3), true);
assert.deepEqual(readApprovedStage3Assets(fullyApprovedStage3), fullyApprovedStage3.approvedAssets);
assert.throws(() => assertCharacterToolDispatchable(fullyApprovedStage3), /CHARACTER_TOOL_NOT_DISPATCHABLE/);
const forgedDispatchableStage3 = { ...fullyApprovedStage3, dispatchable: true };
assert.throws(() => assertCharacterToolDispatchable(forgedDispatchableStage3), /CHARACTER_STAGE3_READ_ONLY/);
const incompleteStage3 = structuredClone(fullyApprovedStage3);
incompleteStage3.approval.complete = false;
assert.equal(stage3ApprovalComplete(incompleteStage3), false);
const badStage3 = structuredClone(fullyApprovedStage3);
badStage3.approval.reports.joint.stageScore = 84;
badStage3.dispatchable = true;
assert.equal(stage3ApprovalComplete(badStage3), false);
assert.throws(() => assertCharacterToolDispatchable(badStage3), /CHARACTER_STAGE3_APPROVAL_INCOMPLETE/);
const incompleteMetricsStage3 = structuredClone(fullyApprovedStage3);
incompleteMetricsStage3.approval.reports.side.requiredMetrics.pop();
assert.equal(stage3ApprovalComplete(incompleteMetricsStage3), false);
const hardFailureStage3 = structuredClone(fullyApprovedStage3);
hardFailureStage3.approval.reports.back.hardFailures.push({ code: 'WARDROBE_DRIFT' });
assert.equal(stage3ApprovalComplete(hardFailureStage3), false);
const missingFrontReportStage3 = structuredClone(fullyApprovedStage3);
delete missingFrontReportStage3.approval.reports.front;
assert.equal(stage3ApprovalComplete(missingFrontReportStage3), false);

const frontSideHashes = { front: approvedHashes.front, side: approvedHashes.side };
const fullyApprovedFrontSide = {
  ...frontSideStage,
  available: true,
  status: 'approved',
  dispatchable: false,
  approvedAssets: {
    front: { filename: 'character_front_full_body_approved_v1.png', sha256: frontSideHashes.front },
    side: { filename: 'character_side_full_body_approved_v1.png', sha256: frontSideHashes.side }
  },
  approval: {
    profile: STAGE3_APPROVAL_PROFILES.FRONT_SIDE.id,
    complete: true,
    threshold: 85,
    requiredViews: ['front', 'side'],
    requiredReports: ['front', 'side', 'joint'],
    requiredAssetHashes: ['front', 'side'],
    pendingViews: ['back'],
    upgradeTarget: STAGE3_APPROVAL_PROFILES.FRONT_SIDE.upgradeTarget,
    assetHashes: frontSideHashes,
    reports: {
      front: passedStageReport('front_full_body', 87, { assetSha256: frontSideHashes.front }),
      side: passedStageReport('side_full_body', 88, { assetSha256: frontSideHashes.side }),
      joint: passedStageReport('front_side_joint', 86, { assetHashes: frontSideHashes })
    }
  }
};
assert.equal(frontSideApprovalComplete(fullyApprovedFrontSide), true);
assert.equal(stage3ApprovalComplete(fullyApprovedFrontSide), true);
assert.deepEqual(readApprovedFrontSideAssets(fullyApprovedFrontSide), fullyApprovedFrontSide.approvedAssets);
assert.throws(() => readApprovedStage3Assets(fullyApprovedFrontSide), /CHARACTER_STAGE3_TOOL_REQUIRED/);
const missingFrontSideProfile = structuredClone(fullyApprovedFrontSide);
delete missingFrontSideProfile.approval.profile;
assert.equal(frontSideApprovalComplete(missingFrontSideProfile), false);
assert.equal(stage3ApprovalComplete(missingFrontSideProfile), false);
const replayedThreeViewJoint = structuredClone(fullyApprovedFrontSide);
replayedThreeViewJoint.approval.reports.joint = passedStageReport('turnaround_joint', 90, {
  assetHashes: { ...frontSideHashes, back: approvedHashes.back }
});
assert.equal(frontSideApprovalComplete(replayedThreeViewJoint), false);
const extraBackAsset = structuredClone(fullyApprovedFrontSide);
extraBackAsset.approvedAssets.back = { filename: 'stale-back.png', sha256: approvedHashes.back };
extraBackAsset.approval.assetHashes.back = approvedHashes.back;
assert.equal(frontSideApprovalComplete(extraBackAsset), false);
const extraBackJointBinding = structuredClone(fullyApprovedFrontSide);
extraBackJointBinding.approval.reports.joint.assetHashes.back = approvedHashes.back;
assert.equal(frontSideApprovalComplete(extraBackJointBinding), false);
const stringScoreFrontSide = structuredClone(fullyApprovedFrontSide);
stringScoreFrontSide.approval.reports.joint.metrics[0].score = '90';
assert.equal(frontSideApprovalComplete(stringScoreFrontSide), false);
const duplicateMetricFrontSide = structuredClone(fullyApprovedFrontSide);
duplicateMetricFrontSide.approval.reports.joint.metrics.push(
  structuredClone(duplicateMetricFrontSide.approval.reports.joint.metrics[0])
);
assert.equal(frontSideApprovalComplete(duplicateMetricFrontSide), false);

const roundTrippedStage3 = agentToolSchema.parse(fullyApprovedStage3);
assert.deepEqual(roundTrippedStage3.policy, fullyApprovedStage3.policy);
assert.deepEqual(roundTrippedStage3.isolation, fullyApprovedStage3.isolation);
assert.deepEqual(roundTrippedStage3.approvedAssets, fullyApprovedStage3.approvedAssets);
assert.deepEqual(roundTrippedStage3.approval, fullyApprovedStage3.approval);

const localAssetPaths = {
  front: path.resolve(__dirname, 'agent-control-smoke.png'),
  side: path.resolve(__dirname, 'settings-smoke.png'),
  back: path.resolve(__dirname, 'ui-smoke.png')
};
const localAssetHashes = Object.fromEntries(Object.entries(localAssetPaths).map(([view, filePath]) => [
  view,
  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
]));
const registeredStage3 = registerApprovedStage3Bundle({
  tool: nextStage,
  assetPaths: localAssetPaths,
  allowedRoots: [path.resolve(__dirname)],
  reports: {
    front: passedStageReport('front_full_body', 85, { assetSha256: localAssetHashes.front }),
    side: passedStageReport('side_full_body', 88, { assetSha256: localAssetHashes.side }),
    back: passedStageReport('back_full_body', 87, { assetSha256: localAssetHashes.back }),
    joint: passedStageReport('turnaround_joint', 86, { assetHashes: localAssetHashes })
  }
});
assert.equal(registeredStage3.status, 'approved');
assert.equal(registeredStage3.dispatchable, false);
assert.equal(registeredStage3.approvedAssets.front.sha256, localAssetHashes.front);
assert.deepEqual(readApprovedStage3Assets(registeredStage3), registeredStage3.approvedAssets);
assert.throws(() => registerApprovedStage3Bundle({
  tool: nextStage,
  assetPaths: localAssetPaths,
  reports: registeredStage3.approval.reports
}), /CHARACTER_STAGE3_ASSET_OUTSIDE_ALLOWED_ROOT/);
const wrongHashReports = structuredClone(registeredStage3.approval.reports);
wrongHashReports.side.assetSha256 = '0'.repeat(64);
assert.throws(() => registerApprovedStage3Bundle({
  tool: nextStage,
  assetPaths: localAssetPaths,
  allowedRoots: [path.resolve(__dirname)],
  reports: wrongHashReports
}), /CHARACTER_STAGE3_APPROVAL_INCOMPLETE/);

const localFrontSidePaths = { front: localAssetPaths.front, side: localAssetPaths.side };
const localFrontSideHashes = { front: localAssetHashes.front, side: localAssetHashes.side };
const localFrontSideReports = {
  front: passedStageReport('front_full_body', 87, { assetSha256: localFrontSideHashes.front }),
  side: passedStageReport('side_full_body', 88, { assetSha256: localFrontSideHashes.side }),
  joint: passedStageReport('front_side_joint', 86, { assetHashes: localFrontSideHashes })
};
const registeredFrontSide = registerApprovedFrontSideBundle({
  tool: frontSideStage,
  assetPaths: localFrontSidePaths,
  allowedRoots: [path.resolve(__dirname)],
  reports: localFrontSideReports
});
assert.equal(registeredFrontSide.status, 'approved');
assert.equal(registeredFrontSide.dispatchable, false);
assert.deepEqual(Object.keys(registeredFrontSide.approvedAssets).sort(), ['front', 'side']);
assert.deepEqual(readApprovedFrontSideAssets(registeredFrontSide), registeredFrontSide.approvedAssets);
assert.throws(() => registerApprovedFrontSideBundle({
  tool: frontSideStage,
  assetPaths: localAssetPaths,
  allowedRoots: [path.resolve(__dirname)],
  reports: localFrontSideReports
}), /FRONT_SIDE_VIEW_SET_MISMATCH/);
assert.throws(() => registerApprovedFrontSideBundle({
  tool: frontSideStage,
  assetPaths: localFrontSidePaths,
  allowedRoots: [path.resolve(__dirname)],
  reports: { ...localFrontSideReports, joint: passedStageReport('turnaround_joint', 90, { assetHashes: localFrontSideHashes }) }
}), /FRONT_SIDE_APPROVAL_INCOMPLETE/);

const plan = {
  checkpoint: 'Realistic_Vision.safetensors', width: 512, height: 768,
  steps: 28, cfg: 6.5, samplerName: 'dpmpp_2m_sde', scheduler: 'karras', seed: 42
};
const workflow = buildCharacterOpenPoseWorkflow({
  plan,
  positivePrompt: 'one fully clothed adult man on a neutral background',
  negativePrompt: 'nsfw, nude, cropped feet',
  filenamePrefix: 'DesktopAgent/character_test',
  faceReferenceImage: 'hero_face_crop.png',
  poseSheetImage: 'hero_turnaround.png',
  heroPoseImage: 'hero_reference.png',
  ipAdapterModel: 'ip-adapter_sd15.safetensors',
  clipVisionModel: 'CLIP-ViT-H-14.safetensors',
  openPoseModel: 'control_v11p_sd15_openpose_fp16.safetensors',
  useOutfitReference: true,
  useFaceSwap: true,
  reactorSwapModel: 'inswapper_128.onnx'
});
const nodes = Object.values(workflow);
assert.equal(nodes.filter((node) => node.class_type === 'SaveImage').length, 4);
assert.equal(nodes.filter((node) => node.class_type === 'ControlNetApplyAdvanced').length, 4);
assert.equal(nodes.filter((node) => node.class_type === 'OpenposePreprocessor').length, 4);
assert.equal(nodes.filter((node) => node.class_type === 'IPAdapterAdvanced').length, 2);
assert.equal(nodes.filter((node) => node.class_type === 'ReActorFaceSwap').length, 3);
assert.ok(nodes.every((node) => !/scene|prop/i.test(JSON.stringify(node))));

const sideWorkflow = buildCharacterSideStageWorkflow({
  caller: 'character',
  sourceImage: 'character_turnaround_source.png',
  sourceCrop: { x: 1008, y: 0, width: 565, height: 941 }
});
assert.equal(Object.values(sideWorkflow).filter((node) => node.class_type === 'SaveImage').length, 1);
assert.equal(JSON.stringify(sideWorkflow).includes('stage3_back'), false);

const sideHairRepairWorkflow = buildCharacterSideHairRepairWorkflow({
  caller: 'character',
  plan,
  positivePrompt: 'same approved messy layered black hair, fuller crown and matching fringe direction',
  negativePrompt: 'flat crown, bowl cut, changed face, changed clothes',
  filenamePrefix: 'DesktopAgent/side_hair_repair_test',
  baseSideImage: 'character_side_stage3_final.png',
  approvedFrontImage: 'character_front_full_body_approved_v1.png',
  hairMaskImage: 'character_side_hair_exact_mask.png'
});
const sideHairNodes = Object.values(sideHairRepairWorkflow);
assert.deepEqual(
  sideHairNodes.filter((node) => node.class_type === 'LoadImage').map((node) => node.inputs.image).sort(),
  ['character_front_full_body_approved_v1.png', 'character_side_stage3_final.png']
);
assert.deepEqual(sideHairRepairWorkflow['12'].inputs, {
  image: 'character_side_hair_exact_mask.png', channel: 'red'
});
assert.deepEqual(sideHairRepairWorkflow['13'].inputs, {
  mask: ['12', 0], x: 224, y: 48, width: 256, height: 256
});
assert.deepEqual(sideHairRepairWorkflow['7'].inputs, {
  image: ['6', 0], width: 256, height: 256, x: 258, y: 70
});
assert.deepEqual(sideHairRepairWorkflow['8'].inputs, {
  image: ['7', 0], upscale_method: 'lanczos', width: 512, height: 512, crop: 'disabled'
});
assert.deepEqual(sideHairRepairWorkflow['17'].inputs, {
  image: ['5', 0], width: 256, height: 256, x: 224, y: 48
});
assert.deepEqual(sideHairRepairWorkflow['18'].inputs, {
  image: ['17', 0], upscale_method: 'lanczos', width: 512, height: 512, crop: 'disabled'
});
assert.deepEqual(sideHairRepairWorkflow['14'].inputs, { mask: ['13', 0] });
assert.deepEqual(sideHairRepairWorkflow['15'].inputs, {
  image: ['14', 0], upscale_method: 'nearest-exact', width: 512, height: 512, crop: 'disabled'
});
assert.deepEqual(sideHairRepairWorkflow['16'].inputs, { image: ['15', 0], channel: 'red' });
assert.equal(sideHairRepairWorkflow['19'].inputs.weight, 0.32);
assert.equal(sideHairRepairWorkflow['19'].inputs.end_at, 0.55);
assert.deepEqual(sideHairRepairWorkflow['19'].inputs.attn_mask, ['16', 0]);
assert.deepEqual(sideHairRepairWorkflow['22'].inputs, { pixels: ['18', 0], vae: ['4', 2] });
assert.deepEqual(sideHairRepairWorkflow['23'].inputs, { mask: ['16', 0] });
assert.deepEqual(sideHairRepairWorkflow['24'].inputs, {
  image: ['23', 0], upscale_method: 'nearest-exact', width: 256, height: 256, crop: 'disabled'
});
assert.deepEqual(sideHairRepairWorkflow['25'].inputs, { image: ['24', 0], channel: 'red' });
assert.deepEqual(sideHairRepairWorkflow['26'].inputs, {
  mask: ['16', 0], expand: 6, tapered_corners: true
});
assert.deepEqual(sideHairRepairWorkflow['27'].inputs, { samples: ['22', 0], mask: ['26', 0] });
assert.equal(sideHairNodes.filter((node) => node.class_type === 'VAEEncodeForInpaint').length, 0);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'VAEEncode').length, 1);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'SetLatentNoiseMask').length, 1);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'IPAdapterAdvanced').length, 1);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'KSampler').length, 3);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'ImageCompositeMasked').length, 3);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'JoinImageWithAlpha').length, 3);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'SaveImage').length, 3);
assert.equal(sideHairNodes.some((node) => /Openpose|ControlNet|Canny/.test(node.class_type)), false);
assert.equal(sideHairNodes.some((node) => node.class_type === 'EmptyLatentImage'), false);
assert.equal(sideHairNodes.filter((node) => node.class_type === 'ImageScale').length, 7);
for (const base of [100, 110, 120]) {
  assert.deepEqual(sideHairRepairWorkflow[String(base)].inputs.latent_image, ['27', 0]);
  assert.deepEqual(sideHairRepairWorkflow[String(base + 2)].inputs, {
    image: [String(base + 1), 0], upscale_method: 'lanczos', width: 256, height: 256, crop: 'disabled'
  });
  assert.deepEqual(sideHairRepairWorkflow[String(base + 3)].inputs.destination, ['5', 0]);
  assert.deepEqual(sideHairRepairWorkflow[String(base + 3)].inputs.source, [String(base + 2), 0]);
  assert.deepEqual(sideHairRepairWorkflow[String(base + 3)].inputs.mask, ['25', 0]);
  assert.equal(sideHairRepairWorkflow[String(base + 3)].inputs.x, 224);
  assert.equal(sideHairRepairWorkflow[String(base + 3)].inputs.y, 48);
  assert.equal(sideHairRepairWorkflow[String(base + 3)].inputs.resize_source, false);
  assert.deepEqual(sideHairRepairWorkflow[String(base + 4)].inputs.alpha, ['5', 1]);
  assert.deepEqual(sideHairRepairWorkflow[String(base + 5)].inputs.images, [String(base + 4), 0]);
}
assert.deepEqual(
  [100, 110, 120].map((base) => sideHairRepairWorkflow[String(base)].inputs.denoise),
  [0.2, 0.26, 0.32]
);
const singleSideHairAttempt = buildCharacterSideHairRepairWorkflow({
  caller: 'character',
  plan: { ...plan, steps: 36 },
  positivePrompt: 'same approved side hair silhouette',
  negativePrompt: 'flat crown, changed face',
  filenamePrefix: 'DesktopAgent/side_hair_single_attempt',
  baseSideImage: 'character_side_stage3_final.png',
  approvedFrontImage: 'character_front_full_body_approved_v1.png',
  hairMaskImage: 'character_side_hair_exact_mask.png',
  denoiseLevels: [0.26],
  ipAdapterWeight: 0.28
});
const singleSideHairNodes = Object.values(singleSideHairAttempt);
assert.equal(singleSideHairNodes.filter((node) => node.class_type === 'KSampler').length, 1);
assert.equal(singleSideHairNodes.filter((node) => node.class_type === 'ImageCompositeMasked').length, 1);
assert.equal(singleSideHairNodes.filter((node) => node.class_type === 'JoinImageWithAlpha').length, 1);
assert.equal(singleSideHairNodes.filter((node) => node.class_type === 'SaveImage').length, 1);
assert.equal(singleSideHairAttempt['100'].inputs.denoise, 0.26);
assert.equal(singleSideHairAttempt['100'].inputs.steps, 36);
assert.equal(singleSideHairAttempt['19'].inputs.weight, 0.28);
assert.equal(singleSideHairAttempt['110'], undefined);
assert.ok(sideHairNodes.every((node) => !/scene|prop/i.test(JSON.stringify(node))));
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'scene', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png'
}), /Agent/);
for (const rejected of [
  { baseSideImage: 'character_back_lane.png' },
  { approvedFrontImage: 'character_stage3_back_approved.png' },
  { hairMaskImage: 'rear_hair_mask.png' },
  { filenamePrefix: 'DesktopAgent/back_hair_repair' },
  { ipAdapterModel: 'character_back_adapter.safetensors' }
]) {
  assert.throws(() => buildCharacterSideHairRepairWorkflow({
    caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
    filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
    approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png', ...rejected
  }), /forbids back-lane paths or names/);
}
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png',
  sideHairRoi: { x: 224, y: 48, width: 255, height: 256 }
}), /256x256 source region/);
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png',
  denoiseLevels: [0.3, 0.43]
}), /0.18 through 0.42/);
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png',
  denoiseLevels: []
}), /1 to 3 low-denoise candidates/);
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png',
  ipAdapterWeight: 0.7
}), /0.28 through 0.65/);
assert.throws(() => buildCharacterSideHairRepairWorkflow({
  caller: 'character', plan, positivePrompt: 'hair', negativePrompt: 'flat hair',
  filenamePrefix: 'DesktopAgent/side_hair', baseSideImage: 'side.png',
  approvedFrontImage: 'front.png', hairMaskImage: 'side_hair_mask.png',
  inpaintGrow: 13
}), /0 through 12/);

const backRepairWorkflow = buildCharacterBackRepairWorkflow({
  caller: 'character',
  plan,
  positivePrompt: 'plain unbelted black coat back',
  negativePrompt: 'belt, buckle',
  filenamePrefix: 'DesktopAgent/back_repair_test',
  baseBackImage: 'back_base.png',
  repairRegion: { x: 150, y: 300, width: 220, height: 100 },
  useOutfitAnchor: false
});
assert.equal(Object.values(backRepairWorkflow).filter((node) => node.class_type === 'InpaintModelConditioning').length, 1);
assert.equal(Object.values(backRepairWorkflow).filter((node) => node.class_type === 'SaveImage').length, 3);
assert.equal(JSON.stringify(backRepairWorkflow).includes('side'), false);

const backBootRepairWorkflow = buildCharacterBackBootRepairWorkflow({
  caller: 'character',
  plan,
  positivePrompt: 'strict rear matching black ankle combat boots with thick rugged soles',
  negativePrompt: 'thin sole, dress shoes, front-facing laces, changed coat',
  filenamePrefix: 'DesktopAgent/back_boot_repair_test',
  baseBackImage: 'character_back_lane_base.png',
  approvedFrontImage: 'character_front_full_body_approved_v1.png',
  denoiseLevels: [0.42]
});
const bootNodes = Object.values(backBootRepairWorkflow);
assert.deepEqual(
  bootNodes.filter((node) => node.class_type === 'LoadImage').map((node) => node.inputs.image).sort(),
  ['character_back_lane_base.png', 'character_front_full_body_approved_v1.png']
);
assert.equal(JSON.stringify(backBootRepairWorkflow).includes('side'), false);
assert.deepEqual(backBootRepairWorkflow['6'].inputs, {
  image: ['5', 0], width: 270, height: 215, x: 125, y: 670
});
assert.deepEqual(backBootRepairWorkflow['23'].inputs, {
  image: ['22', 0], width: 340, height: 220, x: 270, y: 1000
});
assert.equal(backBootRepairWorkflow['7'].inputs.width, 640);
assert.equal(backBootRepairWorkflow['7'].inputs.height, 512);
assert.equal(backBootRepairWorkflow['24'].inputs.width, 512);
assert.equal(backBootRepairWorkflow['24'].inputs.height, 328);
assert.equal(backBootRepairWorkflow['25'].class_type, 'ImagePadForOutpaint');
assert.equal(backBootRepairWorkflow['25'].inputs.top, 92);
assert.equal(backBootRepairWorkflow['25'].inputs.bottom, 92);
assert.deepEqual(backBootRepairWorkflow['21'].inputs.pixels, ['7', 0]);
assert.deepEqual(backBootRepairWorkflow['21'].inputs.mask, ['20', 0]);
assert.equal(backBootRepairWorkflow['103'].class_type, 'ImageToMask');
assert.equal(backBootRepairWorkflow['108'].class_type, 'MaskComposite');
assert.deepEqual(backBootRepairWorkflow['109'].inputs.destination, ['5', 0]);
assert.equal(backBootRepairWorkflow['109'].inputs.x, 125);
assert.equal(backBootRepairWorkflow['109'].inputs.y, 670);
assert.equal(backBootRepairWorkflow['110'].class_type, 'MaskComposite');
assert.equal(backBootRepairWorkflow['111'].class_type, 'JoinImageWithAlpha');
assert.deepEqual(backBootRepairWorkflow['112'].inputs.images, ['111', 0]);
assert.equal(bootNodes.filter((node) => node.class_type === 'KSampler').length, 1);
assert.equal(bootNodes.filter((node) => node.class_type === 'ImageCompositeMasked').length, 1);
assert.equal(bootNodes.filter((node) => node.class_type === 'CannyEdgePreprocessor').length, 0);
assert.equal(backBootRepairWorkflow['34'].inputs.operation, 'multiply');
assert.equal(bootNodes.some((node) => node.class_type === 'EmptyLatentImage'), false);
assert.throws(() => buildCharacterBackBootRepairWorkflow({
  caller: 'character',
  plan,
  positivePrompt: 'repair boots',
  negativePrompt: 'thin soles',
  filenamePrefix: 'DesktopAgent/reject_side_boot',
  baseBackImage: 'character_stage3_side_output.png'
}), /side outputs are forbidden/);
assert.throws(() => buildCharacterBackRepairWorkflow({
  caller: 'character',
  plan,
  positivePrompt: 'repair',
  negativePrompt: 'belt',
  filenamePrefix: 'DesktopAgent/reject_side',
  baseBackImage: 'character_stage3_side_output.png',
  repairRegion: { x: 1, y: 1, width: 10, height: 10 }
}), /禁止读取侧面输出/);
console.log('CHARACTER_EXCLUSIVE_TOOL_GRAPH_OK', {
  tools: manifest.length,
  available: manifest.filter((tool) => tool.available).map((tool) => tool.id),
  graphNodes: nodes.length,
  saveOutputs: 4
});

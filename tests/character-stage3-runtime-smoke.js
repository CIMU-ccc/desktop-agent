const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  STAGE3_VIEW_MODES,
  createRuntimeDependencies,
  defaultConfig,
  resolveSd15Toolchain,
  safeSegment
} = require('../src/agent/character-stage3-runtime');

function inventory(overrides = {}) {
  const base = {
    readyForCoreWorkflow: true,
    missingCoreNodes: [],
    checkpoints: [
      'Realistic_Vision_V6.0_NV_B1_fp16.safetensors',
      'Deliberate_v2.safetensors',
      'an_unrelated_sdxl_checkpoint.safetensors'
    ],
    samplers: ['dpmpp_2m_sde'],
    schedulers: ['karras'],
    capabilities: {
      ipAdapter: {
        available: true,
        missingNodes: [],
        models: ['ip-adapter-plus_sd15.safetensors'],
        clipVisionModels: ['CLIP-ViT-H.safetensors'],
        inputImages: []
      },
      controlNet: {
        available: true,
        missingNodes: [],
        models: [
          'control_v11p_sd15_openpose_fp16.safetensors',
          'control_v11p_sd15_canny_fp16.safetensors'
        ],
        preprocessors: ['OpenposePreprocessor', 'CannyEdgePreprocessor']
      }
    }
  };
  return {
    ...base,
    ...overrides,
    capabilities: {
      ...base.capabilities,
      ...(overrides.capabilities || {}),
      ipAdapter: {
        ...base.capabilities.ipAdapter,
        ...(overrides.capabilities?.ipAdapter || {})
      },
      controlNet: {
        ...base.capabilities.controlNet,
        ...(overrides.capabilities?.controlNet || {})
      }
    }
  };
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'character-stage3-runtime-'));
  try {
    assert.notEqual(safeSegment('same/name'), safeSegment('same:name'));
    assert.match(safeSegment('../../task'), /^[a-z0-9_-]+-[a-f0-9]{12}$/i);

    const first = defaultConfig({
      taskId: 'same/name',
      logRoot: root,
      comfyRoot: path.join(root, 'comfy')
    });
    const second = defaultConfig({
      taskId: 'same:name',
      logRoot: path.join(root, 'alternate-logs'),
      comfyRoot: path.join(root, 'comfy')
    });
    for (const key of [
      'statePath', 'registryPath', 'frontReportPath', 'sideReportPath',
      'backReportPath', 'jointReportPath', 'approvedSidePath', 'approvedBackPath'
    ]) assert.notEqual(first[key], second[key], `${key} must be task-scoped`);
    assert.equal(first.views.side.resume, null, 'fresh tasks must not lstat a nonexistent resume asset');
    assert.equal(first.views.back.resume, null, 'fresh tasks must not lstat a nonexistent resume asset');
    assert.equal(first.viewMode, STAGE3_VIEW_MODES.FRONT_SIDE);
    assert.deepEqual(first.activeViews, ['side']);
    assert.equal(first.jointStage, 'front_side_joint');
    assert.match(first.registryPath, /approved-registry-front-side\.json$/);
    assert.match(first.critic.promptVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(first.views.side.hairMaskImage, 'character_stage3_side_hair_mask.png');
    assert.equal(first.views.side.hairPlan.checkpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
    assert.equal(first.views.side.hairPlan.samplerName, 'dpmpp_2m_sde');
    assert.equal(first.views.side.hairPlan.scheduler, 'karras');
    assert.match(first.views.side.hairPositivePrompt, /low-to-medium crown volume/i);
    assert.match(first.views.side.hairPositivePrompt, /side-swept fringe lying close to the forehead/i);
    const fixedMask = defaultConfig({
      taskId: 'fixed-side-mask', logRoot: root, comfyRoot: path.join(root, 'comfy'),
      views: { side: { hairMaskImage: 'rear_override.png' } }
    });
    assert.equal(fixedMask.views.side.hairMaskImage, 'character_stage3_side_hair_mask.png',
      'the allowlisted side-hair mask input name must not be redirected by task configuration');

    const sideOnlyResolution = resolveSd15Toolchain(inventory({
      checkpoints: [],
      samplers: [],
      schedulers: [],
      capabilities: {
        ipAdapter: { available: false, models: [], clipVisionModels: [] },
        controlNet: { available: false, models: [], preprocessors: [] }
      }
    }), first);
    assert.equal(sideOnlyResolution.ready, false, 'front+side hair repair must fail closed without its frozen SD1.5 toolchain');
    assert.ok(sideOnlyResolution.missing.some((item) => item.startsWith('checkpoint:')));
    assert.ok(sideOnlyResolution.missing.includes('ip_adapter_nodes'));
    assert.ok(!sideOnlyResolution.missing.some((item) => /control|canny|openpose/i.test(item)),
      'front+side hair repair must never request back-lane ControlNet capabilities');

    const sideHairResolution = resolveSd15Toolchain(inventory({
      capabilities: {
        controlNet: { available: false, missingNodes: ['all'], models: [], preprocessors: [] }
      }
    }), first);
    assert.equal(sideHairResolution.ready, true, 'side-hair inpaint must not depend on ControlNet, Canny, or OpenPose');
    assert.equal(sideHairResolution.resolvedToolchain.family, 'SD 1.5');
    assert.equal(sideHairResolution.resolvedToolchain.workflowProfile, 'front_side_side_hair_inpaint_v1');
    assert.equal(sideHairResolution.resolvedToolchain.checkpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
    assert.equal(sideHairResolution.resolvedToolchain.ipAdapterModel, 'ip-adapter-plus_sd15.safetensors');
    assert.equal(sideHairResolution.resolvedToolchain.clipVisionModel, 'CLIP-ViT-H.safetensors');
    assert.equal(sideHairResolution.resolvedToolchain.samplerName, 'dpmpp_2m_sde');
    assert.equal(sideHairResolution.resolvedToolchain.scheduler, 'karras');
    assert.equal(sideHairResolution.resolvedPlans.sideHair.checkpoint, sideHairResolution.resolvedToolchain.checkpoint);
    assert.equal(sideHairResolution.resolvedPlans.sideHair.steps, 30);
    assert.ok(Object.isFrozen(sideHairResolution.resolvedToolchain));
    assert.ok(Object.isFrozen(sideHairResolution.resolvedPlans));
    assert.ok(Object.isFrozen(sideHairResolution.resolvedPlans.sideHair));
    assert.equal('openPoseModel' in sideHairResolution.resolvedToolchain, false);
    assert.equal('cannyModel' in sideHairResolution.resolvedToolchain, false);

    const wrongSideCheckpoint = defaultConfig({
      taskId: 'wrong-side-checkpoint', logRoot: root, comfyRoot: path.join(root, 'comfy'),
      views: { side: { hairPlan: { checkpoint: 'Deliberate_v2.safetensors' } } }
    });
    const wrongSideResolution = resolveSd15Toolchain(inventory(), wrongSideCheckpoint);
    assert.equal(wrongSideResolution.ready, false, 'front+side repair must remain pinned to RV6');
    assert.ok(wrongSideResolution.missing.some((item) => item.startsWith('checkpoint:')));

    const merged = defaultConfig({
      taskId: 'merge-plan',
      viewMode: STAGE3_VIEW_MODES.FRONT_SIDE_BACK,
      logRoot: root,
      comfyRoot: path.join(root, 'comfy'),
      views: { back: { plan: { steps: 40 } } }
    });
    assert.equal(merged.views.back.plan.steps, 40);
    assert.equal(merged.views.back.plan.checkpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
    assert.equal(merged.views.back.plan.seed, 14813071);
    assert.equal(merged.jointStage, 'turnaround_joint');
    assert.deepEqual(merged.activeViews, ['side', 'back']);

    const contained = defaultConfig({
      taskId: 'contained-paths',
      logRoot: root,
      comfyRoot: path.join(root, 'comfy'),
      taskRoot: path.join(root, '..', 'escaped-task'),
      statePath: path.join(root, '..', 'escaped-state.json'),
      approvedSidePath: path.join(root, '..', 'escaped-side.png')
    });
    assert.ok(contained.statePath.startsWith(path.join(root, 'character-stage3', 'tasks')));
    assert.ok(contained.approvedSidePath.startsWith(path.join(root, 'comfy', 'input')));

    const resolved = resolveSd15Toolchain(inventory(), merged);
    assert.equal(resolved.ready, true);
    assert.equal(resolved.resolvedToolchain.family, 'SD 1.5');
    assert.equal(resolved.resolvedToolchain.checkpoint, 'Realistic_Vision_V6.0_NV_B1_fp16.safetensors');
    assert.equal(resolved.resolvedPlans.back.steps, 40);

    const absentRequested = resolveSd15Toolchain(inventory({
      checkpoints: ['Deliberate_v2.safetensors', 'an_unrelated_sdxl_checkpoint.safetensors']
    }), merged);
    assert.equal(absentRequested.ready, false, 'a missing requested checkpoint must not silently fall back');
    assert.ok(absentRequested.missing.some((item) => item.startsWith('checkpoint:')));

    const noCanny = resolveSd15Toolchain(inventory({
      capabilities: {
        controlNet: { models: ['control_v11p_sd15_openpose_fp16.safetensors'] }
      }
    }), merged);
    assert.equal(noCanny.ready, false);
    assert.ok(noCanny.missing.includes('control_v11p_sd15_canny_fp16.safetensors'));

    assert.throws(() => resolveSd15Toolchain(inventory(), defaultConfig({
      taskId: 'bad-plan',
      viewMode: STAGE3_VIEW_MODES.FRONT_SIDE_BACK,
      logRoot: root,
      comfyRoot: path.join(root, 'comfy'),
      views: { back: { plan: { steps: 500 } } }
    })), /steps must be an integer/);

    assert.throws(() => resolveSd15Toolchain(inventory(), defaultConfig({
      taskId: 'bad-side-hair-plan',
      logRoot: root,
      comfyRoot: path.join(root, 'comfy'),
      views: { side: { hairPlan: { cfg: 99 } } }
    })), /cfg must be between/);

    assert.throws(() => defaultConfig({ viewMode: 'front_only' }), /CHARACTER_STAGE3_VIEW_MODE_INVALID/);

    const firstRuntime = createRuntimeDependencies(first);
    const secondRuntime = createRuntimeDependencies(second);
    const lock = await firstRuntime.acquireTaskLock(first.taskId);
    await assert.rejects(
      secondRuntime.acquireTaskLock(second.taskId),
      /CHARACTER_STAGE3_TASK_LOCKED/,
      'different log roots must still share one ComfyUI/Photoshop lock'
    );
    await firstRuntime.releaseTaskLock(lock);
    const secondLock = await secondRuntime.acquireTaskLock(second.taskId);
    await secondRuntime.releaseTaskLock(secondLock);

    process.stdout.write('character stage3 runtime smoke: ok\n');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});

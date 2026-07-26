const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  buildDryRunPlan,
  classifyRepair,
  gateCriticReport,
  runCharacterStage3Production,
  VIEW_MODES
} = require('../src/agent/character-stage3-production');
const {
  APPROVED_FRONT_FULL_BODY_IMAGE,
  APPROVED_IDENTITY_IMAGE,
  CHARACTER_TOOL_IDS,
  STAGE3_REQUIRED_METRICS,
  characterToolManifest,
  registerApprovedFrontSideBundle,
  registerApprovedStage3Bundle
} = require('../src/comfy/character-tools');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
}

function passedResult(stage, score = 90) {
  const required = STAGE3_REQUIRED_METRICS[stage] || (
    stage === 'back_preflight'
      ? ['back_view_accuracy', 'body_proportion_continuity', 'wardrobe_back_consistency', 'anatomy_quality']
      : []
  );
  return {
    stage,
    threshold: 85,
    requiredMetrics: required,
    stageScore: score,
    passed: true,
    missingMetrics: [],
    metrics: required.map((key) => ({ key, score, evidence: [`${key} smoke evidence`] })),
    hardFailures: [],
    repairInstructions: [],
    rootCause: 'comfy_workflow',
    confidence: 90
  };
}

function failedResult(stage, code, metricKey, views, text) {
  const result = passedResult(stage, 90);
  result.metrics = result.metrics.map((metric) => metric.key === metricKey ? { ...metric, score: 60 } : metric);
  result.stageScore = 60;
  result.passed = false;
  result.hardFailures = [{
    code,
    views,
    expected: `no ${text}`,
    observed: text,
    rootCause: 'comfy_workflow',
    repairInstruction: `repair ${text}`
  }];
  result.repairInstructions = [`repair ${text}`];
  return result;
}

async function writePng(filePath, salt) {
  const bytes = Buffer.concat([PNG, Buffer.from(String(salt))]);
  await fsp.writeFile(filePath, bytes);
  return { path: filePath, sha256: hash(bytes) };
}

async function boundReport(filePath, report) {
  await fsp.writeFile(filePath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const stat = await fsp.stat(filePath);
  const bytes = await fsp.readFile(filePath);
  return { ...report, _fileBinding: { path: filePath, sha256: hash(bytes), mtimeMs: stat.mtimeMs } };
}

async function fixture(options = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'stage3-production-smoke-'));
  const assets = path.join(root, 'assets');
  const evidence = path.join(root, 'evidence');
  await Promise.all([fsp.mkdir(assets), fsp.mkdir(evidence)]);
  const identity = await writePng(path.join(assets, 'identity.png'), 'identity');
  const front = await writePng(path.join(assets, 'front.png'), 'front');
  const sideSource = await writePng(path.join(assets, 'side-source.png'), 'side-source');
  const sideHairMask = await writePng(path.join(assets, 'side-hair-mask.png'), 'side-hair-mask');
  const backPose = await writePng(path.join(assets, 'back-pose.png'), 'back-pose');
  const frontReportPath = path.join(evidence, 'front.json');
  await boundReport(frontReportPath, {
    candidate: front.path,
    assetSha256: front.sha256,
    result: passedResult('front_full_body', 90)
  });
  const config = {
    caller: 'character',
    taskId: options.taskId || 'smoke-stage3',
    viewMode: options.viewMode || VIEW_MODES.FRONT_SIDE_BACK,
    threshold: 85,
    approvedIdentityPath: identity.path,
    approvedFrontPath: front.path,
    frontReportPath,
    assetRoots: [assets],
    evidenceRoots: [evidence],
    style: { id: 'smoke-style', prompt: 'frozen photorealistic style', immutable: true },
    critic: {
      model: 'smoke-critic',
      promptVersion: 'stage3-smoke-v1',
      profileId: 'smoke-critic-profile',
      bindingSha256: hash(Buffer.from('smoke-critic-binding'))
    },
    comfy: { baseUrl: 'http://127.0.0.1:8000' },
    jointMetricOwners: options.viewMode === VIEW_MODES.FRONT_SIDE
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
    views: {
      side: { sourcePath: sideSource.path },
      back: { posePath: backPose.path }
    }
  };
  const contextFor = (stage) => ({
    taskId: config.taskId,
    approvedFrontSha256: front.sha256,
    approvedIdentitySha256: identity.sha256,
    styleSha256: hash(Buffer.from(JSON.stringify(stableValue(config.style)))),
    critic: {
      model: config.critic.model,
      promptVersion: config.critic.promptVersion,
      profileId: config.critic.profileId,
      bindingSha256: config.critic.bindingSha256,
      stage
    }
  });
  await boundReport(frontReportPath, {
    candidate: front.path,
    assetSha256: front.sha256,
    contextBinding: contextFor('front_full_body'),
    result: passedResult('front_full_body', 90)
  });
  const calls = {
    generate: [], repair: [], photoshop: [], photoshopArtifacts: [], review: [],
    preflight: 0, joint: 0, register: 0, transitions: []
  };
  const reports = {};
  let locked = false;
  const ledgerRef = { value: options.ledger || {} };
  let backPreflightFailures = Number(options.backPreflightFailures || 0);
  let reviewInfrastructureFailures = Number(options.reviewInfrastructureFailures || 0);
  let sideRepairInfrastructureFailures = Number(options.sideRepairInfrastructureFailures || 0);
  let jointFailures = Number(options.jointFailures || 0);

  async function workflowArtifact(request, operation) {
    const output = await writePng(
      path.join(assets, `${request.view}-${operation}-${request.attempt}.png`),
      `${request.view}-${operation}-${request.attempt}`
    );
    const inputs = request.view === 'side'
      ? operation === 'repair'
        ? [
            { role: 'side_base', path: request.baseCandidate.path, sha256: request.baseCandidate.sha256 },
            ...(options.sideRepairMaskInput ? [{ role: 'side_hair_mask', ...sideHairMask }] : [])
          ]
        : [{ role: 'side_source', ...sideSource }]
      : operation === 'repair'
        ? [{ role: 'back_base', path: request.baseCandidate.path, sha256: request.baseCandidate.sha256 }]
        : [{ role: 'approved_front', ...front }, { role: 'back_pose', ...backPose }];
    const workflowPath = path.join(evidence, `${request.view}-${operation}-${request.attempt}.json`);
    const workflow = Object.fromEntries(inputs.map((input, index) => [String(index + 1), {
      class_type: input.role === 'side_hair_mask' ? 'LoadImageMask' : 'LoadImage',
      inputs: { image: path.basename(input.path) }
    }]));
    await fsp.writeFile(workflowPath, JSON.stringify(workflow));
    return {
      ...output,
      provenance: {
        lane: request.view,
        operation,
        workflowId: `character.stage3.${request.view}.${operation}.smoke.v1`,
        workflowPath,
        workflowSha256: hash(await fsp.readFile(workflowPath)),
        inputAssets: inputs,
        outputSha256: output.sha256
      }
    };
  }

  async function reportFor(view, asset) {
    const stage = view === 'side' ? 'side_full_body' : 'back_full_body';
    const report = {
      candidate: asset.path,
      assetSha256: asset.sha256,
      contextBinding: contextFor(stage),
      result: passedResult(stage, 90)
    };
    const filePath = path.join(evidence, `${view}-final-${calls.review.length}.json`);
    reports[view] = await boundReport(filePath, report);
    return reports[view];
  }

  const dependencies = {
    async acquireTaskLock() {
      assert.equal(locked, false);
      locked = true;
      return { token: 'smoke' };
    },
    async releaseTaskLock(lock) {
      assert.equal(lock.token, 'smoke');
      locked = false;
    },
    async loadAttemptLedger() {
      return ledgerRef.value;
    },
    async prepareFrontReport() {},
    async detectComfy() {
      return { ready: true, baseUrl: 'http://127.0.0.1:8000', inventoryFingerprint: 'smoke' };
    },
    async generateView(request) {
      calls.generate.push(structuredClone(request));
      if (options.contaminateBack && request.view === 'back') {
        const bad = await workflowArtifact(request, 'generate');
        bad.provenance.inputAssets.push({ role: 'side_output', path: calls.sideFinal.path, sha256: calls.sideFinal.sha256 });
        return bad;
      }
      return workflowArtifact(request, 'generate');
    },
    async repairView(request) {
      calls.repair.push(structuredClone(request));
      if (request.view === 'side' && sideRepairInfrastructureFailures > 0) {
        sideRepairInfrastructureFailures -= 1;
        throw Object.assign(new Error('side local repair smoke outage'), { code: 'COMFY_QUEUE_FAILED' });
      }
      return workflowArtifact(request, 'repair');
    },
    async reviewBackPreflight({ attempt, candidate }) {
      calls.preflight += 1;
      const failed = calls.preflight <= backPreflightFailures;
      const result = failed
        ? failedResult('back_preflight', 'garment_belt_violation', 'wardrobe_back_consistency', ['back'], '腰带')
        : passedResult('back_preflight', 90);
      return boundReport(path.join(evidence, `back-preflight-${attempt}.json`), {
        candidate: candidate.path,
        assetSha256: candidate.sha256,
        contextBinding: contextFor('back_preflight'),
        result
      });
    },
    async runPhotoshopCutout(request) {
      calls.photoshop.push(structuredClone(request));
      const output = await writePng(
        path.join(assets, `${request.view}-cutout-${request.attempt}.png`),
        `${request.view}-cutout-${request.attempt}`
      );
      const scriptPath = path.join(evidence, `${request.view}-cutout-${request.attempt}.jsx`);
      const markerPath = path.join(evidence, `${request.view}-cutout-${request.attempt}.txt`);
      await fsp.writeFile(scriptPath, '#target photoshop\n// smoke');
      await fsp.writeFile(markerPath, [
        'OK',
        `inputSha256=${request.candidate.sha256}`,
        `outputSha256=${output.sha256}`
      ].join('\n'));
      const artifact = {
        ...output,
        marker: { status: 'ok', path: markerPath },
        provenance: {
          lane: request.view,
          operation: 'photoshop_cutout',
          inputSha256: request.candidate.sha256,
          outputSha256: output.sha256,
          scriptPath,
          scriptSha256: hash(await fsp.readFile(scriptPath))
        }
      };
      calls.photoshopArtifacts.push(structuredClone(artifact));
      if (request.view === 'side') calls.sideFinal = artifact;
      return artifact;
    },
    async verifyAlpha({ asset }) {
      return {
        verification: {
          assetSha256: asset.sha256,
          width: 768,
          height: 1280,
          alphaMin: 0,
          alphaMax: 255,
          fullyTransparentRatio: 0.7,
          semiTransparentRatio: 0.01,
          foregroundRatio: 0.29,
          foregroundBoundingBox: [120, 40, 650, 1200],
          touchesCanvasEdge: false,
          verifiedBy: 'electron_nativeimage_local_rgba_pixel_scan'
        }
      };
    },
    async reviewView({ view, asset }) {
      calls.review.push(view);
      if (view === 'side' && reviewInfrastructureFailures > 0) {
        reviewInfrastructureFailures -= 1;
        throw Object.assign(new Error('critic HTTP 524 smoke outage'), { code: 'CRITIC_HTTP_524' });
      }
      return reportFor(view, asset);
    },
    async reviewJoint({ approvedFront, assets, viewMode, jointStage }) {
      calls.joint += 1;
      const stage = jointStage || (viewMode === VIEW_MODES.FRONT_SIDE ? 'front_side_joint' : 'turnaround_joint');
      const jointViews = viewMode === VIEW_MODES.FRONT_SIDE ? ['front', 'side'] : ['front', 'side', 'back'];
      const candidates = {
        front: approvedFront.path,
        ...Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, asset.path]))
      };
      const assetHashes = {
        front: approvedFront.sha256,
        ...Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, asset.sha256]))
      };
      assert.deepEqual(Object.keys(candidates).sort(), [...jointViews].sort());
      const result = calls.joint <= jointFailures
        ? failedResult(
            stage,
            'hair_silhouette_mismatch',
            'hair_silhouette_consistency',
            ['front', 'side'],
            'side hair silhouette differs from approved front'
          )
        : passedResult(stage, 90);
      const report = {
        candidates,
        assetHashes,
        contextBinding: contextFor(stage),
        result
      };
      reports.joint = await boundReport(path.join(evidence, `joint-${calls.joint}.json`), report);
      return reports.joint;
    },
    async registerApprovedBundle({ assets: approved, reports: approvedReports, viewMode }) {
      calls.register += 1;
      if (options.emptyRegistry) return { dispatchable: false };
      const inventory = {
        capabilities: {
          ipAdapter: { inputImages: [APPROVED_IDENTITY_IMAGE, APPROVED_FRONT_FULL_BODY_IMAGE] },
          controlNet: { models: [], preprocessors: [] },
          reactor: {}
        }
      };
      const frontSide = viewMode === VIEW_MODES.FRONT_SIDE;
      const toolId = frontSide
        ? CHARACTER_TOOL_IDS.FRONT_SIDE_ASSET_BUNDLE
        : CHARACTER_TOOL_IDS.SIDE_BACK_TURNAROUND;
      const tool = characterToolManifest(inventory).find((item) => item.id === toolId);
      return {
        tool: frontSide
          ? registerApprovedFrontSideBundle({
              tool,
              assetPaths: { front: approved.front.path, side: approved.side.path },
              reports: approvedReports,
              allowedRoots: [assets],
              threshold: 85
            })
          : registerApprovedStage3Bundle({
              tool,
              assetPaths: { front: approved.front.path, side: approved.side.path, back: approved.back.path },
              reports: approvedReports,
              allowedRoots: [assets],
              threshold: 85
            }),
        evidence: {
          reportFiles: Object.fromEntries(Object.entries(approvedReports).map(([key, value]) => [key, {
            path: value._fileBinding.path,
            sha256: value._fileBinding.sha256
          }]))
        }
      };
    },
    async onTransition(record, state) {
      calls.transitions.push({ record: structuredClone(record), state: structuredClone(state) });
    }
  };
  return { root, config, dependencies, calls, ledgerRef };
}

async function main() {
  assert.throws(() => buildDryRunPlan({ caller: 'scene' }), /OWNER_REQUIRED/);
  const dry = buildDryRunPlan({ caller: 'character', taskId: 'dry' });
  assert.equal(dry.dryRun, true);
  assert.equal(dry.dispatchableAfterApproval, false);
  assert.equal(dry.viewMode, VIEW_MODES.FRONT_SIDE_BACK);
  assert.deepEqual(dry.activeViews, ['side', 'back']);
  const frontSideDry = buildDryRunPlan({
    caller: 'character', taskId: 'dry-front-side', viewMode: VIEW_MODES.FRONT_SIDE
  });
  assert.equal(frontSideDry.jointStage, 'front_side_joint');
  assert.deepEqual(frontSideDry.activeViews, ['side']);
  assert.equal(frontSideDry.lanes.back.status, 'paused');
  assert.deepEqual(frontSideDry.lanes.back.stages, []);

  const forged = passedResult('side_full_body', 85);
  forged.threshold = undefined;
  forged.metrics = forged.metrics.map((metric) => ({ ...metric, score: '85' }));
  forged.hardFailures = { code: 'REAL_FAILURE' };
  assert.equal(gateCriticReport({ result: forged }, 'side_full_body').accepted, false);
  assert.match(gateCriticReport({ result: forged }, 'side_full_body').inconsistencies.join(','), /schema/);

  const routingGate = {
    threshold: 85,
    hardFailures: [{ code: 'wardrobe_problem', expected: '无腰带', observed: '出现腰带', repairInstruction: '移除腰带', views: ['back'] }],
    metrics: [{ key: 'wardrobe_back_consistency', score: 40, evidence: ['腰带'] }],
    report: { result: { repairInstructions: ['去除腰带'] } }
  };
  assert.equal(classifyRepair(routingGate, 'back').kind, 'belt');
  const routed = (text) => classifyRepair({
    ...routingGate,
    hardFailures: [{ code: 'targeted_problem', expected: '一致', observed: text, repairInstruction: `修复${text}`, views: ['back'] }],
    metrics: [],
    report: { result: { repairInstructions: [] } }
  }, 'back').kind;
  assert.equal(routed('燕尾下摆'), 'hem');
  assert.equal(routed('头发轮廓错误'), 'hair');
  assert.equal(routed('颜色材质错误'), 'color');
  assert.equal(routed('wardrobe_back_consistency_boot_mismatch rear footwear differs'), 'boot');

  const success = await fixture({ backPreflightFailures: 1 });
  try {
    const state = await runCharacterStage3Production({ config: success.config, dependencies: success.dependencies });
    assert.equal(state.status, 'approved');
    assert.equal(state.dispatchable, false);
    assert.equal(state.lanes.side.failureCount, 0);
    assert.equal(state.lanes.back.failureCount, 1);
    assert.equal(state.lanes.back.operationCount, 2);
    assert.equal(success.calls.repair[0].repair.kind, 'belt');
    assert.equal(success.calls.register, 1);
    assert.deepEqual(Object.keys(state.qualified.views).sort(), ['back', 'side']);
    assert.equal(state.failed.length, 1);
    const serializedBackCalls = JSON.stringify(success.calls.generate.filter((item) => item.view === 'back'));
    assert.equal(serializedBackCalls.includes(success.calls.sideFinal.path), false, 'back request must not receive side output');
  } finally {
    await fsp.rm(success.root, { recursive: true, force: true });
  }

  const frontSide = await fixture({ viewMode: VIEW_MODES.FRONT_SIDE });
  try {
    delete frontSide.dependencies.reviewBackPreflight;
    const state = await runCharacterStage3Production({
      config: frontSide.config,
      dependencies: frontSide.dependencies
    });
    assert.equal(state.status, 'approved');
    assert.equal(state.viewMode, VIEW_MODES.FRONT_SIDE);
    assert.deepEqual(state.activeViews, ['side']);
    assert.equal(state.jointStage, 'front_side_joint');
    assert.equal(state.lanes.side.status, 'passed');
    assert.equal(state.lanes.back.status, 'paused');
    assert.equal(state.lanes.back.operationCount, 0);
    assert.equal(state.lanes.back.failureCount, 0);
    assert.equal(frontSide.calls.preflight, 0);
    assert.deepEqual(frontSide.calls.generate.map((item) => item.view), ['side']);
    assert.deepEqual(frontSide.calls.review, ['side']);
    assert.deepEqual(Object.keys(state.qualified.views), ['side']);
    assert.equal(frontSide.calls.joint, 1);
    assert.equal(frontSide.calls.register, 1);
    const beforeRegistrationResume = structuredClone(state);
    beforeRegistrationResume.status = 'running';
    beforeRegistrationResume.qualified.registry = null;
    frontSide.ledgerRef.value = { previousState: beforeRegistrationResume };
    const resumedAfterJoint = await runCharacterStage3Production({
      config: frontSide.config,
      dependencies: frontSide.dependencies
    });
    assert.equal(resumedAfterJoint.status, 'approved');
    assert.equal(frontSide.calls.joint, 1, 'a hash-bound passed front-side joint report must resume without re-review');
    assert.equal(frontSide.calls.register, 2, 'resume after the joint gate should continue at registration');
    assert.deepEqual(frontSide.calls.generate.map((item) => item.view), ['side']);
  } finally {
    await fsp.rm(frontSide.root, { recursive: true, force: true });
  }

  const frontSideHairRepair = await fixture({
    viewMode: VIEW_MODES.FRONT_SIDE,
    jointFailures: 1,
    sideRepairMaskInput: true
  });
  try {
    delete frontSideHairRepair.dependencies.reviewBackPreflight;
    const state = await runCharacterStage3Production({
      config: frontSideHairRepair.config,
      dependencies: frontSideHairRepair.dependencies
    });
    assert.equal(state.status, 'approved');
    assert.equal(frontSideHairRepair.calls.joint, 2);
    assert.equal(frontSideHairRepair.calls.repair.length, 1);
    assert.equal(frontSideHairRepair.calls.repair[0].view, 'side');
    assert.equal(frontSideHairRepair.calls.repair[0].repair.kind, 'hair');
    assert.ok(
      frontSideHairRepair.calls.repair[0],
      'side hair repair with a SHA-bound LoadImageMask input must pass provenance inspection'
    );
    const firstApprovedSide = frontSideHairRepair.calls.photoshopArtifacts
      .find((artifact) => artifact.provenance.lane === 'side');
    assert.equal(
      frontSideHairRepair.calls.repair[0].baseCandidate.path,
      firstApprovedSide.path,
      'joint repair must use the exact individually approved side asset as its base'
    );
    assert.equal(
      frontSideHairRepair.calls.repair[0].baseCandidate.sha256,
      firstApprovedSide.sha256
    );
    const repairStarted = frontSideHairRepair.calls.transitions.find(({ record }) =>
      record.event === 'lane.attempt_started'
      && record.data.view === 'side'
      && record.data.repair?.kind === 'hair'
    );
    assert.ok(repairStarted, 'side hair repair transition must be persisted');
    assert.equal(repairStarted.state.lanes.side.approvedAsset.path, firstApprovedSide.path,
      'last passed side asset must remain installed while repair is in flight');
    assert.ok(repairStarted.state.lanes.side.approvedReport,
      'last passed side report must remain installed while repair is in flight');
    assert.equal(frontSideHairRepair.calls.preflight, 0);
    assert.equal(frontSideHairRepair.calls.generate.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRepair.calls.repair.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRepair.calls.photoshop.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRepair.calls.review.includes('back'), false);
  } finally {
    await fsp.rm(frontSideHairRepair.root, { recursive: true, force: true });
  }

  const frontSideHairRollback = await fixture({
    viewMode: VIEW_MODES.FRONT_SIDE,
    jointFailures: 1,
    sideRepairInfrastructureFailures: 3
  });
  try {
    delete frontSideHairRollback.dependencies.reviewBackPreflight;
    const state = await runCharacterStage3Production({
      config: frontSideHairRollback.config,
      dependencies: frontSideHairRollback.dependencies
    });
    const firstApprovedSide = frontSideHairRollback.calls.photoshopArtifacts
      .find((artifact) => artifact.provenance.lane === 'side');
    assert.equal(state.status, 'human_takeover');
    assert.equal(state.humanTakeover.code, 'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED');
    assert.equal(state.lanes.side.approvedAsset.path, firstApprovedSide.path,
      'failed repair must roll back to the last passed side asset');
    assert.ok(state.lanes.side.approvedReport,
      'failed repair must retain the last passed side report');
    assert.equal(state.qualified.views.side.path, firstApprovedSide.path,
      'failed replacement must not erase the previously qualified side evidence');
    assert.equal(frontSideHairRollback.calls.repair.length, 3);
    assert.ok(frontSideHairRollback.calls.repair.every((call) =>
      call.view === 'side' && call.baseCandidate.path === firstApprovedSide.path
    ));
    assert.equal(frontSideHairRollback.calls.preflight, 0);
    assert.equal(frontSideHairRollback.calls.generate.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRollback.calls.repair.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRollback.calls.photoshop.some((call) => call.view === 'back'), false);
    assert.equal(frontSideHairRollback.calls.review.includes('back'), false);
  } finally {
    await fsp.rm(frontSideHairRollback.root, { recursive: true, force: true });
  }

  const exhausted = await fixture({ backPreflightFailures: 3 });
  try {
    const state = await runCharacterStage3Production({ config: exhausted.config, dependencies: exhausted.dependencies });
    assert.equal(state.status, 'human_takeover');
    assert.equal(state.humanTakeover.code, 'CHARACTER_STAGE3_MAX_FAILURES');
    assert.equal(state.lanes.back.failureCount, 3);
    assert.equal(exhausted.calls.joint, 0);
    assert.equal(exhausted.calls.register, 0);
    assert.ok(state.qualified.views.side);
    assert.equal(state.qualified.views.back, undefined);
    assert.equal(state.failed.length, 3);
    const generationCount = exhausted.calls.generate.length;
    exhausted.ledgerRef.value = { previousState: state };
    const resumed = await runCharacterStage3Production({ config: exhausted.config, dependencies: exhausted.dependencies });
    assert.equal(resumed.status, 'human_takeover');
    assert.equal(resumed.humanTakeover.code, 'CHARACTER_STAGE3_PERSISTED_FAILURE_LIMIT');
    assert.equal(exhausted.calls.generate.length, generationCount, 'persisted exhaustion must not generate another image');
  } finally {
    await fsp.rm(exhausted.root, { recursive: true, force: true });
  }

  const migrated = await fixture({ backPreflightFailures: 3, taskId: 'smoke-stage3-mode-migration' });
  try {
    const oldState = await runCharacterStage3Production({
      config: migrated.config,
      dependencies: migrated.dependencies
    });
    assert.equal(oldState.status, 'human_takeover');
    assert.equal(oldState.lanes.side.status, 'passed');
    assert.equal(oldState.lanes.back.failureCount, 3);
    const generationCount = migrated.calls.generate.length;
    const preflightCount = migrated.calls.preflight;
    migrated.ledgerRef.value = { previousState: oldState };
    migrated.config.viewMode = VIEW_MODES.FRONT_SIDE;
    migrated.dependencies.reviewBackPreflight = async () => {
      throw new Error('paused back dependency must never be called');
    };
    const resumed = await runCharacterStage3Production({
      config: migrated.config,
      dependencies: migrated.dependencies
    });
    assert.equal(resumed.status, 'approved');
    assert.equal(resumed.viewMode, VIEW_MODES.FRONT_SIDE);
    assert.deepEqual(resumed.activeViews, ['side']);
    assert.equal(resumed.lanes.side.status, 'passed');
    assert.equal(resumed.lanes.back.status, 'paused');
    assert.equal(resumed.lanes.back.failureCount, 3, 'paused failure history must remain intact');
    assert.equal(resumed.humanTakeover, null, 'paused back takeover must not remain active');
    assert.equal(resumed.paused.previousHumanTakeover?.view, 'back');
    assert.equal(migrated.calls.generate.length, generationCount, 'front-side recovery must reuse the passed side lane');
    assert.equal(migrated.calls.preflight, preflightCount, 'front-side recovery must not touch back preflight');
    assert.equal(migrated.calls.joint, 1);
    assert.equal(migrated.calls.register, 1);
  } finally {
    await fsp.rm(migrated.root, { recursive: true, force: true });
  }

  const contaminated = await fixture({ contaminateBack: true });
  try {
    await assert.rejects(
      runCharacterStage3Production({ config: contaminated.config, dependencies: contaminated.dependencies }),
      /LANE_CONTAMINATION/
    );
  } finally {
    await fsp.rm(contaminated.root, { recursive: true, force: true });
  }

  const criticOutage = await fixture({ reviewInfrastructureFailures: 3 });
  try {
    const state = await runCharacterStage3Production({ config: criticOutage.config, dependencies: criticOutage.dependencies });
    assert.equal(state.status, 'human_takeover');
    assert.equal(state.humanTakeover.code, 'CHARACTER_STAGE3_INFRASTRUCTURE_RETRY_EXHAUSTED');
    assert.equal(state.lanes.side.failureCount, 0, 'critic outage must not consume the quality-failure budget');
    assert.equal(state.infrastructureFailures.length, 3);
    assert.equal(criticOutage.calls.generate.filter((item) => item.view === 'side').length, 1,
      'critic outage must preserve the generated candidate');
    assert.equal(criticOutage.calls.register, 0);
  } finally {
    await fsp.rm(criticOutage.root, { recursive: true, force: true });
  }

  const emptyRegistry = await fixture({ emptyRegistry: true });
  try {
    await assert.rejects(
      runCharacterStage3Production({ config: emptyRegistry.config, dependencies: emptyRegistry.dependencies }),
      /REGISTRY_INVALID/
    );
  } finally {
    await fsp.rm(emptyRegistry.root, { recursive: true, force: true });
  }

  console.log('character stage3 production smoke: ok');
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});

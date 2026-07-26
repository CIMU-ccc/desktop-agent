const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reviewCharacterStage } = require('../src/agent/character-stage-quality');
const { logEvent } = require('../src/system-log');
const {
  cropHeadAndCollar,
  cropToForeground,
  gateAccepted,
  horizontalStrip,
  imageDataUrl,
  loadCriticSettings,
  measureOuterCoatHem,
  readPngAsset,
  scanRgba,
  verticalStack
} = require('./character-review-utils');
const {
  REVIEW_TIMEOUT_MS,
  atomicWriteJson,
  runCriticReview,
  writeReviewFailure
} = require('./character-review-io');

app.setPath('userData', path.join(process.env.APPDATA, 'desktop-agent'));

const DEFAULT_ASSETS = Object.freeze({
  front: 'E:\\ComfyUI\\input\\character_front_full_body_approved_v1.png',
  side: 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop\\character_side_stage3_final.png'
});
const REPORT_FILE = path.join(process.cwd(), 'logs', 'character-stage3-front-side-joint-review.json');
const FAILURE_FILE = path.join(process.cwd(), 'logs', 'character-stage3-front-side-joint-review.failure.json');
const EVIDENCE_FILE = path.join(process.cwd(), 'logs', 'character-stage3-front-side-joint-evidence.png');

async function main() {
  const paths = {
    front: process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ASSETS.front,
    side: process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_ASSETS.side,
    sideGeometry: process.argv[4] ? path.resolve(process.argv[4]) : (process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_ASSETS.side)
  };
  const [criticSettings, front, side, sideGeometry] = await Promise.all([
    loadCriticSettings(app.getPath('userData')),
    readPngAsset(paths.front, 'Approved front asset'),
    readPngAsset(paths.side, 'Side candidate'),
    readPngAsset(paths.sideGeometry, 'Approved side geometry or side candidate')
  ]);
  const assets = { front, side };
  const rgba = Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, scanRgba(asset.image)]));
  const hemMeasurements = Object.fromEntries(Object.entries(assets).map(([view, asset]) => [
    view,
    measureOuterCoatHem(asset.image, rgba[view].verification)
  ]));
  const normalizedHems = Object.fromEntries(Object.entries(hemMeasurements).map(([view, value]) => [view, value.normalizedY]));
  const hemSpread = Math.max(...Object.values(normalizedHems)) - Math.min(...Object.values(normalizedHems));
  const fullBodyEvidence = horizontalStrip([
    cropToForeground(rgba.front.checkerboard, rgba.front.verification, 18),
    cropToForeground(rgba.side.checkerboard, rgba.side.verification, 18)
  ], 420);
  const geometrySize = sideGeometry.image.getSize();
  const geometryHead = sideGeometry.image.crop({
    x: Math.round(geometrySize.width * 0.68),
    y: Math.round(geometrySize.height * 0.035),
    width: Math.round(geometrySize.width * 0.18),
    height: Math.round(geometrySize.height * 0.28)
  });
  const headEvidence = horizontalStrip([
    cropHeadAndCollar(rgba.front.checkerboard, rgba.front.verification),
    cropHeadAndCollar(rgba.side.checkerboard, rgba.side.verification),
    geometryHead
  ], 180);
  const evidence = verticalStack([fullBodyEvidence, headEvidence], 6);
  await fs.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  await fs.writeFile(EVIDENCE_FILE, evidence.toPNG());

  let result;
  try {
    result = await runCriticReview((signal) => reviewCharacterStage({
      criticSettings,
      stage: 'front_side_joint',
      characterSpec: {
        name: '人物正面与侧面双视图联合资产',
        appearance: '同一角色、同一项目风格。批准正面是身份、身高、体型与服装的不可变基准；侧面必须保持冻结的人物外观、服饰、配件和材质。',
        identityRules: [
          '正面和侧面必须表现为同一个人，保持年龄感、脸型、鼻唇下颌结构与发色发长。',
          '保持相同头身比、肩宽、四肢粗细和服装结构，只允许严格九十度视角产生的合理轮廓差异。',
          '批准正面不可修改；任何联合差异均由侧面承担修复，hair mismatch 必须只返回 views=["side"]。',
          '背面当前明确暂停，不属于本次交付，不得因缺少背面扣分。'
        ],
        poseRequirement: '从左到右依次为批准正面和严格九十度侧面，两者均为完整头顶至鞋底的中性站姿。',
        deliveryMode: 'front_side_v1',
        pendingViews: ['back'],
        localGeometryVerification: {
          coatHemNormalizedY: normalizedHems,
          maxSpread: hemSpread,
          allowedSpread: 0.05,
          passed: hemSpread <= 0.05,
          method: hemMeasurements.front.method
        }
      },
      images: [{
        label: 'TOP_front_then_mutable_side_normalized_full_bodies_BOTTOM_approved_front_head_then_mutable_side_head_then_approved_character_bible_side_geometry_back_view_not_in_scope',
        detail: 'low',
        dataUrl: imageDataUrl(evidence, 384, 76)
      }],
      signal
    }), { timeoutMs: REVIEW_TIMEOUT_MS });
  } catch (error) {
    await writeReviewFailure(FAILURE_FILE, {
      stage: 'front_side_joint',
      reportFile: REPORT_FILE,
      candidates: paths,
      error,
      timeoutMs: REVIEW_TIMEOUT_MS
    });
    throw error;
  }

  const assetHashes = Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, asset.sha256]));
  const accepted = gateAccepted(result, 'front_side_joint');
  const report = {
    generatedAt: new Date().toISOString(),
    deliveryMode: 'front_side_v1',
    pendingViews: ['back'],
    candidates: Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, asset.path])),
    assetHashes,
    approvedGeometryReference: {
      path: sideGeometry.path,
      sha256: sideGeometry.sha256,
      role: 'side_hair_and_profile_geometry_authority'
    },
    localGeometryVerification: {
      hemMeasurements,
      maxSpread: hemSpread,
      allowedSpread: 0.05,
      passed: hemSpread <= 0.05
    },
    evidenceFile: EVIDENCE_FILE,
    accepted,
    result
  };
  await atomicWriteJson(REPORT_FILE, report);
  await fs.rm(FAILURE_FILE, { force: true });
  logEvent('character.stage3.front_side_joint_reviewed', report);
  console.log(JSON.stringify({
    report: REPORT_FILE,
    score: result.stageScore,
    accepted,
    metrics: result.metrics.map((item) => [item.key, item.score]),
    failures: result.hardFailures.map((item) => item.code),
    assetHashes
  }, null, 2));
}

app.whenReady().then(main).then(() => app.quit()).catch((error) => {
  console.error(error.stack || error.message);
  app.exit(1);
});

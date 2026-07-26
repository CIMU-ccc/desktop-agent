const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reviewCharacterStage } = require('../src/agent/character-stage-quality');
const { logEvent } = require('../src/system-log');
const {
  horizontalStrip,
  imageDataUrl,
  loadCriticSettings,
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
  side: 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop\\character_side_stage3_final.png',
  front: 'E:\\ComfyUI\\input\\character_front_full_body_approved_v1.png',
  identity: 'E:\\ComfyUI\\input\\character_identity_approved_v1.png'
});
const REPORT_FILE = path.join(process.cwd(), 'logs', 'character-stage3-side-review.json');
const FAILURE_FILE = path.join(process.cwd(), 'logs', 'character-stage3-side-review.failure.json');

function alphaMetric(verification) {
  const clean = verification.alphaMin === 0
    && verification.alphaMax === 255
    && verification.fullyTransparentRatio > 0.25
    && verification.foregroundBoundingBox.length === 4;
  return {
    key: 'transparent_background_quality',
    score: clean ? (verification.semiTransparentRatio < 0.02 ? 93 : 89) : 0,
    evidence: [
      `本地逐像素扫描：alphaMin=${verification.alphaMin}, alphaMax=${verification.alphaMax}`,
      `全透明像素比例=${verification.fullyTransparentRatio.toFixed(6)}, 半透明边缘比例=${verification.semiTransparentRatio.toFixed(6)}`,
      `非透明前景框=${JSON.stringify(verification.foregroundBoundingBox)}`
    ]
  };
}

async function main() {
  const paths = {
    side: process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ASSETS.side,
    front: process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_ASSETS.front,
    identity: process.argv[4] ? path.resolve(process.argv[4]) : DEFAULT_ASSETS.identity,
    sideGeometry: process.argv[5] ? path.resolve(process.argv[5]) : (process.argv[4] ? path.resolve(process.argv[4]) : DEFAULT_ASSETS.identity)
  };
  const [criticSettings, side, front, identity, sideGeometry] = await Promise.all([
    loadCriticSettings(app.getPath('userData')),
    readPngAsset(paths.side, 'Side candidate'),
    readPngAsset(paths.front, 'Approved front asset'),
    readPngAsset(paths.identity, 'Approved identity asset'),
    readPngAsset(paths.sideGeometry, 'Approved side geometry or identity reference')
  ]);
  const sideRgba = scanRgba(side.image);
  const frontRgba = scanRgba(front.image);
  const sideSize = sideRgba.checkerboard.getSize();
  const profileCrop = sideRgba.checkerboard.crop({
    x: Math.max(0, Math.round(sideSize.width * 0.29)),
    y: Math.max(0, Math.round(sideSize.height * 0.03)),
    width: Math.min(Math.round(sideSize.width * 0.38), sideSize.width),
    height: Math.min(Math.round(sideSize.height * 0.23), sideSize.height)
  });
  const geometrySize = sideGeometry.image.getSize();
  const geometryHead = sideGeometry.image.crop({
    x: Math.round(geometrySize.width * 0.68),
    y: Math.round(geometrySize.height * 0.035),
    width: Math.round(geometrySize.width * 0.18),
    height: Math.round(geometrySize.height * 0.28)
  });
  const identityComparison = horizontalStrip([identity.image, profileCrop, geometryHead], 256);
  const fullBodyComparison = horizontalStrip([frontRgba.checkerboard, sideRgba.checkerboard], 384);
  const combinedEvidence = verticalStack([identityComparison, fullBodyComparison]);
  const evidenceFiles = {
    identity: path.join(process.cwd(), 'logs', 'character-stage3-side-identity-evidence.png'),
    body: path.join(process.cwd(), 'logs', 'character-stage3-side-body-evidence.png'),
    combined: path.join(process.cwd(), 'logs', 'character-stage3-side-combined-evidence.png')
  };
  await fs.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  await Promise.all([
    fs.writeFile(evidenceFiles.identity, identityComparison.toPNG()),
    fs.writeFile(evidenceFiles.body, fullBodyComparison.toPNG()),
    fs.writeFile(evidenceFiles.combined, combinedEvidence.toPNG())
  ]);

  let result;
  try {
    result = await runCriticReview((signal) => reviewCharacterStage({
      criticSettings,
      stage: 'side_full_body',
      characterSpec: {
        name: '人物右侧面全身透明资产',
        appearance: '人物外观、服饰、配件和材质必须与批准正面及当前项目冻结规格一致。',
        identityRules: [
          '严格保持批准身份基准中的侧脸结构、发型、年龄感和人物身份；只允许透视产生自然轮廓差异。',
          '不得改变身高、肩宽与偏瘦体型；批准正面不可修改，所有修复只能作用于侧面。'
        ],
        poseRequirement: '严格90度右侧全身正交视图，以仅见右眼、佩戴黑色耳机的右耳和完整鼻唇下颌侧轮廓作为头部角度证据；双脚自然并立，头顶和鞋底完整。',
        alphaVerification: sideRgba.verification
      },
      images: [{
        label: 'combined_evidence_TOP_approved_front_identity_then_mutable_side_profile_then_approved_character_bible_side_geometry_BOTTOM_approved_front_body_then_mutable_side_rgba_checkerboard',
        detail: 'low',
        dataUrl: imageDataUrl(combinedEvidence, 384, 76)
      }],
      localMetricOverrides: [alphaMetric(sideRgba.verification)],
      signal
    }), { timeoutMs: REVIEW_TIMEOUT_MS });
  } catch (error) {
    await writeReviewFailure(FAILURE_FILE, {
      stage: 'side_full_body',
      reportFile: REPORT_FILE,
      candidates: paths,
      error,
      timeoutMs: REVIEW_TIMEOUT_MS
    });
    throw error;
  }

  const report = {
    generatedAt: new Date().toISOString(),
    candidate: side.path,
    assetSha256: side.sha256,
    approvedReferences: { front: front.path, identity: identity.path },
    approvedGeometryReference: {
      path: sideGeometry.path,
      sha256: sideGeometry.sha256,
      role: 'approved_side_geometry_or_identity_reference'
    },
    evidenceFiles,
    result
  };
  await atomicWriteJson(REPORT_FILE, report);
  await fs.rm(FAILURE_FILE, { force: true });
  logEvent('character.stage3.side_reviewed', report);
  console.log(JSON.stringify({
    report: REPORT_FILE,
    score: result.stageScore,
    passed: result.passed,
    metrics: result.metrics.map((item) => [item.key, item.score]),
    failures: result.hardFailures.map((item) => item.code)
  }, null, 2));
}

app.whenReady().then(main).then(() => app.quit()).catch((error) => {
  console.error(error.stack || error.message);
  app.exit(1);
});

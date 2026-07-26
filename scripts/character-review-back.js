const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reviewCharacterStage } = require('../src/agent/character-stage-quality');
const { logEvent } = require('../src/system-log');
const {
  cropToForeground,
  gateAccepted,
  horizontalStrip,
  imageDataUrl,
  loadCriticSettings,
  readPngAsset,
  scanRgba,
  transparencyMetric
} = require('./character-review-utils');

app.setPath('userData', path.join(process.env.APPDATA, 'desktop-agent'));

const DEFAULT_FRONT = 'E:\\ComfyUI\\input\\character_front_full_body_approved_v1.png';
const DEFAULT_BACK = 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop\\character_back_stage3_final.png';
const REPORT_FILE = path.join(process.cwd(), 'logs', 'character-stage3-back-review.json');
const EVIDENCE_FILE = path.join(process.cwd(), 'logs', 'character-stage3-back-final-evidence.png');

async function main() {
  const backPath = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_BACK;
  const frontPath = process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_FRONT;
  const [criticSettings, front, back] = await Promise.all([
    loadCriticSettings(app.getPath('userData')),
    readPngAsset(frontPath, 'Approved front asset'),
    readPngAsset(backPath, 'Final back asset')
  ]);

  const frontRgba = scanRgba(front.image);
  const backRgba = scanRgba(back.image);
  const alphaMetric = transparencyMetric(backRgba.verification);
  const evidence = horizontalStrip([
    cropToForeground(frontRgba.checkerboard, frontRgba.verification, 18),
    cropToForeground(backRgba.checkerboard, backRgba.verification, 18),
    cropToForeground(backRgba.alphaMask, backRgba.verification, 18)
  ], 512);
  await fs.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  await fs.writeFile(EVIDENCE_FILE, evidence.toPNG());

  const result = await reviewCharacterStage({
    criticSettings,
    stage: 'back_full_body',
    characterSpec: {
      name: '人物背面全身透明资产',
      appearance: '批准正面图是服装长度和体型的唯一视觉基准：黑色无腰带长外套的下摆位于大腿中下部、膝盖上方；深色直筒裤和黑色厚底作战靴保持一致。正面外套是敞开的，中央从裤腰开始露出的裤腿不是外套下摆位置；长度必须用正面左右外套侧片的最低端与背面连续下摆比较。背面应为简洁、无收腰、无燕尾、无腰带的连续直筒轮廓；正面开襟、口袋、裤腰带和鞋带在严格背面允许自然遮挡。不得因为前襟开口造成的中央裤腿可见长度而误判背面外套变长。',
      identityRules: [
        '背面不得出现面部，必须保留相同黑色凌乱碎发的后脑轮廓',
        '按人物头高归一化后比较身高、头身比和肩宽；保持与批准正面一致的偏瘦成年男性体型',
        '背面合理的中心缝或轻微肩部结构线不等于换装；只有明显腰带、风衣挡片、燕尾或按外侧衣片端点归一化后仍明显不同的外套长度才算服装结构失败'
      ],
      poseRequirement: '严格180度背面全身正交视图，头部和躯干均背向镜头，双肩水平，双臂自然下垂，头顶与完整靴底均在画布内。',
      alphaVerification: backRgba.verification
    },
    images: [{
      label: 'single_mosaic_subject_bbox_normalized_LEFT_approved_front_CENTER_final_back_RIGHT_back_alpha_mask_equal_head_to_foot_height',
      detail: 'low',
      dataUrl: imageDataUrl(evidence, 900)
    }],
    localMetricOverrides: [alphaMetric]
  });

  const accepted = gateAccepted(result, 'back_full_body');
  const report = {
    generatedAt: new Date().toISOString(),
    candidate: back.path,
    assetSha256: back.sha256,
    reference: front.path,
    referenceSha256: front.sha256,
    evidenceFile: EVIDENCE_FILE,
    alphaVerification: backRgba.verification,
    accepted,
    result
  };
  await fs.writeFile(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8');
  logEvent('character.stage3.back_final_reviewed', report);
  console.log(JSON.stringify({
    report: REPORT_FILE,
    score: result.stageScore,
    accepted,
    metrics: result.metrics.map((item) => [item.key, item.score]),
    failures: result.hardFailures.map((item) => item.code),
    assetSha256: back.sha256
  }, null, 2));
}

app.whenReady().then(main).then(() => app.quit()).catch((error) => {
  console.error(error.stack || error.message);
  app.exit(1);
});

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

app.setPath('userData', path.join(process.env.APPDATA, 'desktop-agent'));

const DEFAULT_ASSETS = Object.freeze({
  front: 'E:\\ComfyUI\\input\\character_front_full_body_approved_v1.png',
  side: 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop\\character_side_stage3_final.png',
  back: 'E:\\ComfyUI\\output\\DesktopAgent\\Photoshop\\character_back_stage3_final.png'
});
const REPORT_FILE = path.join(process.cwd(), 'logs', 'character-stage3-joint-review.json');
const EVIDENCE_FILE = path.join(process.cwd(), 'logs', 'character-stage3-joint-evidence.png');

async function main() {
  const paths = {
    front: process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ASSETS.front,
    side: process.argv[3] ? path.resolve(process.argv[3]) : DEFAULT_ASSETS.side,
    back: process.argv[4] ? path.resolve(process.argv[4]) : DEFAULT_ASSETS.back
  };
  const [criticSettings, front, side, back] = await Promise.all([
    loadCriticSettings(app.getPath('userData')),
    readPngAsset(paths.front, 'Approved front asset'),
    readPngAsset(paths.side, 'Approved side asset'),
    readPngAsset(paths.back, 'Approved back asset')
  ]);
  const assets = { front, side, back };
  const rgba = Object.fromEntries(
    Object.entries(assets).map(([view, asset]) => [view, scanRgba(asset.image)])
  );
  const hemMeasurements = Object.fromEntries(
    Object.entries(assets).map(([view, asset]) => [
      view,
      measureOuterCoatHem(asset.image, rgba[view].verification)
    ])
  );
  const normalizedHems = Object.fromEntries(
    Object.entries(hemMeasurements).map(([view, measurement]) => [view, measurement.normalizedY])
  );
  const hemSpread = Math.max(...Object.values(normalizedHems)) - Math.min(...Object.values(normalizedHems));
  const fullBodyEvidence = horizontalStrip([
    cropToForeground(rgba.front.checkerboard, rgba.front.verification, 18),
    cropToForeground(rgba.side.checkerboard, rgba.side.verification, 18),
    cropToForeground(rgba.back.checkerboard, rgba.back.verification, 18)
  ], 420);
  const headEvidence = horizontalStrip([
    cropHeadAndCollar(rgba.front.checkerboard, rgba.front.verification),
    cropHeadAndCollar(rgba.side.checkerboard, rgba.side.verification),
    cropHeadAndCollar(rgba.back.checkerboard, rgba.back.verification)
  ], 180);
  const evidence = verticalStack([fullBodyEvidence, headEvidence], 6);
  await fs.mkdir(path.dirname(REPORT_FILE), { recursive: true });
  await fs.writeFile(EVIDENCE_FILE, evidence.toPNG());

  const result = await reviewCharacterStage({
    criticSettings,
    stage: 'turnaround_joint',
    characterSpec: {
      name: '人物正侧背三视图联合资产',
      appearance: '同一成年男性角色、同一写实漫剧制作风格。批准正面是长度与体型的视觉基准：三视图均为黑色凌乱碎发、偏瘦体型、黑色无腰带长外套（实际下摆在大腿中下部、膝上）、带大腿侧贴袋/缝线的深色直筒工装裤和黑色厚底作战靴。正面与侧面可见的工装裤大腿贴袋属于同一结构；严格背面中贴袋可被连续后衣片和透视遮挡，不得误判为裤装换款。正面外套敞开，必须用左右外套侧片最低端比较侧面和背面下摆；中央露出的裤腿不能作为外套长度测量点。各视角中被身体或外套自然遮挡的细节不得误判为缺失。',
      identityRules: [
        '三视图必须保持同一身高、头身比、肩宽、四肢粗细和成年男性年龄感',
        '发色、发长、分层纹理、后脑体积及服装结构必须跨视角连续；背面无需复制正面的额前刘海，只需保持相容的凌乱冠部与后脑层次',
        '证据已按Alpha前景框统一头顶至靴底高度。外套长度比较正面左右侧片、侧面最低点与背面连续下摆；归一化垂直差不超过人物高度5%不得判为长度硬失败',
        '严格背面只能看到翻领的后领/颈部横带，正面两侧翻领被躯干遮挡是正常透视，不得因此判为换装'
      ],
      poseRequirement: '从左到右依次为批准正面、严格90度右侧面、严格180度背面；三者均为完整头顶至靴底的中性站姿。',
      localGeometryVerification: {
        coatHemNormalizedY: normalizedHems,
        maxSpread: hemSpread,
        allowedSpread: 0.05,
        passed: hemSpread <= 0.05,
        method: hemMeasurements.front.method,
        rule: '本机逐像素Alpha外轮廓测量只裁决下摆高度；颜色、材质和结构仍由视觉批判。'
      }
    },
    images: [{
      label: 'single_mosaic_TOP_subject_bbox_normalized_full_bodies_front_side_back_BOTTOM_high_resolution_head_and_rear_collar_crops_same_order',
      detail: 'low',
      dataUrl: imageDataUrl(evidence, 720, 78)
    }]
  });

  const assetHashes = Object.fromEntries(
    Object.entries(assets).map(([view, asset]) => [view, asset.sha256])
  );
  const accepted = gateAccepted(result, 'turnaround_joint');
  const report = {
    generatedAt: new Date().toISOString(),
    candidates: Object.fromEntries(Object.entries(assets).map(([view, asset]) => [view, asset.path])),
    assetHashes,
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
  await fs.writeFile(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8');
  logEvent('character.stage3.turnaround_joint_reviewed', report);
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

const { app, nativeImage, safeStorage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reviewCharacterStage } = require('../src/agent/character-stage-quality');
const { logEvent } = require('../src/system-log');

app.setPath('userData', path.join(process.env.APPDATA, 'desktop-agent'));

function imageData(file, width) {
  const image = nativeImage.createFromPath(file).resize({ width, quality: 'best' });
  return `data:image/png;base64,${image.toPNG().toString('base64')}`;
}

function cropData(file, width) {
  const image = nativeImage.createFromPath(file);
  const size = image.getSize();
  const cropSize = Math.max(1, Math.round(Math.min(size.width, size.height) * 0.32));
  const crop = image.crop({
    x: Math.max(0, Math.round((size.width - cropSize) / 2)),
    y: Math.max(0, Math.round(size.height * 0.03)),
    width: cropSize,
    height: cropSize
  }).resize({ width, quality: 'best' });
  return `data:image/png;base64,${crop.toPNG().toString('base64')}`;
}

async function main() {
  const candidate = process.argv[2] ? path.resolve(process.argv[2]) : '';
  const identity = process.argv[3] ? path.resolve(process.argv[3]) : '';
  if (!candidate || !identity) {
    throw new Error('Usage: electron scripts/character-review-front.js <candidate.png> <approved-identity.png>');
  }

  const saved = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  const profile = saved.apiProfiles.find((item) => item.id === saved.agentBindings.critic);
  const criticSettings = {
    ...profile,
    apiKey: safeStorage.decryptString(Buffer.from(profile.encryptedApiKey, 'base64'))
  };
  const result = await reviewCharacterStage({
    criticSettings,
    stage: 'front_full_body',
    characterSpec: {
      name: '批准人物正面全身透明资产',
      appearance: '人物外观、服饰和材质必须与批准身份基准及当前项目的冻结规格一致。',
      identityRules: ['必须与批准身份基准为同一人物'],
      poseRequirement: '头顶到双脚完整、正面自然站立、无裁切'
    },
    images: [
      { label: 'approved_frontal_identity_master', dataUrl: imageData(identity, 512) },
      { label: 'front_full_body_candidate', dataUrl: imageData(candidate, 512) },
      { label: 'identity_detail_of_candidate', dataUrl: cropData(candidate, 512) }
    ]
  });
  const report = { candidate, approvedIdentity: identity, result };
  const reportFile = path.join(process.cwd(), 'logs', 'character-stage2-final-review.json');
  await fs.mkdir(path.dirname(reportFile), { recursive: true });
  await fs.writeFile(reportFile, JSON.stringify(report, null, 2));
  logEvent('character.stage2.final_reviewed', report);
  console.log(JSON.stringify({
    score: result.stageScore,
    passed: result.passed,
    metrics: result.metrics.map((item) => [item.key, item.score]),
    failures: result.hardFailures.map((item) => item.code)
  }, null, 2));
}

app.whenReady()
  .then(main)
  .then(() => app.quit())
  .catch((error) => {
    console.error(error.stack || error.message);
    app.exit(1);
  });

const { app, nativeImage, safeStorage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { reviewCharacterStage } = require('../src/agent/character-stage-quality');

app.setPath('userData', path.join(process.env.APPDATA, 'desktop-agent'));

function data(file, width) {
  const image = nativeImage.createFromPath(file).resize({ width, quality: 'best' });
  return `data:image/jpeg;base64,${image.toJPEG(94).toString('base64')}`;
}

function comparisonData(leftFile, rightFile, height) {
  const left = nativeImage.createFromPath(leftFile).resize({ height, quality: 'best' });
  const right = nativeImage.createFromPath(rightFile).resize({ height, quality: 'best' });
  const leftSize = left.getSize();
  const rightSize = right.getSize();
  const width = leftSize.width + rightSize.width;
  const output = Buffer.alloc(width * height * 4);
  const leftBitmap = left.toBitmap();
  const rightBitmap = right.toBitmap();
  for (let y = 0; y < height; y += 1) {
    leftBitmap.copy(output, y * width * 4, y * leftSize.width * 4, (y + 1) * leftSize.width * 4);
    rightBitmap.copy(output, (y * width + leftSize.width) * 4, y * rightSize.width * 4, (y + 1) * rightSize.width * 4);
  }
  const image = nativeImage.createFromBitmap(output, { width, height });
  return `data:image/jpeg;base64,${image.toJPEG(88).toString('base64')}`;
}

async function main() {
  const round = Number(process.argv[2] || 6);
  const candidateNumber = Number(process.argv[3] || 1);
  const explicitCandidate = process.argv[4] ? path.resolve(process.argv[4]) : '';
  const saved = JSON.parse(await fs.readFile(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  const profile = saved.apiProfiles.find((item) => item.id === saved.agentBindings.critic);
  const criticSettings = {
    ...profile,
    apiKey: safeStorage.decryptString(Buffer.from(profile.encryptedApiKey, 'base64'))
  };
  const candidate = explicitCandidate || `E:\\ComfyUI\\output\\DesktopAgent\\character_stage3_back_round${round}_candidate${candidateNumber}_00001_.png`;
  const result = await reviewCharacterStage({
    criticSettings,
    stage: 'back_preflight',
    characterSpec: {
      name: '人物背面全身候选',
      appearance: '与批准正面相同的黑色无腰带及膝长外套、黑色高领内搭、深色直筒工装裤、黑色系带厚底作战靴；背面应为简洁无收腰直筒轮廓和纵向中缝，不得变成西装、燕尾服或系腰带风衣；侧袋和鞋带属于正侧面细节，在严格背面可被长外套和鞋后跟合理遮挡',
      identityRules: [
        '背面不得出现脸',
        '以黑色碎发后脑轮廓、头身比、身高、肩宽和偏瘦成年男性体型保持身份'
      ],
      poseRequirement: '严格180度背面全身正交视图，头部和躯干均正对远离镜头方向，双肩水平，头顶和鞋底完整'
    },
    images: [{
      label: `comparison_LEFT_approved_front_RIGHT_raw_back_candidate_${candidateNumber}`,
      detail: 'low',
      dataUrl: comparisonData('E:\\ComfyUI\\input\\character_front_full_body_approved_v1.png', candidate, 512)
    }]
  });
  const report = { candidateNumber, candidate, result };
  await fs.writeFile(
    path.join(process.cwd(), 'logs', `character-stage3-back-preflight-round${round}-${candidateNumber}.json`),
    JSON.stringify(report, null, 2)
  );
  console.log(JSON.stringify({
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

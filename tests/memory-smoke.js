const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MemoryCipher } = require('../src/memory/crypto');
const { MemoryStore } = require('../src/memory/store');
const { MemoryService, classifyImportantChange } = require('../src/memory/service');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-agent-memory-'));
const dbPath = path.join(tempRoot, 'memory.sqlite');
const cipher = new MemoryCipher(Buffer.alloc(32, 7));
const store = new MemoryStore({ dbPath, cipher });
const service = new MemoryService({ store, projectKey: 'test', projectName: '测试项目' });

function script(text, title = '天') {
  return {
    text,
    size: Buffer.byteLength(text),
    extension: '.txt',
    name: `${title}.txt`,
    title,
    characters: text.length,
    lines: text.split('\n').length,
    estimatedChunks: 1,
    preview: text.slice(0, 1200)
  };
}

try {
  const firstScript = script('第一幕\n林墨站在旧车站，手中拿着黄铜怀表。');
  const first = service.archiveScreenplay({
    script: firstScript,
    filePath: path.join(tempRoot, '天.txt')
  });
  assert.equal(first.importKind, 'new_screenplay');

  const exact = service.archiveScreenplay({
    script: firstScript,
    filePath: path.join(tempRoot, '复制的天.txt')
  });
  assert.equal(exact.scriptRootId, first.scriptRootId);
  assert.equal(exact.revisionId, first.revisionId);
  assert.equal(exact.importKind, 'existing_revision');

  const revisedScript = script('第一幕\n林墨站在旧车站，手中拿着磨损严重的黄铜怀表。');
  const revised = service.archiveScreenplay({
    script: revisedScript,
    filePath: path.join(tempRoot, '天.txt')
  });
  assert.equal(revised.scriptRootId, first.scriptRootId);
  assert.notEqual(revised.revisionId, first.revisionId);
  assert.equal(revised.revisionNumber, 2);

  const unrelated = script('完全不同的同名剧本，发生在未来城市。');
  const ambiguous = service.inspectScreenplay({
    script: unrelated,
    filePath: path.join(tempRoot, 'other', '天.txt')
  });
  assert.equal(ambiguous.status, 'ambiguous');
  assert.throws(() => service.archiveScreenplay({
    script: unrelated,
    filePath: path.join(tempRoot, 'other', '天.txt')
  }), /MEMORY_SCREENPLAY_RESOLUTION_REQUIRED/);
  const separate = service.archiveScreenplay({
    script: unrelated,
    filePath: path.join(tempRoot, 'other', '天.txt'),
    forceNew: true
  });
  assert.notEqual(separate.scriptRootId, first.scriptRootId);

  const scriptContext = {
    ...revisedScript,
    scriptRootId: revised.scriptRootId,
    revisionId: revised.revisionId,
    contentHash: revised.contentHash
  };
  const run = service.startRun({
    script: scriptContext,
    requestId: 'request-memory-test',
    runType: 'analysis',
    styleBrief: '仿真人电影写实风格'
  });
  const result = service.assignStableIdentity({
    script: scriptContext,
    runId: run.run_id,
    result: {
      generatedAt: new Date().toISOString(),
      styleBrief: '仿真人电影写实风格',
      styleBible: {
        styleName: '仿真人电影写实',
        medium: 'photorealistic cinema',
        eraAndCulture: '现代中国',
        colorPalette: ['旧黄铜', '冷灰', '暗绿'],
        lightingRules: ['自然侧光', '低饱和'],
        lensAndComposition: ['电影镜头', '真实透视'],
        textureAndRendering: ['真实皮肤', '真实金属'],
        continuityRules: ['角色一致', '材质一致', '光影一致'],
        globalNegativePrompt: 'anime, illustration, cartoon'
      },
      metadata: { chunkCount: 1 },
      characterAgent: {
        characters: [{
          name: '林墨',
          canonicalDescription: '青年男性',
          appearancePrompt: '黑色短发',
          wardrobePrompt: '深色长外套',
          personalityPerformancePrompt: '克制',
          consistencyAnchors: ['同一张脸'],
          negativePrompt: 'anime',
          comfyPrompt: { positivePrompt: 'photorealistic adult man', negativePrompt: 'anime' },
          sourceRefs: [{ chunkIndex: 0, quote: '林墨站在旧车站' }]
        }]
      },
      sceneAgent: { scenes: [] },
      propAgent: {
        props: [{
          name: '黄铜怀表',
          significance: '关键线索',
          designPrompt: '旧黄铜怀表',
          materialAndCondition: '磨损黄铜',
          usagePrompt: '手持查看',
          continuityRules: ['磨损一致'],
          geometryClass: 'planar_round',
          negativePrompt: 'anime',
          comfyPrompt: { positivePrompt: 'photorealistic antique brass pocket watch', negativePrompt: 'anime' },
          sourceRefs: [{ chunkIndex: 0, quote: '黄铜怀表' }]
        }]
      }
    }
  });
  assert.match(result.characterAgent.characters[0].entityId, /^entity_/);
  assert.equal(result.characterAgent.characters[0].sourceRefs[0].revisionId, revised.revisionId);
  assert.equal(result.memory.scriptRootId, revised.scriptRootId);

  service.recordRunResult({
    script: scriptContext,
    runId: run.run_id,
    result,
    runType: 'analysis'
  });
  const memory = service.memoryForAgent({
    scriptRootId: revised.scriptRootId,
    agent: 'director',
    query: '黄铜怀表进度'
  });
  assert.match(memory.text, /黄铜怀表/);
  assert.match(memory.text, /hash=[a-f0-9]{64}/);

  assert.equal(classifyImportantChange('目前怀表为什么不合格？'), null);
  assert.equal(classifyImportantChange('道具风格必须改成仿真人写实，禁止动漫风格。').category, 'style');
  service.rememberImportantChange({
    script: scriptContext,
    sessionId: 'session-a',
    text: '道具风格必须改成仿真人写实，禁止动漫风格。'
  });
  const withShortTerm = service.memoryForAgent({
    scriptRootId: revised.scriptRootId,
    agent: 'director',
    query: '最近改动'
  });
  assert.match(withShortTerm.text, /近期重要改动/);

  const list = service.listScreenplays();
  assert.equal(list.screenplays.length, 2);
  const detail = service.screenplayDetail(first.scriptRootId);
  assert.equal(detail.revisions.length, 2);
  assert.ok(detail.runs.length >= 1);
  assert.ok(detail.summaries.length >= 3);

  const interruptedScript = { ...scriptContext, contextSessionId: '11111111-1111-4111-8111-111111111111' };
  const interrupted = service.startRun({
    script: interruptedScript,
    requestId: 'request-memory-interrupted',
    runType: 'analysis',
    styleBrief: '仿真人写实'
  });
  service.recordProgress({
    script: interruptedScript,
    runId: interrupted.run_id,
    progress: { stage: 'chunk_analysis', status: 'running', percent: 42, message: '正在分析切片' }
  });
  store.recoverInterruptedRuns();
  const operation = service.listOperations().find((item) => item.runId === interrupted.run_id);
  assert.equal(operation.status, 'interrupted');
  assert.equal(operation.resumable, true);
  assert.equal(operation.lastCheckpoint.stage, 'chunk_analysis');
  const resume = service.resumeDescriptor(interrupted.run_id);
  assert.equal(resume.canAutoResume, true);
  assert.equal(resume.script.text, revisedScript.text);
  assert.equal(resume.script.contextSessionId, interruptedScript.contextSessionId);

  const generationRiskRun = service.startRun({
    script: interruptedScript,
    requestId: 'request-generation-risk',
    runType: 'analysis',
    styleBrief: '仿真人写实'
  });
  service.recordProgress({
    script: interruptedScript,
    runId: generationRiskRun.run_id,
    progress: { stage: 'comfy', status: 'running', percent: 91, message: '正在生成图片' }
  });
  store.recoverInterruptedRuns();
  const generationRiskOperation = service.listOperations()
    .find((item) => item.runId === generationRiskRun.run_id);
  assert.equal(generationRiskOperation.resumable, false);
  assert.equal(generationRiskOperation.resumeMode, 'generation_review_required');
  const generationRiskResume = service.resumeDescriptor(generationRiskRun.run_id);
  assert.equal(generationRiskResume.canAutoResume, false);
  assert.equal(generationRiskResume.resumeMode, 'generation_review_required');

  store.close();
  const rawDatabase = fs.readFileSync(dbPath);
  assert.equal(rawDatabase.includes(Buffer.from('林墨站在旧车站')), false);
  assert.equal(rawDatabase.includes(Buffer.from('photorealistic antique brass pocket watch')), false);
  console.log('memory smoke test passed');
} finally {
  try {
    store.close();
  } catch {}
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

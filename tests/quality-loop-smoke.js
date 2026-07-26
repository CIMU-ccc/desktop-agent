const http = require('node:http');
const assert = require('node:assert/strict');
const { reviewQualityRound, finalizeQualityReview } = require('../src/agent/quality-loop');
const { reviseFailedTasks } = require('../src/agent/script-workflow');

const sourceRefs = [{ chunkIndex: 0, quote: '测试来源' }];
const plan = {
  checkpoint: 'cinematicXL.safetensors', width: 768, height: 1024,
  steps: 28, cfg: 6, samplerName: 'dpmpp_2m_sde', scheduler: 'karras', seed: 42
};
const comfyPrompts = {
  character: { positivePrompt: 'cinematic character turnaround sheet of a fully clothed adult woman wearing a dark coat', negativePrompt: 'nsfw, nude, lingerie, low quality', layoutPrompt: 'full body front side and back views in three orthographic panels', consistencyPrompt: 'same face hair body clothing and colors across all views', parameterRationale: '角色三视图横幅。' },
  scene: { positivePrompt: 'cinematic panoramic environment overview of a rusty secret railway station at sunset', negativePrompt: 'nsfw, nude, studio portrait, low quality', layoutPrompt: 'wide establishing shot with complete foreground middle ground and background', consistencyPrompt: 'same station geography landmarks light direction and muted palette', parameterRationale: '场景全景横幅。' },
  prop: { positivePrompt: 'object turnaround sheet of a single worn brass pocket watch, no people', negativePrompt: 'person, face, body, nsfw, nude, low quality', layoutPrompt: 'front side and back views in three orthographic panels', consistencyPrompt: 'same proportions brass oxidation scratches and chain design', parameterRationale: '道具三视图横幅。' }
};

function resultFixture() {
  const generation = (filename, type) => ({
    status: 'done', attempt: 1, promptId: filename, queueNumber: 1,
    workflowProfile: `${type}_test`, consistencyMethod: type === 'scene' ? 'style_bible' : 'ip_adapter_reference',
    parameters: { ...plan, checkpointFamily: 'SDXL' },
    images: ({
      character: ['hero', 'front', 'side', 'back'],
      scene: ['panorama'],
      prop: ['front', 'side', 'back']
    }[type]).map((view) => ({ filename: `${view}-${filename}`, subfolder: '', type: 'output', view }))
  });
  return {
    version: 1, scriptTitle: '隔离测试', styleBrief: '统一的低饱和写实电影感', generatedAt: new Date().toISOString(),
    metadata: { chunkCount: 1, characterFactCount: 1, sceneFactCount: 1, propFactCount: 1 },
    characterAgent: { agentSummary: '角色', characters: [{
      name: '林夏', canonicalDescription: '主角', appearancePrompt: '短发女性', wardrobePrompt: '深色风衣',
      personalityPerformancePrompt: '谨慎', consistencyAnchors: [], negativePrompt: '夸张妆容',
      generationPlan: plan, comfyPrompt: comfyPrompts.character, generation: generation('character.png', 'character'), sourceRefs
    }] },
    sceneAgent: { agentSummary: '场景', scenes: [{
      sceneId: 'S1', heading: '秘密车站', storyFunction: '线索', environmentPrompt: '锈蚀站台',
      lightingPrompt: '黄昏逆光', compositionPrompt: '宽银幕', continuityAnchors: [], negativePrompt: '现代广告',
      generationPlan: plan, comfyPrompt: comfyPrompts.scene, generation: generation('scene.png', 'scene'), sourceRefs
    }] },
    propAgent: { agentSummary: '道具', props: [{
      name: '独特怀表', significance: '线索', designPrompt: '黄铜怀表', materialAndCondition: '氧化',
      usagePrompt: '握紧', continuityRules: [], negativePrompt: '崭新镜面',
      geometryClass: 'planar_round',
      generationPlan: plan, comfyPrompt: comfyPrompts.prop, generation: generation('prop.png', 'prop'), sourceRefs
    }] }
  };
}

function completion(toolName, args) {
  return {
    id: `mock-${Date.now()}`, object: 'chat.completion', created: 1, model: 'vision-critic',
    choices: [{ index: 0, message: {
      role: 'assistant', content: null,
      tool_calls: [{ id: `call-${Math.random()}`, type: 'function', function: { name: toolName, arguments: JSON.stringify(args) } }]
    }, finish_reason: 'tool_calls' }]
  };
}

function payloadFor(text, model = '') {
  if (text.includes('只评价三类图片')) {
    return {
      styleConsistencyScore: 99.4, sharedStyleEvidence: ['低饱和与自然光统一'],
      styleConflicts: [], sharedRevisionInstructions: [], confidence: 97
    };
  }
  if (text.includes('待核对提示词')) {
    if (model === 'all-pass-critic') {
      return {
        promptSimilarityScore: 99.7,
        styleConsistencyScore: 99.5,
        visualEvidence: ['所有必要视图与提示词均一致'],
        mismatches: [], revisionInstructions: [],
        rootCause: 'mixed', workflowRecommendations: [], confidence: 99
      };
    }
    if (model === 'category-pass-critic') {
      const character = text.includes('类别：character');
      return {
        promptSimilarityScore: character ? 98 : 86,
        styleConsistencyScore: character ? 98 : 86,
        visualEvidence: ['类别阈值边界测试'],
        mismatches: character ? ['人物仍未达到99'] : [],
        revisionInstructions: character ? ['继续提高人物一致性'] : [],
        rootCause: 'mixed', workflowRecommendations: [], confidence: 98
      };
    }
    const character = text.includes('类别：character');
    return {
      promptSimilarityScore: character ? 99.6 : 84,
      styleConsistencyScore: character ? 99.4 : 84,
      visualEvidence: ['主体可见'],
      mismatches: character ? [] : ['关键细节不足'],
      revisionInstructions: character ? [] : ['强化关键细节并保持总控风格'],
      confidence: 96
    };
  }
  if (text.includes('只负责重新分析原因')) {
    return {
      analysis: '场景与道具细节不足，需要分别返工。',
      sharedStyleCorrection: ['保持低饱和写实电影感'],
      characterTasks: [],
      sceneTasks: [{ taskId: 'scene:0:S1', instructions: ['强化站台锈蚀细节'] }],
      propTasks: [{ taskId: 'prop:0:独特怀表', instructions: ['强化表盖划痕'] }]
    };
  }
  if (text.includes('场景视觉提示词 Agent')) {
    return { agentSummary: '场景已独立重做', scenes: [{
      sceneId: 'S1', heading: '秘密车站', storyFunction: '线索', environmentPrompt: '强化锈蚀细节的秘密车站',
      lightingPrompt: '低饱和黄昏逆光', compositionPrompt: '宽银幕', continuityAnchors: ['锈蚀站牌'],
      negativePrompt: '现代广告', generationPlan: plan, comfyPrompt: comfyPrompts.scene, sourceRefs
    }] };
  }
  return { agentSummary: '道具已独立重做', props: [{
    name: '独特怀表', significance: '线索', designPrompt: '带明确表盖划痕的黄铜怀表',
    materialAndCondition: '氧化', usagePrompt: '握紧', continuityRules: ['划痕方向固定'],
    negativePrompt: '崭新镜面', geometryClass: 'planar_round',
    generationPlan: plan, comfyPrompt: comfyPrompts.prop, sourceRefs
  }] };
}

async function main() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const request = JSON.parse(body);
      if (request.model === 'blocked-critic' || request.model === 'timeout-critic') {
        const status = request.model === 'blocked-critic' ? 403 : 524;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: status === 403 ? '无权访问测试分组' : 'upstream gateway timeout', type: 'new_api_error' } }));
        return;
      }
      const text = JSON.stringify(request.messages);
      received.push(text);
      const toolName = request.tools?.[0]?.function?.name;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(completion(toolName, payloadFor(text, request.model))));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const settings = {
    apiKey: 'test', apiBaseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    model: 'vision-critic', temperature: 0, systemPrompt: 'test'
  };
  try {
    const result = resultFixture();
    const round = await reviewQualityRound({
      criticSettings: settings,
      result,
      pendingTaskIds: ['character:0:林夏', 'scene:0:S1', 'prop:0:独特怀表'],
      loadImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
      attempt: 1,
      signal: new AbortController().signal,
      onProgress: () => {}
    });
    const character = round.reviews.find((review) => review.category === 'character');
    const scene = round.reviews.find((review) => review.category === 'scene');
    const prop = round.reviews.find((review) => review.category === 'prop');
    assert.equal(character.passed, true);
    assert.equal(scene.passed, false);
    assert.equal(prop.passed, false);
    assert.equal(character.threshold, 99);
    assert.equal(scene.threshold, 85);
    assert.equal(prop.threshold, 85);

    await reviseFailedTasks({
      agentSettings: { director: settings, character: settings, scene: settings, prop: settings },
      result,
      failedReviews: [scene, prop],
      comfyInventory: { checkpoints: ['cinematicXL.safetensors'], samplers: ['dpmpp_2m_sde'], schedulers: ['karras'] },
      promptControl: {
        preferTemplates: true,
        templates: { character: 'CHARACTER_TEMPLATE_ONLY', scene: 'SCENE_TEMPLATE_ONLY', prop: 'PROP_TEMPLATE_ONLY' }
      },
      attempt: 2,
      signal: new AbortController().signal,
      onProgress: () => {}
    });
    assert.match(result.sceneAgent.scenes[0].environmentPrompt, /强化锈蚀/);
    assert.match(result.propAgent.props[0].designPrompt, /明确表盖划痕/);
    const sceneRetry = received.find((text) => text.includes('scene_quality_retry_2') || text.includes('场景视觉提示词 Agent'));
    const propRetry = received.find((text) => text.includes('prop_quality_retry_2') || (text.includes('关键道具视觉提示词 Agent') && text.includes('质量退回任务')));
    assert.ok(sceneRetry, 'scene retry request was not issued');
    assert.ok(propRetry, 'prop retry request was not issued');
    assert.doesNotMatch(sceneRetry, /独特怀表/, 'scene Agent received prop task data');
    assert.doesNotMatch(propRetry, /秘密车站/, 'prop Agent received scene task data');
    assert.match(sceneRetry, /SCENE_TEMPLATE_ONLY/);
    assert.doesNotMatch(sceneRetry, /PROP_TEMPLATE_ONLY/);
    assert.match(propRetry, /PROP_TEMPLATE_ONLY/);
    assert.doesNotMatch(propRetry, /SCENE_TEMPLATE_ONLY/);

    await assert.rejects(
      reviewQualityRound({
        criticSettings: { ...settings, model: 'blocked-critic' },
        result: resultFixture(),
        pendingTaskIds: ['character:0:林夏'],
        loadImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
        attempt: 1,
        signal: new AbortController().signal,
        onProgress: () => {}
      }),
      (error) => error.code === 'CRITIC_UNAVAILABLE' && /未把资产误判为失败/.test(error.message)
    );
    await assert.rejects(
      reviewQualityRound({
        criticSettings: { ...settings, model: 'timeout-critic' },
        result: resultFixture(),
        pendingTaskIds: ['scene:0:S1'],
        loadImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
        attempt: 1,
        signal: new AbortController().signal,
        onProgress: () => {}
      }),
      (error) => error.code === 'CRITIC_UNAVAILABLE' && /未把资产误判为失败/.test(error.message)
    );

    const allPassRound = await reviewQualityRound({
      criticSettings: { ...settings, model: 'all-pass-critic' },
      result: resultFixture(),
      pendingTaskIds: ['character:0:林夏', 'scene:0:S1', 'prop:0:独特怀表'],
      loadImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
      attempt: 1,
      signal: new AbortController().signal,
      onProgress: () => {}
    });
    assert.ok(allPassRound.reviews.every((review) => review.passed));

    const categoryPassRound = await reviewQualityRound({
      criticSettings: { ...settings, model: 'category-pass-critic' },
      result: resultFixture(),
      pendingTaskIds: ['character:0:林夏', 'scene:0:S1', 'prop:0:独特怀表'],
      loadImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
      attempt: 1,
      signal: new AbortController().signal,
      onProgress: () => {}
    });
    const categoryCharacter = categoryPassRound.reviews.find((review) => review.category === 'character');
    const categoryScene = categoryPassRound.reviews.find((review) => review.category === 'scene');
    const categoryProp = categoryPassRound.reviews.find((review) => review.category === 'prop');
    assert.equal(categoryCharacter.passed, false, 'character must still require 99');
    assert.equal(categoryScene.passed, true, 'scene should pass at 85');
    assert.equal(categoryProp.passed, true, 'prop should pass at 85');

    const records = new Map([
      [character.taskId, character],
      [scene.taskId, { ...scene, attempt: 3 }],
      [prop.taskId, { ...prop, attempt: 3 }]
    ]);
    const final = finalizeQualityReview(records, 3);
    assert.equal(final.passed.length, 1);
    assert.equal(final.failed.length, 2);
    assert.deepEqual(final.thresholds, { character: 99, scene: 85, prop: 85 });
    assert.ok(final.failed.every((item) => item.status === 'manual_takeover' && item.attempts === 3));
    console.log('QUALITY_ISOLATION_RETRY_GATE_OK', {
      passed: final.passed.length,
      manualTakeover: final.failed.length,
      allPassGate: allPassRound.reviews.filter((review) => review.passed).length,
      isolatedScene: !sceneRetry.includes('独特怀表'),
      isolatedProp: !propRetry.includes('秘密车站')
    });
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

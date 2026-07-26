const http = require('node:http');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { analyzeScreenplay, consultVisualStyle } = require('../src/agent/script-workflow');
const { invokeStructuredAgent, parseJsonObject } = require('../src/agent/structured');
const { streamAgentResponse } = require('../src/agent/stream');
const { splitScreenplay } = require('../src/script/chunker');

const sourceRefs = [{ chunkIndex: 0, quote: '林夏握紧旧怀表，站在废弃车站。' }];

function structuredPayload(requestText) {
  if (requestText.includes('唯一允许串联的信息') || requestText.includes('风格圣经')) {
    return {
      styleName: '低饱和写实电影感', medium: 'photorealistic cinema', eraAndCulture: '近未来东亚城市',
      colorPalette: ['灰蓝', '锈褐', '低饱和暖黄'],
      lightingRules: ['自然逆光', '柔和阴影'],
      lensAndComposition: ['宽银幕', '克制中远景'],
      textureAndRendering: ['真实材质', '细腻胶片颗粒'],
      continuityRules: ['色板统一', '光源方向统一', '材质尺度统一'],
      globalNegativePrompt: 'nsfw, nude, oversaturated, inconsistent design'
    };
  }
  if (requestText.includes('影视美术总监')) {
    return {
      scriptUnderstanding: '近未来悬疑故事，核心是记忆与告别。',
      question: '你希望这个故事采用哪一种视觉方向？',
      options: [
        { id: 'cinematic', name: '写实电影感', description: '克制、真实、低饱和。', visualKeywords: ['低饱和', '自然光', '电影构图'] },
        { id: 'noir', name: '未来黑色电影', description: '高反差与潮湿霓虹。', visualKeywords: ['霓虹', '高反差', '雨夜'] },
        { id: 'watercolor', name: '诗意水彩', description: '柔和而富有记忆感。', visualKeywords: ['水彩', '柔光', '留白'] }
      ],
      recommendedId: 'cinematic',
      customStyleHint: '也可以描述自定义的色彩、镜头和年代质感。'
    };
  }
  if (requestText.includes('影视视觉开发团队的总控')) {
    return {
      chunkIndex: 0,
      summary: '林夏在废弃车站查看旧怀表。',
      characters: [{
        name: '林夏', aliases: [], narrativeRole: '主角', personalityFacts: ['谨慎'],
        appearanceFacts: ['二十多岁'], wardrobeFacts: ['深色风衣'], performanceFacts: ['握紧怀表'],
        relationships: [], continuityChanges: [], sourceRefs
      }],
      scenes: [{
        sceneId: 'S1', heading: '外景 废弃车站 黄昏', location: '废弃车站', timeOfDay: '黄昏',
        interiorExterior: '外景', storyBeat: '主角寻找记忆线索', atmosphereFacts: ['寂静'],
        environmentFacts: ['锈蚀站台'], lightingFacts: ['夕阳逆光'], actions: ['查看怀表'],
        charactersPresent: ['林夏'], sourceRefs
      }],
      props: [{
        name: '旧怀表', category: '随身物件', appearanceFacts: ['磨损'], materialFacts: ['黄铜'],
        ownersOrUsers: ['林夏'], functions: ['提供记忆线索'], symbolicMeaning: '逝去的时间',
        relatedScenes: ['S1'], importance: 5, sourceRefs
      }]
    };
  }
  if (requestText.includes('角色视觉提示词 Agent')) {
    return {
      agentSummary: '角色提示词已完成。',
      characters: [{
        name: '林夏', canonicalDescription: '谨慎的年轻女性主角', appearancePrompt: '二十多岁女性，克制神情',
        wardrobePrompt: '深色旧风衣', personalityPerformancePrompt: '谨慎，双手握紧怀表',
        comfyPrompt: { positivePrompt: 'cinematic character turnaround sheet of a fully clothed adult woman in a dark vintage coat', negativePrompt: 'nsfw, nude, lingerie, suggestive pose, low quality', layoutPrompt: 'full body front view, side profile view and back view in three panels', consistencyPrompt: 'same face, short hair, body proportions, coat and colors in every view', parameterRationale: 'SD1.5 使用横向三视图与中等 CFG。' },
        consistencyAnchors: ['深色风衣', '旧怀表'], negativePrompt: '避免夸张笑容', sourceRefs
      }]
    };
  }
  if (requestText.includes('场景视觉提示词 Agent')) {
    return {
      agentSummary: '场景提示词已完成。',
      scenes: [{
        sceneId: 'S1', heading: '外景 废弃车站 黄昏', storyFunction: '寻找线索',
        environmentPrompt: '锈蚀的废弃站台', lightingPrompt: '低饱和夕阳逆光',
        compositionPrompt: '宽银幕远景，人物居中偏右', continuityAnchors: ['锈蚀站牌'],
        comfyPrompt: { positivePrompt: 'cinematic panoramic environment overview of a rusty abandoned railway platform at sunset', negativePrompt: 'nsfw, nude, portrait studio, bedroom, low quality', layoutPrompt: 'wide panoramic establishing shot with foreground middle ground background entrances and tracks', consistencyPrompt: 'same platform geography, rusty sign, sunset direction and muted palette', parameterRationale: '场景采用横向全景并降低人物权重。' },
        negativePrompt: '避免现代人群', sourceRefs
      }]
    };
  }
  return {
    agentSummary: '道具提示词已完成。',
    props: [{
      name: '旧怀表', significance: '连接记忆的关键线索', designPrompt: '磨损黄铜怀表，细密划痕',
      materialAndCondition: '氧化黄铜，边缘磨损', usagePrompt: '被林夏双手握紧',
      comfyPrompt: { positivePrompt: 'object turnaround sheet of a single worn brass pocket watch with fine scratches', negativePrompt: 'person, face, body, nsfw, nude, multiple objects, low quality', layoutPrompt: 'front view, side view and back view in three orthographic panels', consistencyPrompt: 'same brass proportions, scratches, oxidation and chain design in every view', parameterRationale: '道具使用横向三视图。' },
      continuityRules: ['表盖划痕保持一致'], negativePrompt: '避免崭新镜面材质', sourceRefs
    }]
  };
}

function completion(toolName, args) {
  return {
    id: `chatcmpl-${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: 'mock-structured-model',
    choices: [{
      index: 0,
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: `call-${Math.random().toString(16).slice(2)}`,
          type: 'function',
          function: { name: toolName, arguments: JSON.stringify(args) }
        }]
      },
      finish_reason: 'tool_calls'
    }]
  };
}

async function main() {
  assert.equal(splitScreenplay('外景：车站\n动作\n\n内景：房间\n对白', 10).length, 2);
  assert.deepEqual(parseJsonObject('{"a":1 "b":2}'), { a: 1, b: 2 });
  assert.deepEqual(parseJsonObject('```json\n{"a":1\n```'), { a: 1 });
  let requestCount = 0;
  const modelsSeen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requestCount += 1;
      const payload = JSON.parse(body);
      modelsSeen.push(payload.model);
      if (payload.model === 'mock-json-model') {
        if (payload.tools?.length) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'tool calling unsupported', type: 'invalid_request_error' } }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'json-fallback', object: 'chat.completion', created: 1, model: payload.model,
            choices: [{ index: 0, message: { role: 'assistant', content: '{"answer":"JSON fallback works" "extra":"repaired"}' }, finish_reason: 'stop' }]
          }));
        }
        return;
      }
      if (payload.model === 'mock-stream-fallback') {
        if (payload.stream) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'stream unsupported', type: 'invalid_request_error' } }));
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'stream-fallback', object: 'chat.completion', created: 1, model: payload.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'non-stream fallback works' }, finish_reason: 'stop' }]
          }));
        }
        return;
      }
      const requestText = JSON.stringify(payload.messages);
      const toolName = payload.tools?.[0]?.function?.name;
      assert.ok(toolName, 'Structured output tool was not supplied by LangChain');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(completion(toolName, structuredPayload(requestText))));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const settings = {
    apiKey: 'local-test-key', apiBaseUrl: `http://127.0.0.1:${port}/v1`,
    model: 'mock-structured-model', temperature: 0, systemPrompt: 'test'
  };
  const agentSettings = {
    director: { ...settings, model: 'mock-director-model' },
    character: { ...settings, model: 'mock-character-model' },
    scene: { ...settings, model: 'mock-scene-model' },
    prop: { ...settings, model: 'mock-prop-model' }
  };
  const script = {
    title: '怀表',
    text: '外景：废弃车站 黄昏\n林夏穿着深色风衣，握紧一枚磨损的黄铜怀表。'
  };

  try {
    const consultation = await consultVisualStyle({ settings: agentSettings.director, script, signal: new AbortController().signal });
    assert.equal(consultation.options.length, 3);
    const progress = [];
    const result = await analyzeScreenplay({
      agentSettings, script, styleBrief: '写实电影感，低饱和自然光',
      signal: new AbortController().signal,
      onProgress: (event) => progress.push(event)
    });
    assert.equal(result.characterAgent.characters[0].name, '林夏');
    assert.equal(result.sceneAgent.scenes[0].sceneId, 'S1');
    assert.equal(result.propAgent.props[0].name, '旧怀表');
    assert.equal(result.styleBible.styleName, '低饱和写实电影感');
    assert.equal(result.metadata.chunkCount, 1);
    assert.ok(progress.some((event) => event.stage === 'handoff'));
    assert.ok(progress.some((event) => event.stage === 'style_chain' && event.status === 'done'));
    assert.ok(progress.some((event) => event.stage === 'complete'));
    assert.equal(requestCount, 6);
    assert.equal(modelsSeen.filter((model) => model === 'mock-director-model').length, 3);
    assert.ok(modelsSeen.includes('mock-character-model'));
    assert.ok(modelsSeen.includes('mock-scene-model'));
    assert.ok(modelsSeen.includes('mock-prop-model'));
    const fallbackSchema = z.object({ answer: z.string() });
    const structuredFallback = await invokeStructuredAgent({
      settings: { ...settings, model: 'mock-json-model' },
      name: 'json_fallback_test', systemPrompt: 'Return structured data.',
      schema: fallbackSchema, input: 'test', signal: new AbortController().signal
    });
    assert.equal(structuredFallback.answer, 'JSON fallback works');
    let chatFallback = '';
    await streamAgentResponse({
      settings: { ...settings, model: 'mock-stream-fallback' },
      messages: [{ role: 'user', content: 'test' }], signal: new AbortController().signal,
      onToken: (token) => { chatFallback += token; }
    });
    assert.equal(chatFallback, 'non-stream fallback works');
    console.log('STRUCTURED_MULTI_AGENT_TEST_OK', {
      requests: requestCount,
      characters: result.characterAgent.characters.length,
      scenes: result.sceneAgent.scenes.length,
      props: result.propAgent.props.length,
      jsonFallback: structuredFallback.answer,
      chatFallback
    });
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

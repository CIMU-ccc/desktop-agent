const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');

async function run() {
  const sourceRefs = [{ chunkIndex: 0, quote: '测试来源' }];
  let mockResult;
  let projectAssetReads = 0;
  const conversations = new Map();
  let savedSettingsUpdate = null;
  let savedPromptControl = {
    preferTemplates: true,
    templates: {
      character: 'CHARACTER DEFAULT TEMPLATE',
      scene: 'SCENE DEFAULT TEMPLATE',
      prop: 'PROP DEFAULT TEMPLATE'
    }
  };
  ipcMain.handle('settings:get', () => ({
    systemPrompt: 'test',
    hasApiKey: true,
    apiProfiles: [{
      id: 'shared-api', name: '共享测试 API', apiBaseUrl: 'https://example.invalid/v1',
      model: 'structured-model', temperature: 0.2, hasApiKey: true
    }],
    agentBindings: {
      chat: 'shared-api', director: 'shared-api', character: 'shared-api',
      scene: 'shared-api', prop: 'shared-api', critic: 'shared-api'
    },
    scriptChunkConcurrency: 2,
    characterStage3: { viewMode: 'front_side_v1' },
    comfy: {
      enabled: true, baseUrl: 'http://127.0.0.1:8188', maxConcurrent: 3,
      timeoutMinutes: 20, hasApiKey: false, inventory: null
    },
    promptControl: savedPromptControl,
    workflowBindings: {},
    backend: { ready: true, api: 'FastAPI', baseUrl: 'http://127.0.0.1:54321' },
    workspace: { root: 'E:\\练手agent\\workspace', projects: 'E:\\练手agent\\workspace\\projects', testScreenplays: 'E:\\练手agent\\workspace\\tests\\screenplays', testRuns: 'E:\\练手agent\\workspace\\tests\\runs', workflows: 'E:\\练手agent\\workspace\\settings\\workflows', context: 'E:\\练手agent\\workspace\\context' }
  }));
  ipcMain.handle('settings:save', (_event, settings) => {
    savedSettingsUpdate = settings;
    savedPromptControl = settings.promptControl;
    return {
      ...settings,
      apiProfiles: settings.apiProfiles.map((profile) => ({ ...profile, hasApiKey: true }))
    };
  });
  ipcMain.handle('settings:test', () => ({ ok: true, provider: '测试服务', model: 'structured-model' }));
  ipcMain.handle('agent-control:get', () => savedPromptControl);
  ipcMain.handle('agent-control:save', (_event, promptControl) => {
    savedPromptControl = promptControl;
    return savedPromptControl;
  });
  ipcMain.handle('agent-control:defaults', () => ({
    preferTemplates: true,
    templates: { character: 'CHARACTER DEFAULT TEMPLATE', scene: 'SCENE DEFAULT TEMPLATE', prop: 'PROP DEFAULT TEMPLATE' }
  }));
  ipcMain.handle('comfy:discover', () => ({
    discoveredAt: new Date().toISOString(), nodeCount: 6,
    baseUrl: 'http://127.0.0.1:8288',
    checkpoints: ['cinematicXL.safetensors'], samplers: ['dpmpp_2m_sde'], schedulers: ['karras'],
    families: ['SDXL'], missingCoreNodes: [], readyForCoreWorkflow: true,
    device: { name: 'Mock GPU', type: 'cuda', vramTotal: 12_000_000_000 }
  }));
  ipcMain.handle('comfy:image', () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=');
  ipcMain.handle('project-asset:image', (_event, request) => {
    assert.equal(request.workspaceScriptId, 'script-ui-project');
    assert.equal(request.workspaceRevisionId, 'revision-ui-project');
    assert.equal(request.runId, 'run-ui-project');
    assert.equal(request.assetId, 'project-asset-ui');
    projectAssetReads += 1;
    return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  });
  ipcMain.handle('clipboard:write', () => true);
  ipcMain.handle('conversation:create', (_event, request) => {
    const id = `00000000-0000-4000-8000-00000000000${request.mode === 'test' ? '2' : '1'}`;
    if (!conversations.has(id)) conversations.set(id, {
      id, mode: request.mode, surface: 'script', title: '新对话', messages: [], draft: '', uiState: {},
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    });
    return { sessionId: id, mode: request.mode, backendReady: true };
  });
  ipcMain.handle('conversation:list', (_event, request) => [...conversations.values()]
    .filter((item) => item.mode === request.mode && item.surface === request.surface)
    .map(({ messages, draft, uiState, ...item }) => item));
  ipcMain.handle('conversation:load', (_event, request) => conversations.get(request.id) || null);
  ipcMain.handle('conversation:save', (_event, request) => {
    const current = conversations.get(request.id) || {};
    const saved = { ...current, ...request, updatedAt: new Date().toISOString() };
    conversations.set(request.id, saved);
    return saved;
  });
  ipcMain.handle('conversation:archive', (_event, request) => conversations.delete(request.id));
  ipcMain.handle('conversation:route', (_event, request) => request.scriptId
    ? {
        intent: 'screenplay_production', requiresScreenplay: true, targetAgent: 'director',
        nextAction: 'start_production', confidence: 0.99, replyGuidance: '进入制作前确认。'
      }
    : {
        intent: 'general_chat', requiresScreenplay: false, targetAgent: 'chat',
        nextAction: 'reply', confidence: 0.99, replyGuidance: '正常回答。'
      });
  ipcMain.on('conversation:start', (event, request) => {
    event.sender.send('conversation:chunk', { requestId: request.requestId, content: '你好，我可以直接和你对话，也可以随时读取附件。' });
    event.sender.send('conversation:done', { requestId: request.requestId, route: request.route });
  });
  ipcMain.on('conversation:cancel', () => {});
  ipcMain.handle('memory:list', () => ({
    project: { name: '测试项目' },
    stats: { screenplays: 1, revisions: 2, runs: 3, summaries: 6, shortTerm: 1 },
    screenplays: [{
      script_root_id: 'script-memory-test',
      canonical_title: '怀表',
      revision_count: 2,
      run_count: 3,
      memory_count: 6,
      latest_status: 'completed',
      latest_run_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    }]
  }));
  ipcMain.handle('memory:detail', () => ({
    screenplay: { script_root_id: 'script-memory-test', canonical_title: '怀表' },
    revisions: [{
      revision_id: 'revision-memory-2',
      revision_number: 2,
      source_name: '怀表.fountain',
      content_sha256: 'a'.repeat(64),
      imported_at: new Date().toISOString()
    }],
    runs: [{
      run_id: 'run-memory-3',
      run_type: 'analysis',
      status: 'completed',
      started_at: new Date().toISOString()
    }],
    summaries: [{
      title: '怀表 · 道具资产',
      namespace: 'prop',
      category: 'prop_asset',
      summary_hash: 'b'.repeat(64),
      created_at: new Date().toISOString(),
      summary: { summary: '旧怀表制作进度已记录。' }
    }]
  }));
  ipcMain.handle('memory:search', () => ({
    text: '旧怀表制作进度已记录。',
    records: [{
      title: '怀表 · 道具资产',
      namespace: 'prop',
      category: 'prop_asset',
      summary_hash: 'b'.repeat(64),
      created_at: new Date().toISOString(),
      summary: { summary: '旧怀表制作进度已记录。' }
    }]
  }));
  ipcMain.handle('system:health', () => ({
    generatedAt: new Date().toISOString(),
    services: {
      backend: { ready: true, baseUrl: 'http://127.0.0.1:54321' },
      comfy: { enabled: true, ready: true, baseUrl: 'http://127.0.0.1:8188', checkpoints: 1, nodeCount: 6 }
    },
    storage: { workspace: { ok: true }, disk: { ok: true, availableBytes: 100_000_000_000, totalBytes: 200_000_000_000 } },
    memory: { screenplays: 1, runs: 3, summaries: 6 },
    conversations: { formal: 1, test: 0 },
    logs: { files: ['test.jsonl'], counts: { error: 0, warn: 0 } }
  }));
  ipcMain.handle('system:export-diagnostic', () => ({ filePath: 'E:\\练手agent\\workspace\\logs\\diagnostics\\test.json' }));
  ipcMain.handle('tasks:list', () => [{
    runId: 'run-memory-interrupted', title: '怀表', runType: 'analysis', status: 'interrupted',
    startedAt: new Date().toISOString(), resumable: true,
    lastCheckpoint: { stage: 'chunk_analysis', percent: 42 }
  }]);
  ipcMain.handle('tasks:resume', () => ({ started: false, message: '测试不实际续跑' }));
  ipcMain.handle('script:choose', () => ({
    id: 'ui-test-script', name: '怀表.fountain', title: '怀表', extension: '.fountain',
    characters: 12680, lines: 438, estimatedChunks: 3, preview: '外景：车站'
  }));
  ipcMain.handle('script:consult-style', () => ({
    scriptUnderstanding: '一部关于记忆与告别的近未来悬疑短片。',
    question: '你希望《怀表》呈现怎样的视觉质感？',
    options: [
      { id: 'cinematic', name: '写实电影感', description: '克制、真实、低饱和，突出人物细微表演。', visualKeywords: ['低饱和', '自然光', '宽银幕'] },
      { id: 'noir', name: '未来黑色电影', description: '潮湿霓虹与高反差阴影强化悬疑。', visualKeywords: ['霓虹', '雨夜', '高反差'] },
      { id: 'watercolor', name: '诗意水彩', description: '让记忆段落带有柔软、流动的质感。', visualKeywords: ['水彩', '留白', '柔光'] }
    ],
    recommendedId: 'cinematic',
    customStyleHint: '也可以输入色彩、年代和镜头语言。'
  }));
  ipcMain.on('script:start', (event, request) => {
    event.sender.send('script:progress', { requestId: request.requestId, stage: 'complete', status: 'done', message: '全部 Agent 已完成', percent: 100 });
    event.sender.send('script:done', {
      requestId: request.requestId,
      result: mockResult = {
        version: 1, scriptTitle: '怀表', styleBrief: '写实电影感，低饱和自然光', generationMode: 'manual', generatedAt: new Date().toISOString(),
        metadata: { chunkCount: 3, characterFactCount: 5, sceneFactCount: 8, propFactCount: 3 },
        comfyGeneration: { enabled: true, total: 1, completed: 1, failed: 0, inventoryDiscoveredAt: new Date().toISOString() },
        qualityReview: {
          threshold: 99, maxAttempts: 3, scoreType: 'vision_model_assessment', rounds: 3,
          passed: [{
            taskId: 'character:0:林夏', category: 'character', label: '林夏', attempts: 1,
            promptSimilarityScore: 99.5, styleConsistencyScore: 99.2, confidence: 96,
            issues: [], revisionInstructions: [], status: 'passed'
          }],
          failed: [{
            taskId: 'prop:0:旧怀表', category: 'prop', label: '旧怀表', attempts: 3,
            promptSimilarityScore: 91, styleConsistencyScore: 99.2, confidence: 94,
            issues: ['表盖划痕方向不一致'], revisionInstructions: ['人工确认道具参考图'], status: 'manual_takeover'
          }]
        },
        directorDelivery: {
          passedMessage: '林夏角色图已经达到质量闸门，可以交付。',
          failedMessage: '旧怀表连续三次未通过，请人工接管。'
        },
        characterAgent: { agentSummary: '角色完成', characters: [{
          name: '林夏', canonicalDescription: '谨慎而坚韧的年轻女性主角', appearancePrompt: '二十多岁东亚女性，短发，克制神情，真实皮肤质感',
          wardrobePrompt: '深色旧风衣，低饱和灰蓝围巾', personalityPerformancePrompt: '谨慎观察，双手下意识握紧怀表',
          comfyPrompt: { positivePrompt: 'cinematic character turnaround sheet of a fully clothed adult woman in a dark coat', negativePrompt: 'nsfw, nude, lingerie, low quality', layoutPrompt: 'full body front side and back views in three panels', consistencyPrompt: 'same face hair proportions clothing and colors', parameterRationale: '角色使用横向三视图。' },
          consistencyAnchors: ['短发', '深色风衣', '灰蓝围巾'], negativePrompt: '避免夸张妆容与过度微笑',
          generation: {
            status: 'done', promptId: 'ui-prompt', queueNumber: 1,
            parameters: { checkpoint: 'cinematicXL.safetensors', checkpointFamily: 'SDXL', width: 768, height: 1024, steps: 28, cfg: 6, samplerName: 'dpmpp_2m_sde', scheduler: 'karras', seed: 42 },
            images: [{
              filename: 'ui.png',
              subfolder: 'DesktopAgent/_staging/project/run-ui-project/character/character-ui/try_1',
              type: 'output',
              workspaceAssetId: 'project-asset-ui',
              workspaceScope: 'project',
              workspaceRunId: 'run-ui-project',
              workspaceScriptRootId: 'script-ui-project',
              workspaceRevisionId: 'revision-ui-project',
              workspaceRelativePath: 'assets/character/character-ui/attempt_01/front.png',
              sha256: 'a'.repeat(64)
            }]
          }, sourceRefs
        }] },
        sceneAgent: { agentSummary: '场景完成', scenes: [{
          sceneId: 'S1', heading: '外景 · 废弃车站 · 黄昏', storyFunction: '主角找到第一条记忆线索',
          environmentPrompt: '锈蚀的废弃站台，杂草穿过铁轨，远处薄雾', lightingPrompt: '冬季黄昏自然逆光，低饱和冷暖交界',
          compositionPrompt: '2.39:1 宽银幕远景，人物位于画面右侧三分线', continuityAnchors: ['破损站牌', '三号站台'],
          comfyPrompt: { positivePrompt: 'cinematic panoramic environment overview of an abandoned station at sunset', negativePrompt: 'nsfw, nude, studio portrait, low quality', layoutPrompt: 'wide establishing shot with full spatial depth and landmarks', consistencyPrompt: 'same station geography lighting direction and palette', parameterRationale: '场景使用全景横幅。' },
          negativePrompt: '避免现代广告牌和拥挤人群', sourceRefs
        }] },
        propAgent: { agentSummary: '道具完成', props: [{
          name: '旧怀表', significance: '连接林夏与失落记忆的核心物件', designPrompt: '小型黄铜猎式怀表，表盖带放射状细密划痕',
          materialAndCondition: '氧化黄铜，边缘长期摩擦形成温润亮面', usagePrompt: '被林夏双手握紧，偶尔贴近耳边确认走时',
          comfyPrompt: { positivePrompt: 'object turnaround sheet of a single worn brass pocket watch, no people', negativePrompt: 'person, body, face, nsfw, nude, low quality', layoutPrompt: 'front side and back views in three orthographic panels', consistencyPrompt: 'same proportions brass wear scratches and chain', parameterRationale: '道具使用横向三视图。' },
          continuityRules: ['表盖右下方划痕固定', '链条缺少一节'], negativePrompt: '避免崭新镜面和现代电子结构', sourceRefs
        }] },
        projectAssetCollection: {
          status: 'completed',
          referencedImages: 1,
          uniqueAssets: 1,
          comfySourcesDeleted: 1,
          comfySourcesNotFound: 0,
          cleanupProblems: []
        },
        projectRun: {
          scope: 'project',
          status: 'completed',
          runId: 'run-ui-project',
          rootPath: 'E:\\练手agent\\workspace\\projects\\script-ui-project\\revisions\\revision-ui-project\\runs\\run-ui-project',
          resultPath: 'E:\\练手agent\\workspace\\projects\\script-ui-project\\revisions\\revision-ui-project\\runs\\run-ui-project\\result\\project-result.json',
          manifestPath: 'E:\\练手agent\\workspace\\projects\\script-ui-project\\revisions\\revision-ui-project\\runs\\run-ui-project\\manifest.json',
          completedAt: new Date().toISOString()
        }
      }
    });
  });
  ipcMain.on('script:generation:start', (event, request) => {
    event.sender.send('script:generation:progress', {
      requestId: request.requestId, stage: 'comfy', status: 'done', message: '人工选择任务已完成', percent: 100
    });
    event.sender.send('script:generation:done', { requestId: request.requestId, result: mockResult });
  });
  const pendingStage3Requests = new Map();
  ipcMain.on('script:chat:start', (event, request) => {
    assert.deepEqual(Object.keys(request).sort(), ['messages', 'requestId', 'scriptId']);
    assert.equal(JSON.stringify(request).includes('workflowPath'), false);
    const latest = [...request.messages].reverse().find((message) => message.role === 'user')?.content || '';
    if (latest === '确认执行人物第三阶段') {
      event.sender.send('script:chat:chunk', {
        requestId: request.requestId,
        content: '【人物第三阶段】已收到明确确认，正在启动安全执行链。\n'
      });
      event.sender.send('script:chat:chunk', {
        requestId: request.requestId,
        content: '【人物第三阶段】背面第 1 次操作：boot。'
      });
      pendingStage3Requests.set(request.requestId, event.sender);
      return;
    }
    if (/人物.*(?:第三阶段|三视图)|(?:第三阶段|三视图).*人物/.test(latest)) {
      event.sender.send('script:chat:chunk', {
        requestId: request.requestId,
        content: '【人物第三阶段执行计划】先冻结输入，侧面和背面独立执行。若同意启动，请单独回复：确认执行人物第三阶段'
      });
      event.sender.send('script:chat:done', { requestId: request.requestId });
      return;
    }
    event.sender.send('script:chat:chunk', { requestId: request.requestId, content: '当然可以。' });
    event.sender.send('script:chat:chunk', { requestId: request.requestId, content: '你可以继续要求调整角色、场景或道具方向。' });
    event.sender.send('script:chat:done', { requestId: request.requestId });
  });
  ipcMain.on('script:cancel', (_event, requestId) => {
    const sender = pendingStage3Requests.get(requestId);
    if (!sender) return;
    pendingStage3Requests.delete(requestId);
    sender.send('script:chat:cancelled', { requestId });
  });
  const window = new BrowserWindow({
    width: 1180,
    height: 780,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.on('console-message', (event) => {
    console.log('RENDERER_CONSOLE', event.message || event);
  });
  async function waitFor(expression, timeout = 5000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`UI condition timed out: ${expression}`);
  }
  await window.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await window.webContents.executeJavaScript("document.querySelector('#open-settings').click(); document.querySelector('[data-settings-category=\"templates\"]').click()");
  await waitFor("document.querySelector('#settings-dialog').open && document.querySelector('#character-prompt-template').value.includes('CHARACTER DEFAULT')");
  const controlLayout = await window.webContents.executeJavaScript(`(() => {
    const scroller = document.querySelector('[data-settings-pane="templates"]');
    return { overflowY: getComputedStyle(scroller).overflowY, clientHeight: scroller.clientHeight, scrollHeight: scroller.scrollHeight };
  })()`);
  assert.match(controlLayout.overflowY, /auto|scroll/);
  assert.ok(controlLayout.clientHeight > 0);
  const controlImage = await window.webContents.capturePage();
  await fs.writeFile(path.join(__dirname, 'agent-control-smoke.png'), controlImage.toPNG());
  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('#prefer-prompt-templates').checked = false;
    document.querySelector('#character-prompt-template').value = 'CHARACTER CUSTOM TEMPLATE';
    document.querySelector('#settings-form').requestSubmit();
  })()`);
  await waitFor("!document.querySelector('#settings-dialog').open");
  assert.equal(savedPromptControl.preferTemplates, false);
  assert.equal(savedPromptControl.templates.character, 'CHARACTER CUSTOM TEMPLATE');
  await window.webContents.executeJavaScript(
    "document.querySelector('#script-workspace-button').click()"
  );
  await window.webContents.executeJavaScript("(() => { const input=document.querySelector('#script-reply'); input.value='不上传文件可以直接聊天吗？'; input.dispatchEvent(new Event('input')); document.querySelector('#script-send').click(); })()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('可以直接和你对话')");
  await new Promise((resolve) => setTimeout(resolve, 500));
  const image = await window.webContents.capturePage();
  await fs.writeFile(path.join(__dirname, 'ui-smoke.png'), image.toPNG());
  await window.webContents.executeJavaScript("document.querySelector('#open-settings').click(); document.querySelector('[data-settings-category=\"models\"]').click()");
  await waitFor("document.querySelector('#settings-dialog').open");
  const routingState = await window.webContents.executeJavaScript(`(() => {
    const selects = [...document.querySelectorAll('[data-agent-binding]')];
    const dialog = document.querySelector('#settings-dialog');
    return {
      profileCount: document.querySelectorAll('.api-profile-card').length,
      bindingCount: selects.length,
      allUseSharedApi: selects.every((select) => select.value === 'shared-api'),
      characterViewMode: document.querySelector('#character-stage3-view-mode').value,
      characterContract: document.querySelector('#character-view-contract-description').textContent,
      dialogScrollable: dialog.scrollHeight >= dialog.clientHeight
    };
  })()`);
  assert.equal(routingState.profileCount, 1);
  assert.equal(routingState.bindingCount, 6);
  assert.equal(routingState.allUseSharedApi, true, 'one API could not be assigned to multiple agents');
  assert.equal(routingState.characterViewMode, 'front_side_v1');
  assert.match(routingState.characterContract, /背面已暂停/);
  await window.webContents.executeJavaScript("document.querySelector('[data-settings-category=\"comfy\"]').click(); document.querySelector('#discover-comfy').click()");
  await waitFor("document.querySelector('#comfy-inventory').textContent.includes('cinematicXL') || document.querySelector('#comfy-inventory').textContent.includes('1 个 checkpoint')");
  assert.equal(await window.webContents.executeJavaScript("document.querySelector('#comfy-base-url').value"), 'http://127.0.0.1:8288');
  const settingsImage = await window.webContents.capturePage();
  await fs.writeFile(path.join(__dirname, 'settings-smoke.png'), settingsImage.toPNG());
  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('#character-stage3-view-mode').value = 'front_side_back_v1';
    document.querySelector('#settings-form').requestSubmit();
  })()`);
  await waitFor("!document.querySelector('#settings-dialog').open");
  assert.equal(savedSettingsUpdate.characterStage3.viewMode, 'front_side_back_v1');
  assert.match(
    await window.webContents.executeJavaScript("document.querySelector('#character-view-contract-description').textContent"),
    /正面、侧面、背面三视图/
  );
  await window.webContents.executeJavaScript("document.querySelector('#script-reply').value='这是上传前保留的文字'; document.querySelector('#choose-script').click()");
  await waitFor("!document.querySelector('#pending-attachment').classList.contains('hidden')");
  assert.equal(await window.webContents.executeJavaScript("document.querySelector('#script-reply').value"), '这是上传前保留的文字');
  assert.equal(await window.webContents.executeJavaScript("document.querySelector('#script-send').disabled"), false, 'attachment-only message cannot be sent');
  await window.webContents.executeJavaScript("(() => { const initialInput=document.querySelector('#script-reply'); initialInput.value='仿真人商业漫剧，先询问缺失细节'; initialInput.dispatchEvent(new Event('input')); document.querySelector('#script-send').click(); })()");
  await waitFor("document.querySelector('.style-option')");
  const clickState = await window.webContents.executeJavaScript("document.querySelector('.style-option').click(); ({ replyDisabled: document.querySelector('#script-reply').disabled, progressHidden: document.querySelector('#progress-card').classList.contains('hidden') })");
  console.log('UI_WORKFLOW_CLICK_STATE', clickState);
  await waitFor("!document.querySelector('#results-section').classList.contains('hidden')");
  await waitFor("document.querySelector('.generation-gallery img')?.src.startsWith('data:image/png')");
  assert.equal(projectAssetReads, 1);
  assert.equal(await window.webContents.executeJavaScript(
    "!document.querySelector('#project-run-report').classList.contains('hidden')"
  ), true);
  const separatedQuality = await window.webContents.executeJavaScript(`(() => ({
    passed: document.querySelector('#quality-passed-message').textContent,
    failed: document.querySelector('#quality-failed-message').textContent
  }))()`);
  assert.match(separatedQuality.passed, /林夏/);
  assert.doesNotMatch(separatedQuality.passed, /旧怀表/);
  assert.match(separatedQuality.failed, /旧怀表/);
  assert.doesNotMatch(separatedQuality.failed, /林夏/);
  await window.webContents.executeJavaScript("document.querySelector('[data-result-tab=\"props\"]').click(); document.querySelector('[data-quality-filter=\"failed\"]').click()");
  await waitFor("document.querySelector('#result-list').textContent.includes('旧怀表') && document.querySelector('#result-list').textContent.includes('人工接管')");
  assert.match(await window.webContents.executeJavaScript("document.querySelector('#result-list').textContent"), /object turnaround sheet/);
  await window.webContents.executeJavaScript("document.querySelector('.generation-select input').click(); document.querySelector('#generate-selected').click()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('【合格交付】') && document.querySelector('#script-followup-messages').textContent.includes('【人工接管】')");
  console.log('UI_RESULTS_VISIBLE');
  await window.webContents.executeJavaScript("const input = document.querySelector('#script-reply'); input.value = '我还能继续调整吗？'; input.dispatchEvent(new Event('input')); document.querySelector('#script-send').click()");
  await waitFor("document.querySelectorAll('#script-followup-messages .script-message').length >= 4 && document.querySelector('#script-followup-messages').textContent.includes('继续要求调整')");
  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '请先规划人物第三阶段三视图';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#script-send').click();
  })()`);
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('【人物第三阶段执行计划】') && document.querySelector('#script-followup-messages').textContent.includes('确认执行人物第三阶段')");
  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '确认执行人物第三阶段';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#script-send').click();
  })()`);
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('背面第 1 次操作：boot') && document.querySelector('#script-send').classList.contains('streaming')");
  await window.webContents.executeJavaScript("document.querySelector('#script-send').click()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('【已停止】当前任务已收到取消请求') && !document.querySelector('#script-send').classList.contains('streaming')");
  console.log('UI_STAGE3_PLAN_CONFIRM_TRANSITION_CANCEL_OK');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const scrollLayout = await window.webContents.executeJavaScript(`(() => {
    const root = document.querySelector('#script-followup-messages');
    for (let index = 0; index < 18; index += 1) {
      const item = document.createElement('div');
      item.style.height = '80px';
      item.textContent = '滚动测试消息 ' + index;
      root.append(item);
    }
    const scroller = document.querySelector('#script-chat-scroll');
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTop = Math.floor(maxScroll / 2);
    return {
      maxScroll,
      baseline: scroller.scrollTop,
      clientHeight: scroller.clientHeight,
      overflowY: getComputedStyle(scroller).overflowY,
      workspaceDisplay: getComputedStyle(document.querySelector('#script-workspace')).display
    };
  })()`);
  assert.ok(scrollLayout.maxScroll > 0, 'script conversation did not overflow');
  assert.ok(scrollLayout.clientHeight > 0, 'script scroll viewport has no height');
  assert.match(scrollLayout.overflowY, /auto|scroll/);
  assert.equal(scrollLayout.workspaceDisplay, 'flex');
  window.webContents.debugger.attach('1.3');
  try {
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: 700, y: 390, deltaX: 0, deltaY: 480
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const wheelScrollDownTop = await window.webContents.executeJavaScript("document.querySelector('#script-chat-scroll').scrollTop");
    assert.ok(wheelScrollDownTop > scrollLayout.baseline, 'native mouse wheel did not scroll the conversation downward');
    await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x: 700, y: 390, deltaX: 0, deltaY: -480
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const wheelScrollUpTop = await window.webContents.executeJavaScript("document.querySelector('#script-chat-scroll').scrollTop");
    assert.ok(wheelScrollUpTop < wheelScrollDownTop, 'native mouse wheel did not scroll the conversation upward');
    console.log('UI_NATIVE_WHEEL_SCROLL_OK', { ...scrollLayout, down: wheelScrollDownTop, up: wheelScrollUpTop });
  } finally {
    window.webContents.debugger.detach();
  }
  await window.webContents.executeJavaScript("document.querySelector('#open-settings').click(); document.querySelector('[data-settings-category=\"memory\"]').click()");
  await waitFor("document.querySelector('#memory-script-list').textContent.includes('怀表') && document.querySelector('#memory-detail').textContent.includes('旧怀表制作进度已记录')");
  await window.webContents.executeJavaScript("(() => { const memoryInput = document.querySelector('#memory-search'); memoryInput.value = '怀表进度'; document.querySelector('#search-memory').click(); })()");
  await waitFor("document.querySelector('#memory-status').textContent.includes('找到 1 条相关摘要')");
  assert.match(
    await window.webContents.executeJavaScript("document.querySelector('#memory-detail').textContent"),
    /bbbbbbbb/
  );
  console.log('UI_MEMORY_WORKSPACE_OK');
  await window.webContents.executeJavaScript("document.querySelector('[data-settings-category=\"operations\"]').click()");
  await waitFor("document.querySelector('#system-health-summary').textContent.includes('FastAPI') && document.querySelector('#task-list').textContent.includes('安全续跑')");
  assert.match(
    await window.webContents.executeJavaScript("document.querySelector('#system-health-summary').textContent"),
    /对话持久化/
  );
  const operationsImage = await window.webContents.capturePage();
  await fs.writeFile(path.join(__dirname, 'operations-smoke.png'), operationsImage.toPNG());
  console.log('UI_OPERATIONS_DIAGNOSTICS_OK');
  await window.webContents.executeJavaScript("document.querySelector('#close-settings').click()");
  await window.webContents.executeJavaScript("document.querySelector('#script-workspace-button').click()");
  await new Promise((resolve) => setTimeout(resolve, 700));
  const persistedConversation = [...conversations.values()].find((item) => item.mode === 'formal');
  assert.ok(persistedConversation.messages.length >= 4, 'renderer conversation was not persisted');
  assert.ok(persistedConversation.uiState, 'renderer UI state was not persisted');
  console.log('UI_CONVERSATION_PERSISTENCE_OK', { messages: persistedConversation.messages.length });
  const resultImage = await window.webContents.capturePage();
  await fs.writeFile(path.join(__dirname, 'ui-results-smoke.png'), resultImage.toPNG());
  app.quit();
}

app.whenReady().then(run).catch((error) => {
  console.error('UI_SMOKE_FAILED', error);
  app.exit(1);
});

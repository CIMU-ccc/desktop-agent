const assert = require('node:assert/strict');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const RUN_ID = 'test_20260719T120000Z_a1b2c3d4';
const RUN_ROOT = 'E:\\练手agent\\workspace\\tests\\runs\\test_20260719T120000Z_a1b2c3d4';
const IMAGE_DATA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function run() {
  let formalChooseCount = 0;
  let formalStartCount = 0;
  let testChooseCount = 0;
  let testStartCount = 0;
  let testImageCount = 0;
  let copiedValue = '';

  ipcMain.handle('settings:get', () => ({
    systemPrompt: 'test',
    hasApiKey: true,
    workspace: {
      root: 'E:\\练手agent\\workspace',
      testScreenplays: 'E:\\练手agent\\workspace\\tests\\screenplays',
      testRuns: 'E:\\练手agent\\workspace\\tests\\runs'
    },
    apiProfiles: [{
      id: 'test-api',
      name: '测试 API',
      apiBaseUrl: 'https://example.invalid/v1',
      model: 'structured-model',
      temperature: 0,
      hasApiKey: true
    }],
    agentBindings: {
      chat: 'test-api',
      director: 'test-api',
      character: 'test-api',
      scene: 'test-api',
      prop: 'test-api',
      critic: 'test-api'
    },
    scriptChunkConcurrency: 2,
    characterStage3: { viewMode: 'front_side_v1' },
    comfy: { enabled: true, generationMode: 'automatic', hasApiKey: false }
  }));
  ipcMain.handle('clipboard:write', (_event, value) => {
    copiedValue = value;
    return true;
  });
  ipcMain.handle('conversation:create', (_event, request) => ({ sessionId: `test-context-${request.mode}`, mode: request.mode, backendReady: true }));
  ipcMain.handle('conversation:list', () => []);
  ipcMain.handle('conversation:load', () => null);
  ipcMain.handle('conversation:save', () => null);
  ipcMain.handle('conversation:archive', () => true);
  ipcMain.handle('conversation:route', () => ({
    intent: 'screenplay_production', requiresScreenplay: true, targetAgent: 'director',
    nextAction: 'start_production', confidence: 0.99, replyGuidance: '开始独立测试制作。'
  }));
  ipcMain.on('conversation:cancel', () => {});
  ipcMain.handle('script:choose', () => {
    formalChooseCount += 1;
    return null;
  });
  ipcMain.on('script:start', () => {
    formalStartCount += 1;
  });
  ipcMain.handle('test-script:choose', () => {
    testChooseCount += 1;
    return {
      id: 'test-script-session',
      name: '隔离测试.fountain',
      title: '隔离测试',
      extension: '.fountain',
      characters: 120,
      lines: 8,
      estimatedChunks: 1,
      preview: '角色甲走进空房间。',
      mode: 'test',
      testMode: true,
      testRunId: RUN_ID,
      testRootPath: RUN_ROOT,
      testExpiresAt: '2026-07-22T12:00:00.000Z',
      hasPreviousResult: false
    };
  });
  ipcMain.handle('test-script:consult-style', () => ({
    scriptUnderstanding: '一段用于验证测试隔离的短剧。',
    question: '请选择测试风格。',
    options: [{
      id: 'photoreal',
      name: '仿真人电影风格',
      description: '真实材质与自然灯光。',
      visualKeywords: ['仿真人', '电影灯光', '真实材质']
    }],
    recommendedId: 'photoreal',
    customStyleHint: '也可以直接输入测试风格。'
  }));
  ipcMain.handle('test-script:image', (_event, request) => {
    assert.equal(request.runId, RUN_ID);
    assert.equal(request.assetId, 'test_asset_character_front');
    testImageCount += 1;
    return IMAGE_DATA;
  });
  ipcMain.on('test-script:start', (event, request) => {
    testStartCount += 1;
    event.sender.send('test-script:progress', {
      requestId: request.requestId,
      stage: 'complete',
      status: 'done',
      message: '独立测试完成',
      percent: 100
    });
    event.sender.send('test-script:done', {
      requestId: request.requestId,
      result: {
        version: 1,
        scriptTitle: '隔离测试',
        styleBrief: request.styleBrief,
        generatedAt: new Date().toISOString(),
        generationMode: 'automatic',
        metadata: {
          chunkCount: 1,
          characterFactCount: 1,
          sceneFactCount: 0,
          propFactCount: 0
        },
        characterAgent: {
          agentSummary: '角色测试完成',
          characters: [{
            entityId: 'test_entity_character_1',
            name: '角色甲',
            canonicalDescription: '测试角色',
            appearancePrompt: 'adult character',
            wardrobePrompt: 'dark coat',
            personalityPerformancePrompt: 'neutral pose',
            consistencyAnchors: ['same face'],
            negativePrompt: 'low quality',
            comfyPrompt: {
              positivePrompt: 'photorealistic full body adult character wearing a dark coat',
              negativePrompt: 'low quality, malformed anatomy',
              layoutPrompt: 'single full body front view',
              consistencyPrompt: 'preserve the same face and wardrobe',
              parameterRationale: '测试参数'
            },
            generation: {
              status: 'done',
              attempt: 1,
              parameters: {
                checkpoint: 'test.safetensors',
                checkpointFamily: 'SDXL',
                width: 512,
                height: 768,
                steps: 8,
                cfg: 4,
                samplerName: 'euler',
                scheduler: 'normal',
                seed: 1
              },
              images: [{
                filename: 'front.png',
                subfolder: `DesktopAgent/_staging/${RUN_ID}/character/character_1/try_1`,
                type: 'output',
                view: 'front',
                workspaceAssetId: 'test_asset_character_front',
                workspaceScope: 'test',
                workspaceRunId: RUN_ID,
                workspaceRelativePath: 'assets/character/character_1/attempt_01/front.png',
                sha256: 'a'.repeat(64)
              }]
            },
            sourceRefs: [{ chunkIndex: 0, quote: '角色甲走进空房间。' }]
          }]
        },
        sceneAgent: { agentSummary: '无场景', scenes: [] },
        propAgent: { agentSummary: '无道具', props: [] },
        comfyGeneration: {
          enabled: true,
          total: 1,
          completed: 1,
          failed: 0,
          inventoryDiscoveredAt: new Date().toISOString()
        },
        qualityReview: {
          threshold: 85,
          thresholds: { character: 85, scene: 85, prop: 85 },
          maxAttempts: 3,
          scoreType: 'vision_model_assessment',
          status: 'completed',
          rounds: 1,
          passed: [{
            taskId: 'character:test_entity_character_1',
            entityId: 'test_entity_character_1',
            category: 'character',
            label: '角色甲',
            attempts: 1,
            promptSimilarityScore: 90,
            styleConsistencyScore: 91,
            confidence: 90,
            issues: [],
            revisionInstructions: [],
            threshold: 85,
            status: 'passed'
          }],
          failed: []
        },
        directorDelivery: {
          passedMessage: '测试角色合格。',
          failedMessage: '没有未合格项目。'
        },
        testAssetCollection: {
          status: 'completed',
          referencedImages: 1,
          uniqueAssets: 1,
          comfySourcesDeleted: 1,
          comfySourcesNotFound: 0,
          cleanupProblems: []
        },
        testRun: {
          mode: 'test',
          id: RUN_ID,
          status: 'completed',
          rootPath: RUN_ROOT,
          resultPath: `${RUN_ROOT}\\result\\test-result.json`,
          manifestPath: `${RUN_ROOT}\\manifest.json`,
          errorSummaryPath: `${RUN_ROOT}\\errors\\summary.json`,
          completedAt: '2026-07-19T12:00:00.000Z',
          expiresAt: '2026-07-22T12:00:00.000Z',
          retentionHours: 72,
          allDataReturned: true,
          errorSummary: {
            totalIncidents: 0,
            uniqueProblems: 0,
            byCategory: {}
          }
        }
      }
    });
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

  async function waitFor(expression, timeout = 8_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error(`UI condition timed out: ${expression}`);
  }

  await window.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await window.webContents.executeJavaScript("document.querySelector('#test-workspace-button').click()");
  await window.webContents.executeJavaScript("document.querySelector('#choose-script').click()");
  await waitFor("!document.querySelector('#pending-attachment').classList.contains('hidden')");
  await window.webContents.executeJavaScript("(() => { const initialInput=document.querySelector('#script-reply'); initialInput.value='仿真人电影风格测试'; initialInput.dispatchEvent(new Event('input')); document.querySelector('#script-send').click(); })()");
  await waitFor("document.querySelector('#style-options .style-option')");
  await window.webContents.executeJavaScript("document.querySelector('#style-options .style-option').click()");
  await waitFor("!document.querySelector('#results-section').classList.contains('hidden')");
  await waitFor("document.querySelector('.generation-gallery img')?.src.startsWith('data:image/png')");

  const ui = await window.webContents.executeJavaScript(`(() => ({
    badge: document.querySelector('#script-mode-badge').textContent,
    badgeHidden: document.querySelector('#script-mode-badge').classList.contains('hidden'),
    reportHidden: document.querySelector('#test-run-report').classList.contains('hidden'),
    report: document.querySelector('#test-run-summary').textContent,
    path: document.querySelector('#test-run-path').textContent,
    quality: document.querySelector('.quality-score p')?.textContent || '',
    imageSource: document.querySelector('.generation-gallery img')?.src || ''
  }))()`);
  assert.equal(formalChooseCount, 0);
  assert.equal(formalStartCount, 0);
  assert.equal(testChooseCount, 1);
  assert.equal(testStartCount, 1);
  assert.equal(testImageCount, 1);
  assert.equal(ui.badgeHidden, false);
  assert.match(ui.badge, /独立测试/);
  assert.equal(ui.reportHidden, false);
  assert.match(ui.report, /错误事件 0 条 \/ 0 类/);
  assert.match(ui.report, /已归档 1 个独立图片资产/);
  assert.equal(ui.path, RUN_ROOT);
  assert.match(ui.quality, /85 分质量闸门/);
  assert.equal(ui.imageSource, IMAGE_DATA);

  await window.webContents.executeJavaScript("document.querySelector('#copy-test-run-path').click()");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(copiedValue, RUN_ROOT);
  window.destroy();
  console.log('TEST_UI_ISOLATION_OK', {
    formalChannelsUsed: formalChooseCount + formalStartCount,
    testChooseCount,
    testStartCount,
    testImageCount,
    reportPath: ui.path
  });
  app.quit();
}

app.whenReady().then(run).catch((error) => {
  console.error(error);
  app.exit(1);
});

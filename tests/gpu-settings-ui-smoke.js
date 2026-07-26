const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const testUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'script-agent-gpu-settings-'));
app.setPath('userData', testUserData);

async function run() {
  let saved = null;
  const baseSettings = {
    systemPrompt: 'test',
    apiProfiles: [{
      id: 'shared', name: '共享 API', apiBaseUrl: 'https://example.invalid/v1',
      model: 'test-model', temperature: 0, hasApiKey: true
    }],
    agentBindings: {
      chat: 'shared', director: 'shared', character: 'shared',
      scene: 'shared', prop: 'shared', critic: 'shared'
    },
    qualityThresholds: { character: 99, scene: 85, prop: 85 },
    characterStage3: { viewMode: 'front_side_v1' },
    scriptChunkConcurrency: 2,
    comfy: {
      enabled: true,
      generationMode: 'manual',
      nodes: [
        {
          id: 'local', name: '本机', kind: 'local', enabled: true, autoDetect: false,
          baseUrl: 'http://127.0.0.1:8188', maxConcurrent: 2, timeoutMinutes: 20,
          hasApiKey: false, allowCloudAssets: false, inventory: null
        },
        {
          id: 'lan', name: '局域网工作站', kind: 'lan', enabled: true, autoDetect: false,
          baseUrl: 'http://192.168.1.20:8188', maxConcurrent: 1, timeoutMinutes: 30,
          hasApiKey: false, allowCloudAssets: false, inventory: null
        }
      ],
      agentNodeBindings: { character: 'local', scene: 'lan', prop: 'local' }
    },
    promptControl: { preferTemplates: true, templates: { character: '', scene: '', prop: '' } },
    workflowBindings: {},
    backend: { ready: true, api: 'FastAPI', baseUrl: 'http://127.0.0.1:54321' },
    workspace: { root: 'C:\\script-agent-test' }
  };
  ipcMain.handle('settings:get', () => baseSettings);
  ipcMain.handle('settings:save', (_event, update) => {
    saved = update;
    return {
      ...baseSettings,
      ...update,
      apiProfiles: update.apiProfiles.map((profile) => ({ ...profile, hasApiKey: true })),
      comfy: {
        ...update.comfy,
        nodes: update.comfy.nodes.map((node) => ({ ...node, apiKey: undefined, hasApiKey: false }))
      }
    };
  });
  ipcMain.handle('conversation:create', () => ({
    sessionId: 'gpu-settings-session', mode: 'formal', backendReady: true
  }));
  ipcMain.handle('conversation:list', () => []);
  ipcMain.handle('conversation:save', () => null);
  ipcMain.handle('conversation:load', () => null);
  ipcMain.handle('conversation:archive', () => true);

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
  async function waitFor(expression, timeout = 5_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`UI condition timed out: ${expression}`);
  }

  await window.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('#open-settings').click();
    document.querySelector('[data-settings-category="agents"]').click();
    document.querySelector('[data-settings-subcategory="quality-thresholds"]').click();
    document.querySelector('#quality-threshold-character').value = '87';
    document.querySelector('#quality-threshold-scene').value = '84';
    document.querySelector('#quality-threshold-prop').value = '91';
    document.querySelector('[data-settings-category="comfy"]').click();
    document.querySelector('[data-settings-subcategory="gpu-nodes"]').click();
  })()`);
  await waitFor("document.querySelectorAll('.gpu-node-card').length === 2");
  const initial = await window.webContents.executeJavaScript(`(() => ({
    cards: document.querySelectorAll('.gpu-node-card').length,
    character: document.querySelector('[data-gpu-agent-binding="character"]').value,
    scene: document.querySelector('[data-gpu-agent-binding="scene"]').value,
    prop: document.querySelector('[data-gpu-agent-binding="prop"]').value
  }))()`);
  assert.deepEqual(initial, { cards: 2, character: 'local', scene: 'lan', prop: 'local' });

  await window.webContents.executeJavaScript(`(() => {
    document.querySelector('#add-gpu-node').click();
    const card = [...document.querySelectorAll('.gpu-node-card')].at(-1);
    const kind = card.querySelector('select');
    kind.value = 'cloud';
    kind.dispatchEvent(new Event('change'));
    const updated = [...document.querySelectorAll('.gpu-node-card')].at(-1);
    const inputs = updated.querySelectorAll('input');
    inputs[0].value = '云端生产节点';
    inputs[0].dispatchEvent(new Event('input'));
    const url = [...updated.querySelectorAll('label')].find((label) => label.textContent.includes('服务地址')).querySelector('input');
    url.value = 'https://gpu.example.com';
    url.dispatchEvent(new Event('input'));
    const consent = [...updated.querySelectorAll('.gpu-node-options label')]
      .find((label) => label.textContent.includes('允许向该云端传输任务资产')).querySelector('input');
    consent.checked = true;
    consent.dispatchEvent(new Event('change'));
    const prop = document.querySelector('[data-gpu-agent-binding="prop"]');
    prop.value = prop.options[prop.options.length - 1].value;
    prop.dispatchEvent(new Event('change'));
    document.querySelector('#settings-form').requestSubmit();
  })()`);
  await waitFor("!document.querySelector('#settings-dialog').open");
  assert.deepEqual(saved.qualityThresholds, { character: 87, scene: 84, prop: 91 });
  assert.equal(saved.comfy.nodes.length, 3);
  const cloud = saved.comfy.nodes.find((node) => node.kind === 'cloud');
  assert.ok(cloud);
  assert.equal(cloud.baseUrl, 'https://gpu.example.com');
  assert.equal(cloud.allowCloudAssets, true);
  assert.equal(saved.comfy.agentNodeBindings.prop, cloud.id);
  assert.equal(saved.comfy.routingMode, 'manual');
  assert.equal(saved.comfy.cloudTransferPolicy, 'explicit_per_node');
  console.log('GPU_SETTINGS_UI_OK', {
    nodeCount: saved.comfy.nodes.length,
    localRetained: saved.comfy.nodes.some((node) => node.kind === 'local'),
    manualBindings: saved.comfy.agentNodeBindings,
    thresholds: saved.qualityThresholds,
    cloudConsent: cloud.allowCloudAssets
  });
  window.destroy();
  try {
    fs.rmSync(testUserData, { recursive: true, force: true });
  } catch (error) {
    if (!['EPERM', 'EBUSY'].includes(error.code)) throw error;
  }
  app.quit();
}

app.whenReady().then(run).catch((error) => {
  console.error('GPU_SETTINGS_UI_FAILED', error);
  app.exit(1);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const testUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'script-agent-conversation-switch-'));
app.setPath('userData', testUserData);

async function run() {
  const settings = {
    systemPrompt: 'test',
    apiProfiles: [{
      id: 'ready-api', name: '可用测试 API', apiBaseUrl: 'https://example.invalid/v1',
      model: 'test-model', temperature: 0, hasApiKey: true, credentialStatus: 'ready'
    }],
    agentBindings: {
      chat: 'ready-api', director: 'ready-api', character: 'ready-api',
      scene: 'ready-api', prop: 'ready-api', critic: 'ready-api'
    },
    scriptChunkConcurrency: 2,
    characterStage3: { viewMode: 'front_side_v1' },
    comfy: { enabled: false, generationMode: 'manual', hasApiKey: false },
    promptControl: { preferTemplates: true, templates: { character: '', scene: '', prop: '' } },
    workflowBindings: {},
    backend: { ready: true, api: 'FastAPI', baseUrl: 'http://127.0.0.1:54321' },
    workspace: { root: 'E:\\练手agent\\workspace' }
  };
  let streamStarted = false;

  ipcMain.handle('settings:get', () => settings);
  ipcMain.handle('conversation:create', (_event, mode) => ({
    sessionId: `switch-session-${mode}`, mode, backendReady: true
  }));
  ipcMain.handle('conversation:list', () => []);
  ipcMain.handle('conversation:load', () => null);
  ipcMain.handle('conversation:save', () => null);
  ipcMain.handle('conversation:archive', () => true);
  ipcMain.handle('conversation:route', async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
    return {
      intent: 'general_chat', requiresScreenplay: false, targetAgent: 'chat',
      nextAction: 'reply', confidence: 0.99, replyGuidance: '正常回答。'
    };
  });
  ipcMain.on('conversation:start', (event, request) => {
    streamStarted = true;
    setTimeout(() => {
      event.sender.send('conversation:chunk', {
        requestId: request.requestId,
        content: '切换界面后仍在原会话中完成回复。'
      });
      event.sender.send('conversation:done', { requestId: request.requestId, route: request.route });
    }, 180);
  });
  ipcMain.on('conversation:cancel', () => {});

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

  async function waitFor(expression, timeout = 6_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    throw new Error(`UI condition timed out: ${expression}`);
  }

  await window.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '请在后台继续回答';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#script-send').click();
    document.querySelector('#test-workspace-button').click();
  })()`);
  await waitFor("document.querySelector('#script-workspace-title').textContent.includes('测试实验室')");

  const deadline = Date.now() + 3_000;
  while (!streamStarted && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(streamStarted, true, 'the inactive formal conversation never started streaming');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.doesNotMatch(
    await window.webContents.executeJavaScript("document.querySelector('#script-followup-messages').textContent"),
    /后台继续回答|切换界面后仍在原会话/
  );

  await window.webContents.executeJavaScript("document.querySelector('#script-workspace-button').click()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('切换界面后仍在原会话中完成回复')");
  const restored = await window.webContents.executeJavaScript(`(() => ({
    text: document.querySelector('#script-followup-messages').textContent,
    streaming: document.querySelector('#script-send').classList.contains('streaming')
  }))()`);
  assert.match(restored.text, /请在后台继续回答/);
  assert.match(restored.text, /切换界面后仍在原会话中完成回复/);
  assert.equal(restored.streaming, false);

  console.log('CONVERSATION_SWITCH_UI_OK', {
    formalAndTestIsolated: true,
    pendingRouteSurvivedSwitch: true,
    backgroundStreamRestored: true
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
  console.error('CONVERSATION_SWITCH_UI_FAILED', error);
  app.exit(1);
});

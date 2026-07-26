const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');

const testUserData = fs.mkdtempSync(path.join(os.tmpdir(), 'script-agent-settings-gate-'));
app.setPath('userData', testUserData);

async function run() {
  let chooseCount = 0;
  let closeReadyCount = 0;
  const savedConversations = [];
  const unavailableSettings = {
    systemPrompt: 'test',
    apiProfiles: [{
      id: 'legacy-api',
      name: '旧版加密 API',
      apiBaseUrl: 'https://example.invalid/v1',
      model: 'test-model',
      temperature: 0,
      hasApiKey: false,
      credentialStatus: 'decrypt_failed'
    }],
    agentBindings: {
      chat: 'legacy-api', director: 'legacy-api', character: 'legacy-api',
      scene: 'legacy-api', prop: 'legacy-api', critic: 'legacy-api'
    },
    scriptChunkConcurrency: 2,
    characterStage3: { viewMode: 'front_side_v1' },
    comfy: { enabled: false, generationMode: 'manual', hasApiKey: false },
    promptControl: { preferTemplates: true, templates: { character: '', scene: '', prop: '' } },
    workflowBindings: {},
    backend: { ready: true, api: 'FastAPI', baseUrl: 'http://127.0.0.1:54321' },
    workspace: {
      root: 'E:\\练手agent\\workspace',
      projects: 'E:\\练手agent\\workspace\\projects',
      testScreenplays: 'E:\\练手agent\\workspace\\tests\\screenplays',
      testRuns: 'E:\\练手agent\\workspace\\tests\\runs',
      workflows: 'E:\\练手agent\\workspace\\settings\\workflows',
      context: 'E:\\练手agent\\workspace\\context'
    }
  };

  ipcMain.handle('settings:get', () => unavailableSettings);
  ipcMain.handle('conversation:create', () => ({
    sessionId: 'settings-gate-session', mode: 'formal', backendReady: true
  }));
  ipcMain.handle('conversation:list', () => []);
  ipcMain.handle('conversation:load', () => null);
  ipcMain.handle('conversation:save', (_event, request) => {
    savedConversations.push(request);
    return null;
  });
  ipcMain.handle('conversation:archive', () => true);
  ipcMain.handle('app:close-ready', () => {
    closeReadyCount += 1;
    return true;
  });
  ipcMain.handle('script:choose', () => {
    chooseCount += 1;
    return {
      id: 'settings-gate-script',
      name: '无需模型也可上传.txt',
      title: '无需模型也可上传',
      extension: '.txt',
      characters: 12,
      lines: 1,
      estimatedChunks: 1,
      preview: '测试剧本内容',
      mode: 'formal',
      hasPreviousResult: false
    };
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

  async function waitFor(expression, timeout = 5_000) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await window.webContents.executeJavaScript(`Boolean(${expression})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    throw new Error(`UI condition timed out: ${expression}`);
  }

  await window.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await waitFor("document.querySelector('#script-reply') && !document.querySelector('#settings-dialog').open");
  assert.equal(
    await window.webContents.executeJavaScript("document.querySelector('#settings-dialog').open"),
    false,
    'startup must not force the settings dialog open'
  );

  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '没有附件也要保留这条消息';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#script-send').click();
  })()`);
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('加密 Key 无法解密')");
  const afterSend = await window.webContents.executeJavaScript(`(() => ({
    dialogOpen: document.querySelector('#settings-dialog').open,
    conversation: document.querySelector('#script-followup-messages').textContent,
    actionCount: document.querySelectorAll('#script-followup-messages .message-settings-action').length
  }))()`);
  assert.equal(afterSend.dialogOpen, false, 'sending must not force the settings dialog open');
  assert.match(afterSend.conversation, /没有附件也要保留这条消息/);
  assert.equal(afterSend.actionCount, 1);

  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '正式制作未发送草稿';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#test-workspace-button').click();
  })()`);
  await waitFor("document.querySelector('#script-workspace-title').textContent.includes('测试实验室')");
  const freshTestView = await window.webContents.executeJavaScript(`(() => ({
    conversation: document.querySelector('#script-followup-messages').textContent,
    draft: document.querySelector('#script-reply').value
  }))()`);
  assert.doesNotMatch(freshTestView.conversation, /没有附件也要保留这条消息/);
  assert.equal(freshTestView.draft, '');

  await window.webContents.executeJavaScript(`(() => {
    const input = document.querySelector('#script-reply');
    input.value = '测试实验室自己的消息';
    input.dispatchEvent(new Event('input'));
    document.querySelector('#script-send').click();
    input.value = '测试实验室未发送草稿';
    input.dispatchEvent(new Event('input'));
  })()`);
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('测试实验室自己的消息')");

  await window.webContents.executeJavaScript("document.querySelector('#script-workspace-button').click()");
  await waitFor("document.querySelector('#script-workspace-title').textContent.includes('正式制作') && document.querySelector('#script-followup-messages').textContent.includes('没有附件也要保留这条消息')");
  const restoredFormal = await window.webContents.executeJavaScript(`(() => ({
    conversation: document.querySelector('#script-followup-messages').textContent,
    draft: document.querySelector('#script-reply').value
  }))()`);
  assert.doesNotMatch(restoredFormal.conversation, /测试实验室自己的消息/);
  assert.equal(restoredFormal.draft, '正式制作未发送草稿');

  await window.webContents.executeJavaScript("document.querySelector('#test-workspace-button').click()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('测试实验室自己的消息')");
  assert.equal(
    await window.webContents.executeJavaScript("document.querySelector('#script-reply').value"),
    '测试实验室未发送草稿'
  );
  await window.webContents.executeJavaScript("document.querySelector('#script-workspace-button').click()");
  await waitFor("document.querySelector('#script-followup-messages').textContent.includes('没有附件也要保留这条消息')");

  await window.webContents.executeJavaScript("document.querySelector('#script-attach').click()");
  await waitFor("!document.querySelector('#pending-attachment').classList.contains('hidden')");
  assert.equal(chooseCount, 1, 'attachment selection must remain available without an API key');

  await window.webContents.executeJavaScript("document.querySelector('#script-followup-messages .message-settings-action').click()");
  await waitFor("document.querySelector('#settings-dialog').open");
  window.webContents.send('app:prepare-close', { requestId: 'settings-gate-close' });
  const closeDeadline = Date.now() + 3_000;
  while (!closeReadyCount && Date.now() < closeDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(closeReadyCount, 1, 'renderer did not acknowledge the close flush');
  assert.ok(
    savedConversations.some((request) =>
      request.mode === 'formal' && request.draft === '正式制作未发送草稿'
    ),
    'formal draft was not flushed before close'
  );
  assert.ok(
    savedConversations.some((request) =>
      request.mode === 'test' && request.draft === '测试实验室未发送草稿'
    ),
    'test draft was not flushed before close'
  );
  console.log('SETTINGS_GATE_UI_OK', {
    startupModal: false,
    sendModal: false,
    inlineGuidance: true,
    attachmentWithoutApi: true,
    explicitSettingsAction: true,
    formalTestConversationIsolation: true,
    draftsRestoredAfterSwitch: true,
    draftsFlushedBeforeClose: true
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
  console.error('SETTINGS_GATE_UI_FAILED', error);
  app.exit(1);
});

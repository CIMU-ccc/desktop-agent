const elements = Object.fromEntries(
  [
    'api-status-dot', 'api-profiles', 'add-api-profile', 'cancel-settings', 'chat-scroll',
    'chat-workspace', 'chat-workspace-button', 'choose-script', 'choose-test-script',
    'close-settings', 'configuration-notice', 'connection-status', 'conversation-title',
    'empty-state', 'file-card', 'file-extension', 'file-meta', 'file-name',
    'form-error', 'message-input', 'messages',
    'model-name', 'model-pill', 'new-chat-button', 'open-settings', 'page-title',
    'progress-bar', 'progress-card', 'progress-message', 'progress-title',
    'result-list', 'result-summary', 'results-section', 'script-model-name',
    'script-model-pill', 'script-understanding', 'script-workspace', 'script-chat-scroll',
    'script-workspace-button', 'script-reply', 'script-send', 'script-attach', 'script-followup-messages',
    'send-button', 'settings-dialog', 'settings-form',
    'style-card', 'style-content', 'style-hint', 'style-loading',
    'style-options', 'style-question', 'system-prompt',
    'upload-card', 'workflow-error',
    'cancel-analysis', 'change-script', 'copy-json', 'character-count',
    'scene-count', 'prop-count', 'director-status', 'character-status',
    'scene-status', 'prop-status', 'comfy-enabled', 'comfy-base-url',
    'comfy-concurrency', 'comfy-timeout', 'comfy-api-key', 'comfy-clear-key',
    'comfy-status', 'comfy-inventory', 'discover-comfy', 'script-chunk-concurrency',
    'quality-delivery', 'quality-passed-message', 'quality-failed-message',
    'quality-passed-count', 'quality-failed-count', 'comfy-generation-mode',
    'manual-generation-actions', 'manual-generation-summary', 'select-all-generation', 'generate-selected',
    'quality-pending-count', 'comfy-auto-detect',
    'quality-threshold-character', 'quality-threshold-scene', 'quality-threshold-prop',
    'add-gpu-node', 'gpu-node-list', 'gpu-node-status',
    'control-workspace', 'control-workspace-button', 'control-scroll',
    'agent-control-form', 'prefer-prompt-templates', 'character-prompt-template',
    'scene-prompt-template', 'prop-prompt-template', 'agent-control-status', 'reset-agent-control',
    'character-stage3-view-mode', 'character-stage3-view-mode-help', 'character-view-contract-description',
    'memory-workspace', 'memory-workspace-button', 'memory-scroll', 'refresh-memory',
    'memory-stats', 'memory-search', 'search-memory', 'memory-status',
    'memory-script-list', 'memory-detail',
    'script-mode-badge', 'test-run-report', 'test-run-summary', 'test-run-path',
    'copy-test-run-path', 'project-run-report', 'project-run-summary', 'project-run-path',
    'copy-project-run-path', 'workspace-root', 'project-files-path',
    'test-screenplays-path', 'test-runs-path',
    'test-workspace-button', 'script-workspace-title', 'script-workspace-subtitle',
    'script-environment-badge', 'pending-attachment', 'pending-file-extension',
    'pending-file-name', 'pending-file-meta', 'remove-pending-attachment',
    'backend-status-dot', 'backend-status-text', 'workflow-files-path', 'context-files-path',
    'workflow-import-status', 'settings-agent-control-host', 'settings-memory-host',
    'conversation-history', 'conversation-history-empty', 'refresh-system-health',
    'export-diagnostic', 'system-health-summary', 'task-list', 'diagnostic-status',
    'diagnostic-error-list', 'conversation-files-path', 'diagnostic-files-path',
    'task-status-filter', 'task-type-filter', 'diagnostic-search',
    'create-maintenance-backup', 'maintenance-backup-status'
  ].map((id) => [id.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), document.querySelector(`#${id}`)])
);

function createScriptWorkspaceSession(mode) {
  return {
    mode,
    script: null,
    styleConsultation: null,
    selectedStyle: null,
    scriptRequestId: null,
    scriptChatRequestId: null,
    unifiedRequestId: null,
    conversationSessionId: '',
    conversationTitle: '新对话',
    scriptConversation: [],
    screenplayResult: null,
    resultTab: 'characters',
    qualityFilter: 'passed',
    selectedGenerationTasks: new Set(),
    manualGenerationRequestId: null,
    maxProgress: 0,
    draft: '',
    scrollTop: 0,
    workflowError: '',
    attachmentCommitted: false,
    styleResponses: [],
    progress: null
  };
}

const initialFormalSession = createScriptWorkspaceSession('formal');
const state = {
  messages: [],
  settings: null,
  settingsProfiles: [],
  agentBindings: {},
  promptControl: null,
  comfy: {},
  imageCache: new Map(),
  activeRequestId: null,
  workspace: 'script',
  scriptMode: 'formal',
  script: initialFormalSession.script,
  styleConsultation: initialFormalSession.styleConsultation,
  selectedStyle: initialFormalSession.selectedStyle,
  scriptRequestId: initialFormalSession.scriptRequestId,
  scriptChatRequestId: initialFormalSession.scriptChatRequestId,
  unifiedRequestId: initialFormalSession.unifiedRequestId,
  conversationSessionId: initialFormalSession.conversationSessionId,
  conversationTitle: initialFormalSession.conversationTitle,
  scriptConversation: initialFormalSession.scriptConversation,
  screenplayResult: initialFormalSession.screenplayResult,
  resultTab: initialFormalSession.resultTab,
  qualityFilter: initialFormalSession.qualityFilter,
  selectedGenerationTasks: initialFormalSession.selectedGenerationTasks,
  manualGenerationRequestId: initialFormalSession.manualGenerationRequestId,
  maxProgress: initialFormalSession.maxProgress,
  scriptSessions: {
    formal: initialFormalSession,
    test: createScriptWorkspaceSession('test')
  },
  memoryIndex: null,
  selectedMemoryScriptId: null,
  memoryDetail: null,
  diagnosticTasks: [],
  diagnosticErrors: []
};

const conversationSaveTimers = new Map();

const SCRIPT_SESSION_FIELDS = [
  'script', 'styleConsultation', 'selectedStyle', 'scriptRequestId', 'scriptChatRequestId',
  'unifiedRequestId', 'conversationSessionId', 'conversationTitle', 'scriptConversation', 'screenplayResult',
  'resultTab', 'qualityFilter', 'selectedGenerationTasks', 'manualGenerationRequestId', 'maxProgress'
];

function scriptSession(mode = state.scriptMode) {
  return state.scriptSessions[mode === 'test' ? 'test' : 'formal'];
}

function captureActiveScriptSession() {
  const session = scriptSession();
  SCRIPT_SESSION_FIELDS.forEach((field) => { session[field] = state[field]; });
  session.draft = elements.scriptReply?.value || '';
  session.scrollTop = elements.scriptChatScroll?.scrollTop || 0;
  session.workflowError = elements.workflowError?.textContent || '';
  if (!elements.progressCard?.classList.contains('hidden')) {
    session.progress = {
      visible: true,
      title: elements.progressTitle.textContent,
      message: elements.progressMessage.textContent,
      percent: Number.parseFloat(elements.progressBar.style.width) || session.maxProgress || 0
    };
  }
  return session;
}

function restoreScriptSessionState(mode) {
  const session = scriptSession(mode);
  SCRIPT_SESSION_FIELDS.forEach((field) => { state[field] = session[field]; });
  return session;
}

function activeScriptSession(mode) {
  return state.scriptMode === mode;
}

function scriptRequestActive(mode, field, requestId) {
  return activeScriptSession(mode)
    ? state[field] === requestId
    : scriptSession(mode)[field] === requestId;
}

function deriveConversationTitle(session) {
  if (session.script?.title || session.script?.name) return String(session.script.title || session.script.name).slice(0, 36);
  const firstUser = session.scriptConversation.find((item) => item.role === 'user' && item.content?.trim());
  return String(firstUser?.content || session.conversationTitle || '新对话').replace(/\s+/g, ' ').trim().slice(0, 36) || '新对话';
}

function conversationUiState(session) {
  return {
    styleConsultation: session.styleConsultation || null,
    selectedStyle: session.selectedStyle || null,
    resultTab: session.resultTab || 'characters',
    qualityFilter: session.qualityFilter || 'passed',
    selectedGenerationTasks: [...(session.selectedGenerationTasks || [])],
    attachmentCommitted: Boolean(session.attachmentCommitted),
    styleResponses: Array.isArray(session.styleResponses) ? session.styleResponses.slice(-100) : [],
    progress: session.progress || null,
    workflowError: String(session.workflowError || '').slice(0, 4_000),
    scrollTop: Number(session.scrollTop || 0)
  };
}

async function persistScriptConversation(mode = state.scriptMode) {
  const session = scriptSession(mode);
  if (activeScriptSession(mode)) captureActiveScriptSession();
  if (!session.conversationSessionId || !window.desktopAgent.conversation.save) return null;
  session.conversationTitle = deriveConversationTitle(session);
  return window.desktopAgent.conversation.save({
    id: session.conversationSessionId,
    mode,
    scriptId: session.script?.id || '',
    title: session.conversationTitle,
    messages: session.scriptConversation,
    draft: session.draft || '',
    uiState: conversationUiState(session)
  });
}

function scheduleConversationSave(mode = state.scriptMode, delay = 450) {
  const existing = conversationSaveTimers.get(mode);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    conversationSaveTimers.delete(mode);
    persistScriptConversation(mode).catch((error) => {
      const session = scriptSession(mode);
      session.workflowError = `对话保存失败：${error.message}`;
      if (activeScriptSession(mode)) elements.workflowError.textContent = session.workflowError;
    });
  }, delay);
  conversationSaveTimers.set(mode, timer);
}

function hydrateConversationSession(mode, snapshot) {
  const session = createScriptWorkspaceSession(mode);
  const ui = snapshot?.uiState || {};
  session.conversationSessionId = snapshot.id;
  session.conversationTitle = snapshot.title || '新对话';
  session.script = snapshot.script
    ? { ...snapshot.script, id: snapshot.scriptId || snapshot.script.id, contextSessionId: snapshot.id }
    : null;
  session.scriptConversation = (snapshot.messages || []).map((message) => message.pending
    ? {
        ...message,
        pending: false,
        error: true,
        content: message.content
          ? `${message.content}\n【任务中断】软件上次退出时回复尚未完成，可重新发送最后一条要求。`
          : '【任务中断】软件上次退出时回复尚未完成，可重新发送最后一条要求。'
      }
    : message);
  session.screenplayResult = snapshot.screenplayResult || null;
  session.styleConsultation = ui.styleConsultation || null;
  session.selectedStyle = ui.selectedStyle || null;
  session.resultTab = ui.resultTab || 'characters';
  session.qualityFilter = ui.qualityFilter || 'passed';
  session.selectedGenerationTasks = new Set(ui.selectedGenerationTasks || []);
  session.attachmentCommitted = Boolean(ui.attachmentCommitted || session.script);
  session.styleResponses = Array.isArray(ui.styleResponses) ? ui.styleResponses : [];
  session.progress = ui.progress || null;
  session.workflowError = ui.workflowError || '';
  session.scrollTop = Number(ui.scrollTop || 0);
  session.draft = snapshot.draft || '';
  return session;
}

function historyDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

async function refreshConversationHistory(mode = state.scriptMode) {
  if (!window.desktopAgent.conversation.list) return;
  const items = await window.desktopAgent.conversation.list({ mode, surface: 'script', limit: 30 });
  elements.conversationHistory.replaceChildren(...items.map((item) => {
    const row = document.createElement('div');
    row.className = 'conversation-history-row';
    row.classList.toggle('active', item.id === scriptSession(mode).conversationSessionId);
    const load = document.createElement('button');
    load.className = 'conversation-item';
    load.type = 'button';
    const dot = document.createElement('span');
    dot.className = 'conversation-dot';
    const copy = document.createElement('span');
    const title = document.createElement('strong');
    title.textContent = item.title || '新对话';
    const date = document.createElement('small');
    date.textContent = `${mode === 'test' ? '测试 · ' : ''}${historyDate(item.updatedAt)}`;
    copy.append(title, date);
    load.append(dot, copy);
    load.addEventListener('click', () => loadConversationById(item.id, mode));
    const archive = document.createElement('button');
    archive.className = 'conversation-history-archive';
    archive.type = 'button';
    archive.title = '从列表移除';
    archive.setAttribute('aria-label', `归档${item.title || '对话'}`);
    archive.textContent = '×';
    archive.addEventListener('click', async () => {
      await window.desktopAgent.conversation.archive({ id: item.id, mode });
      if (item.id === scriptSession(mode).conversationSessionId) await newScriptConversation(mode);
      else await refreshConversationHistory(mode);
    });
    row.append(load, archive);
    return row;
  }));
  elements.conversationHistoryEmpty.classList.toggle('hidden', items.length > 0);
}

async function loadConversationById(id, mode = state.scriptMode, { skipPersist = false } = {}) {
  const current = scriptSession(mode);
  if (current.scriptRequestId || current.scriptChatRequestId || current.unifiedRequestId || current.manualGenerationRequestId) {
    current.workflowError = '当前任务仍在运行，请先停止任务再切换历史对话。';
    if (activeScriptSession(mode)) elements.workflowError.textContent = current.workflowError;
    return null;
  }
  if (!skipPersist) await persistScriptConversation(mode).catch(() => null);
  const snapshot = await window.desktopAgent.conversation.load({ id, mode });
  if (!snapshot) return null;
  state.scriptSessions[mode] = hydrateConversationSession(mode, snapshot);
  if (activeScriptSession(mode)) {
    restoreScriptSessionState(mode);
    renderActiveScriptSession();
  }
  await refreshConversationHistory(mode);
  return snapshot;
}

async function newScriptConversation(mode = state.scriptMode) {
  const current = scriptSession(mode);
  const bridge = mode === 'test' ? window.desktopAgent.testScript : window.desktopAgent.script;
  if (current.scriptRequestId) bridge.cancel(current.scriptRequestId);
  if (current.scriptChatRequestId) bridge.cancel(current.scriptChatRequestId);
  if (current.unifiedRequestId) window.desktopAgent.conversation.cancel(current.unifiedRequestId);
  await persistScriptConversation(mode).catch(() => null);
  state.scriptSessions[mode] = createScriptWorkspaceSession(mode);
  if (activeScriptSession(mode)) restoreScriptSessionState(mode);
  await beginConversationSession(mode, { forceNew: true });
  if (activeScriptSession(mode)) renderActiveScriptSession();
  await refreshConversationHistory(mode).catch(() => null);
}

function scriptBridge(script = state.script) {
  return script?.testMode || script?.mode === 'test'
    ? window.desktopAgent.testScript
    : window.desktopAgent.script;
}

function isTestScript(script = state.script) {
  return Boolean(script?.testMode || script?.mode === 'test');
}

function normalizedCharacterStage3ViewMode(settings) {
  return settings?.characterStage3?.viewMode === 'front_side_back_v1'
    ? 'front_side_back_v1'
    : 'front_side_v1';
}

function updateCharacterViewModeCopy(settings) {
  const fullTurnaround = normalizedCharacterStage3ViewMode(settings) === 'front_side_back_v1';
  elements.characterViewContractDescription.textContent = fullTurnaround
    ? '正面、侧面、背面三视图；侧面与背面各自使用独立工作流。'
    : '正面基准 + 侧面独立视图；背面已暂停，不作为生成、审查或交付门槛。';
  elements.characterStage3ViewModeHelp.textContent = fullTurnaround
    ? '当前交付正面＋侧面＋背面。正面继续复用已批准基准；侧面与背面分别独立生成和审查。'
    : '当前只交付正面＋侧面。正面继续复用已批准基准；背面不会生成、审查或计入交付门槛。';
}

function setConnectionStatus(settings) {
  const profiles = settings?.apiProfiles || [];
  const profileFor = (agent) => profiles.find((profile) => profile.id === settings?.agentBindings?.[agent]);
  const chatReady = settingsReady(settings, ['chat']);
  const scriptReady = settingsReady(settings, ['director', 'character', 'scene', 'prop', 'critic']);
  const chatProfile = profileFor('chat');
  const directorProfile = profileFor('director');
  elements.apiStatusDot.classList.toggle('ready', chatReady && scriptReady);
  elements.modelPill.classList.toggle('ready', chatReady);
  elements.scriptModelPill.classList.toggle('ready', scriptReady);
  elements.modelName.textContent = chatProfile ? `${chatProfile.name} · ${chatProfile.model}` : '通用对话未分配 API';
  elements.scriptModelName.textContent = directorProfile ? `${directorProfile.name} · ${directorProfile.model}` : '总控 Agent 未分配 API';
  updateCharacterViewModeCopy(settings);
}

function settingsReady(settings, agents = ['chat', 'director', 'character', 'scene', 'prop', 'critic']) {
  return settingsIssues(settings, agents).length === 0;
}

const AGENT_LABELS = {
  chat: '对话 Agent',
  director: '总控 Agent',
  character: '角色 Agent',
  scene: '场景 Agent',
  prop: '道具 Agent',
  critic: '批判 Agent'
};

function settingsIssues(settings, agents) {
  const profiles = settings?.apiProfiles || [];
  return agents.flatMap((agent) => {
    const label = AGENT_LABELS[agent] || agent;
    const profileId = settings?.agentBindings?.[agent];
    const profile = profiles.find((item) => item.id === profileId);
    if (!profile) return [{ agent, label, reason: '尚未分配 API 连接' }];
    if (!profile.hasApiKey) {
      const reason = profile.credentialStatus === 'decrypt_failed'
        ? `${profile.name} 的加密 Key 无法解密，需要重新输入一次`
        : profile.credentialStatus === 'secure_storage_unavailable'
          ? '系统安全存储当前不可用，建议重启电脑后再试'
          : `${profile.name} 尚未填写 API Key`;
      return [{ agent, label, reason }];
    }
    if (!profile.apiBaseUrl) return [{ agent, label, reason: `${profile.name} 缺少 API 地址` }];
    if (!profile.model) return [{ agent, label, reason: `${profile.name} 缺少模型 ID` }];
    return [];
  });
}

function settingsGuidance(settings, agents, actionLabel = '当前操作') {
  const issues = settingsIssues(settings, agents);
  const detail = issues.map((item) => `• ${item.label}：${item.reason}`).join('\n');
  return `${actionLabel}暂时无法执行，但对话界面和附件不会被关闭。\n${detail}\n请在设置中修复对应连接后继续。`;
}

function settingsActionButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary-button compact message-settings-action';
  button.textContent = '打开模型设置';
  button.addEventListener('click', () => {
    openSettings();
    activateSettingsCategory('models');
  });
  return button;
}

const GPU_AGENT_LABELS = Object.freeze({
  character: '人物 Agent',
  scene: '场景 Agent',
  prop: '道具 Agent'
});

function boundedInteger(value, fallback, min, max) {
  const parsed = Math.round(Number(value));
  return Math.max(min, Math.min(max, Number.isFinite(parsed) ? parsed : fallback));
}

function defaultRendererGpuNode(comfy = {}) {
  return {
    id: 'local-default',
    name: '本机 ComfyUI',
    kind: 'local',
    enabled: true,
    autoDetect: comfy.autoDetect !== false,
    baseUrl: comfy.baseUrl || 'http://127.0.0.1:8188',
    apiKey: '',
    hasApiKey: Boolean(comfy.hasApiKey),
    clearApiKey: false,
    maxConcurrent: boundedInteger(comfy.maxConcurrent, 3, 1, 8),
    timeoutMinutes: boundedInteger(comfy.timeoutMinutes, 20, 1, 120),
    allowCloudAssets: false,
    inventory: comfy.inventory || null
  };
}

function normalizeRendererComfy(comfy = {}) {
  const nodes = Array.isArray(comfy.nodes) && comfy.nodes.length
    ? comfy.nodes.map((node) => ({
        ...node,
        apiKey: '',
        clearApiKey: false,
        hasApiKey: Boolean(node.hasApiKey)
      }))
    : [defaultRendererGpuNode(comfy)];
  const enabled = nodes.filter((node) => node.enabled !== false);
  const fallbackId = enabled[0]?.id || nodes[0].id;
  const currentBindings = comfy.agentNodeBindings || {};
  const agentNodeBindings = Object.fromEntries(Object.keys(GPU_AGENT_LABELS).map((agent) => {
    const requested = currentBindings[agent];
    return [agent, enabled.some((node) => node.id === requested) ? requested : fallbackId];
  }));
  return {
    ...comfy,
    nodes,
    agentNodeBindings,
    routingMode: 'manual',
    cloudTransferPolicy: 'explicit_per_node'
  };
}

function characterGpuNode() {
  const id = state.comfy.agentNodeBindings?.character;
  return state.comfy.nodes?.find((node) => node.id === id)
    || state.comfy.nodes?.[0]
    || null;
}

function syncLegacyComfyFieldsFromCharacterNode() {
  const node = characterGpuNode();
  if (!node) return;
  elements.comfyAutoDetect.checked = node.kind === 'local' && node.autoDetect !== false;
  elements.comfyBaseUrl.value = node.baseUrl || 'http://127.0.0.1:8188';
  elements.comfyConcurrency.value = boundedInteger(node.maxConcurrent, 3, 1, 8);
  elements.comfyTimeout.value = boundedInteger(node.timeoutMinutes, 20, 1, 120);
  elements.comfyApiKey.value = '';
  elements.comfyApiKey.placeholder = node.hasApiKey
    ? '已加密保存，留空保持不变'
    : node.kind === 'local'
      ? '本机 ComfyUI 通常无需填写'
      : '如远程节点需要鉴权，请在此填写';
  elements.comfyClearKey.checked = false;
  elements.comfyClearKey.disabled = !node.hasApiKey;
  renderComfyInventory(node.inventory);
}

function syncCharacterNodeFromLegacyFields() {
  const node = characterGpuNode();
  if (!node) return;
  node.autoDetect = node.kind === 'local' && elements.comfyAutoDetect.checked;
  node.baseUrl = elements.comfyBaseUrl.value.trim();
  node.maxConcurrent = boundedInteger(elements.comfyConcurrency.value, 3, 1, 8);
  node.timeoutMinutes = boundedInteger(elements.comfyTimeout.value, 20, 1, 120);
  node.apiKey = elements.comfyApiKey.value;
  node.clearApiKey = elements.comfyClearKey.checked;
  if (node.baseUrl !== node.inventory?.baseUrl) node.inventory = null;
}

function gpuNodeField(label, control) {
  const wrapper = document.createElement('label');
  const text = document.createElement('span');
  text.textContent = label;
  wrapper.append(text, control);
  return wrapper;
}

function gpuNodeInput(node, key, type = 'text') {
  const input = document.createElement('input');
  input.type = type;
  input.value = node[key] ?? '';
  input.addEventListener('input', () => {
    node[key] = type === 'number'
      ? Number(input.value)
      : input.value;
    if (key === 'baseUrl') node.inventory = null;
    if (node.id === state.comfy.agentNodeBindings.character) {
      if (key === 'apiKey') elements.comfyApiKey.value = node.apiKey;
      else if (key !== 'name') syncLegacyComfyFieldsFromCharacterNode();
    }
  });
  return input;
}

function renderGpuAgentBindings() {
  const enabledNodes = state.comfy.nodes.filter((node) => node.enabled !== false);
  document.querySelectorAll('[data-gpu-agent-binding]').forEach((select) => {
    const agent = select.dataset.gpuAgentBinding;
    select.replaceChildren(...enabledNodes.map((node) => {
      const option = document.createElement('option');
      option.value = node.id;
      option.textContent = `${node.name} · ${node.kind === 'cloud' ? '云端' : node.kind === 'lan' ? '局域网' : '本机'}`;
      return option;
    }));
    const selected = enabledNodes.some((node) => node.id === state.comfy.agentNodeBindings[agent])
      ? state.comfy.agentNodeBindings[agent]
      : enabledNodes[0]?.id || '';
    state.comfy.agentNodeBindings[agent] = selected;
    select.value = selected;
    select.onchange = () => {
      state.comfy.agentNodeBindings[agent] = select.value;
      if (agent === 'character') syncLegacyComfyFieldsFromCharacterNode();
    };
  });
}

async function testGpuNode(node, status, button) {
  status.textContent = '正在检测节点、模型和参数…';
  status.className = 'gpu-node-test-status testing';
  button.disabled = true;
  try {
    const inventory = await window.desktopAgent.comfy.discover({ node: { ...node } });
    node.inventory = inventory;
    if (inventory.baseUrl) node.baseUrl = inventory.baseUrl;
    status.textContent = `连接成功 · ${inventory.checkpoints?.length || 0} 个模型`;
    status.className = 'gpu-node-test-status success';
    if (node.id === state.comfy.agentNodeBindings.character) syncLegacyComfyFieldsFromCharacterNode();
  } catch (error) {
    status.textContent = `检测失败：${error.message}`;
    status.className = 'gpu-node-test-status error';
  } finally {
    button.disabled = false;
  }
}

function renderGpuNodes() {
  const cards = state.comfy.nodes.map((node) => {
    const card = document.createElement('article');
    card.className = 'gpu-node-card';
    card.dataset.kind = node.kind;

    const header = document.createElement('header');
    const name = gpuNodeInput(node, 'name');
    name.maxLength = 80;
    name.setAttribute('aria-label', '节点名称');
    const badge = document.createElement('span');
    badge.className = 'gpu-node-badge';
    badge.textContent = node.kind === 'cloud' ? '云端' : node.kind === 'lan' ? '局域网' : '本机';
    header.append(name, badge);

    const grid = document.createElement('div');
    grid.className = 'gpu-node-grid';
    const kind = document.createElement('select');
    [
      ['local', '本机'],
      ['lan', '局域网电脑'],
      ['cloud', '云端 GPU']
    ].forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      kind.append(option);
    });
    kind.value = node.kind;
    kind.addEventListener('change', () => {
      node.kind = kind.value;
      node.autoDetect = node.kind === 'local' && node.autoDetect !== false;
      node.allowCloudAssets = node.kind === 'cloud' && Boolean(node.allowCloudAssets);
      renderGpuNodes();
    });
    const url = gpuNodeInput(node, 'baseUrl');
    url.placeholder = node.kind === 'cloud' ? 'https://gpu.example.com' : 'http://192.168.1.20:8188';
    const concurrency = gpuNodeInput(node, 'maxConcurrent', 'number');
    concurrency.min = '1';
    concurrency.max = '8';
    const timeout = gpuNodeInput(node, 'timeoutMinutes', 'number');
    timeout.min = '1';
    timeout.max = '120';
    const apiKey = gpuNodeInput(node, 'apiKey', 'password');
    apiKey.placeholder = node.hasApiKey ? '已加密保存，留空保持不变' : '可选';
    const apiKeyField = gpuNodeField('API Key', apiKey);
    apiKeyField.className = 'gpu-node-key';
    grid.append(
      gpuNodeField('类型', kind),
      gpuNodeField('服务地址', url),
      gpuNodeField('并发数', concurrency),
      gpuNodeField('超时（分钟）', timeout),
      apiKeyField
    );

    const options = document.createElement('div');
    options.className = 'gpu-node-options';
    const optionDefinitions = [
      ['enabled', '启用节点', node.enabled !== false],
      ['autoDetect', '自动发现本机端口', node.kind === 'local' && node.autoDetect !== false],
      ['allowCloudAssets', '允许向该云端传输任务资产', node.kind === 'cloud' && node.allowCloudAssets],
      ['clearApiKey', '清除已保存 Key', Boolean(node.clearApiKey)]
    ];
    optionDefinitions.forEach(([key, label, checked]) => {
      if (key === 'autoDetect' && node.kind !== 'local') return;
      if (key === 'allowCloudAssets' && node.kind !== 'cloud') return;
      const wrapper = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = checked;
      checkbox.disabled = key === 'clearApiKey' && !node.hasApiKey;
      checkbox.addEventListener('change', () => {
        node[key] = checkbox.checked;
        if (key === 'enabled') renderGpuAgentBindings();
        if (node.id === state.comfy.agentNodeBindings.character) syncLegacyComfyFieldsFromCharacterNode();
      });
      wrapper.append(checkbox, document.createTextNode(label));
      options.append(wrapper);
    });

    const footer = document.createElement('footer');
    footer.className = 'gpu-node-footer';
    const status = document.createElement('span');
    status.className = 'gpu-node-test-status';
    const actions = document.createElement('div');
    const test = document.createElement('button');
    test.type = 'button';
    test.className = 'secondary-button compact';
    test.textContent = '检测节点';
    test.addEventListener('click', () => testGpuNode(node, status, test));
    actions.append(test);
    if (state.comfy.nodes.length > 1) {
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'secondary-button compact danger';
      remove.textContent = '删除';
      remove.addEventListener('click', () => {
        state.comfy.nodes = state.comfy.nodes.filter((item) => item.id !== node.id);
        Object.keys(GPU_AGENT_LABELS).forEach((agent) => {
          if (state.comfy.agentNodeBindings[agent] === node.id) {
            state.comfy.agentNodeBindings[agent] = state.comfy.nodes.find((item) => item.enabled !== false)?.id
              || state.comfy.nodes[0]?.id
              || '';
          }
        });
        renderGpuNodes();
      });
      actions.append(remove);
    }
    footer.append(status, actions);
    card.append(header, grid, options, footer);
    return card;
  });
  elements.gpuNodeList.replaceChildren(...cards);
  renderGpuAgentBindings();
  syncLegacyComfyFieldsFromCharacterNode();
}

function openSettings() {
  const settings = state.settings;
  state.settingsProfiles = (settings?.apiProfiles || []).map((profile) => ({ ...profile, apiKey: '' }));
  if (!state.settingsProfiles.length) {
    state.settingsProfiles = [{
      id: crypto.randomUUID(), name: 'DeepSeek', apiBaseUrl: 'https://api.deepseek.com',
      model: 'deepseek-v4-flash', temperature: 0.7, apiKey: '', hasApiKey: false
    }];
  }
  state.agentBindings = { ...(settings?.agentBindings || {}) };
  state.comfy = normalizeRendererComfy(settings?.comfy || {});
  elements.characterStage3ViewMode.value = normalizedCharacterStage3ViewMode(settings);
  elements.qualityThresholdCharacter.value = boundedInteger(settings?.qualityThresholds?.character, 99, 1, 100);
  elements.qualityThresholdScene.value = boundedInteger(settings?.qualityThresholds?.scene, 85, 1, 100);
  elements.qualityThresholdProp.value = boundedInteger(settings?.qualityThresholds?.prop, 85, 1, 100);
  elements.comfyEnabled.checked = Boolean(state.comfy.enabled);
  elements.comfyGenerationMode.value = state.comfy.generationMode === 'manual' ? 'manual' : 'automatic';
  syncLegacyComfyFieldsFromCharacterNode();
  elements.scriptChunkConcurrency.value = settings?.scriptChunkConcurrency || 2;
  elements.workspaceRoot.value = settings?.workspace?.root || '';
  elements.projectFilesPath.value = settings?.workspace?.projects || '';
  elements.testScreenplaysPath.value = settings?.workspace?.testScreenplays || '';
  elements.testRunsPath.value = settings?.workspace?.testRuns || '';
  elements.workflowFilesPath.value = settings?.workspace?.workflows || '';
  elements.contextFilesPath.value = settings?.workspace?.context || '';
  elements.conversationFilesPath.value = settings?.workspace?.conversations || '';
  elements.diagnosticFilesPath.value = settings?.workspace?.diagnostics || '';
  elements.backendStatusDot.classList.toggle('ready', Boolean(settings?.backend?.ready));
  elements.backendStatusText.textContent = settings?.backend?.ready
    ? `运行正常 · ${settings.backend.api} · 仅本机 ${settings.backend.baseUrl}`
    : `未启动：${settings?.backend?.error || '未知原因'}；软件会保留现有功能并记录日志。`;
  elements.comfyStatus.textContent = '';
  renderGpuNodes();
  elements.systemPrompt.value = settings?.systemPrompt || '';
  elements.formError.textContent = '';
  elements.connectionStatus.textContent = '';
  elements.connectionStatus.className = 'connection-status';
  elements.configurationNotice.textContent = settings?.configurationNotice || '';
  renderApiProfiles();
  renderAgentBindings();
  renderAgentControl(settings?.promptControl || state.promptControl || { preferTemplates: true, templates: {} });
  renderWorkflowBindings(settings?.workflowBindings || {});
  const controlContainer = elements.agentControlForm;
  if (controlContainer && controlContainer.parentElement !== elements.settingsAgentControlHost) {
    elements.settingsAgentControlHost.append(controlContainer);
  }
  const memoryContainer = document.querySelector('.memory-container');
  if (memoryContainer && memoryContainer.parentElement !== elements.settingsMemoryHost) {
    elements.settingsMemoryHost.append(memoryContainer);
  }
  if (!elements.settingsDialog.open) elements.settingsDialog.showModal();
  if (elements.comfyEnabled.checked && elements.comfyAutoDetect.checked) {
    setTimeout(discoverComfy, 0);
  }
}

function renderComfyInventory(inventory) {
  if (!inventory) {
    elements.comfyInventory.classList.add('hidden');
    elements.comfyInventory.textContent = '';
    return;
  }
  elements.comfyInventory.classList.remove('hidden');
  const device = inventory.device?.name ? ` · ${inventory.device.name}` : '';
  elements.comfyInventory.textContent = [
    `${inventory.checkpoints?.length || 0} 个 checkpoint`,
    `${inventory.samplers?.length || 0} 个采样器`,
    `${inventory.schedulers?.length || 0} 个调度器${device}`,
    inventory.families?.length ? `模型族：${inventory.families.join('、')}` : ''
  ].filter(Boolean).join(' · ');
}

function comfyPayload() {
  syncCharacterNodeFromLegacyFields();
  const nodes = state.comfy.nodes.map((node) => ({
    id: node.id,
    name: node.name,
    kind: node.kind,
    enabled: node.enabled !== false,
    autoDetect: node.kind === 'local' && node.autoDetect !== false,
    baseUrl: node.baseUrl,
    apiKey: node.apiKey || '',
    clearApiKey: Boolean(node.clearApiKey),
    maxConcurrent: boundedInteger(node.maxConcurrent, 1, 1, 8),
    timeoutMinutes: boundedInteger(node.timeoutMinutes, 20, 1, 120),
    allowCloudAssets: node.kind === 'cloud' && Boolean(node.allowCloudAssets),
    inventory: node.inventory || null
  }));
  const primary = nodes.find((node) => node.id === state.comfy.agentNodeBindings.character) || nodes[0];
  return {
    enabled: elements.comfyEnabled.checked,
    generationMode: elements.comfyGenerationMode.value,
    nodes,
    agentNodeBindings: { ...state.comfy.agentNodeBindings },
    routingMode: 'manual',
    cloudTransferPolicy: 'explicit_per_node',
    // Backward-compatible aliases for older workspaces and tools.
    autoDetect: primary?.autoDetect !== false,
    baseUrl: primary?.baseUrl || '',
    apiKey: primary?.apiKey || '',
    clearApiKey: Boolean(primary?.clearApiKey),
    maxConcurrent: primary?.maxConcurrent || 1,
    timeoutMinutes: primary?.timeoutMinutes || 20,
    inventory: primary?.inventory || null
  };
}

async function discoverComfy() {
  elements.comfyStatus.textContent = '正在读取节点、模型和参数…';
  elements.comfyStatus.className = 'comfy-status testing';
  elements.discoverComfy.disabled = true;
  try {
    syncCharacterNodeFromLegacyFields();
    const node = characterGpuNode();
    if (!node) throw new Error('请先添加并为人物 Agent 选择 GPU 节点。');
    const inventory = await window.desktopAgent.comfy.discover({ node: { ...node } });
    node.inventory = inventory;
    if (inventory.baseUrl) node.baseUrl = inventory.baseUrl;
    syncLegacyComfyFieldsFromCharacterNode();
    elements.comfyStatus.textContent = `已在 ${inventory.baseUrl || elements.comfyBaseUrl.value} 识别 ${inventory.checkpoints.length} 个模型`;
    elements.comfyStatus.className = 'comfy-status success';
    renderComfyInventory(inventory);
  } catch (error) {
    elements.comfyStatus.textContent = `识别失败：${error.message}`;
    elements.comfyStatus.className = 'comfy-status error';
  } finally {
    elements.discoverComfy.disabled = false;
  }
}

function providerForProfile(profile) {
  if (profile.apiBaseUrl?.includes('deepseek.com')) return 'deepseek';
  if (profile.apiBaseUrl?.includes('openai.com')) return 'openai';
  return 'custom';
}

function applyProviderPreset(profile, provider) {
  if (provider === 'deepseek') {
    profile.apiBaseUrl = 'https://api.deepseek.com';
    profile.model = 'deepseek-v4-flash';
    if (!profile.name || profile.name.startsWith('API ')) profile.name = 'DeepSeek';
  } else if (provider === 'openai') {
    profile.apiBaseUrl = 'https://api.openai.com/v1';
    profile.model = 'gpt-5.4-mini';
    if (!profile.name || profile.name.startsWith('API ')) profile.name = 'OpenAI';
  }
}

async function testApiProfile(profile, status, button) {
  status.textContent = '正在测试连接…';
  status.className = 'api-profile-status testing';
  button.disabled = true;
  try {
    const result = await window.desktopAgent.settings.test({ profile });
    status.textContent = `连接成功：${result.provider} · ${result.model}`;
    status.className = 'api-profile-status success';
  } catch (error) {
    status.textContent = `连接失败：${error.message}`;
    status.className = 'api-profile-status error';
  } finally {
    button.disabled = false;
  }
}

function renderApiProfiles() {
  const cards = state.settingsProfiles.map((profile, index) => {
    const card = document.createElement('article');
    card.className = 'api-profile-card';
    card.dataset.profileId = profile.id;
    card.innerHTML = `
      <header>
        <span class="api-index">${index + 1}</span>
        <input class="api-profile-name" type="text" aria-label="连接名称" />
        <button class="api-remove-button" type="button">删除</button>
      </header>
      <div class="api-profile-grid">
        <label><span>服务商</span><select data-field="provider"><option value="deepseek">DeepSeek</option><option value="openai">OpenAI</option><option value="custom">自定义兼容接口</option></select></label>
        <label class="api-url-field"><span>API 地址</span><input data-field="apiBaseUrl" type="url" /></label>
        <label><span>模型 ID</span><input data-field="model" type="text" /></label>
        <label><span>温度</span><input data-field="temperature" type="number" min="0" max="2" step="0.1" /></label>
        <label class="api-key-field"><span>API Key</span><input data-field="apiKey" type="password" autocomplete="off" /></label>
      </div>
      <div class="api-profile-footer">
        <label class="api-clear-key"><input data-field="clearApiKey" type="checkbox" />清除已保存 Key</label>
        <span class="api-profile-status"></span>
        <button class="secondary-button compact api-test-button" type="button">测试此连接</button>
      </div>`;

    const nameInput = card.querySelector('.api-profile-name');
    nameInput.value = profile.name || `API ${index + 1}`;
    nameInput.addEventListener('input', () => {
      profile.name = nameInput.value;
      renderAgentBindings();
    });
    const providerSelect = card.querySelector('[data-field="provider"]');
    providerSelect.value = providerForProfile(profile);
    providerSelect.addEventListener('change', () => {
      applyProviderPreset(profile, providerSelect.value);
      renderApiProfiles();
      renderAgentBindings();
    });
    for (const field of ['apiBaseUrl', 'model', 'temperature', 'apiKey']) {
      const input = card.querySelector(`[data-field="${field}"]`);
      input.value = field === 'apiKey' ? '' : profile[field] ?? '';
      if (field === 'apiKey') {
        input.placeholder = profile.hasApiKey ? '已加密保存，留空保持不变' : '输入 API Key';
      }
      input.addEventListener('input', () => {
        profile[field] = field === 'temperature' ? Number(input.value) : input.value;
        if (field === 'model') renderAgentBindings();
      });
    }
    const clearKey = card.querySelector('[data-field="clearApiKey"]');
    clearKey.disabled = !profile.hasApiKey;
    clearKey.checked = Boolean(profile.clearApiKey);
    clearKey.addEventListener('change', () => { profile.clearApiKey = clearKey.checked; });
    card.querySelector('.api-remove-button').addEventListener('click', () => {
      state.settingsProfiles = state.settingsProfiles.filter((item) => item.id !== profile.id);
      renderApiProfiles();
      renderAgentBindings();
    });
    const status = card.querySelector('.api-profile-status');
    const testButton = card.querySelector('.api-test-button');
    testButton.addEventListener('click', () => testApiProfile(profile, status, testButton));
    return card;
  });
  elements.apiProfiles.replaceChildren(...cards);
}

function renderAgentBindings() {
  const validIds = new Set(state.settingsProfiles.map((profile) => profile.id));
  const fallback = state.settingsProfiles[0]?.id || '';
  document.querySelectorAll('[data-agent-binding]').forEach((select) => {
    const agent = select.dataset.agentBinding;
    if (!validIds.has(state.agentBindings[agent])) state.agentBindings[agent] = fallback;
    select.replaceChildren(...state.settingsProfiles.map((profile) => {
      const option = document.createElement('option');
      option.value = profile.id;
      option.textContent = `${profile.name || '未命名 API'} · ${profile.model || '未填写模型'}`;
      option.selected = option.value === state.agentBindings[agent];
      return option;
    }));
    select.disabled = state.settingsProfiles.length === 0;
    select.onchange = () => { state.agentBindings[agent] = select.value; };
  });
}

function closeSettings() {
  if (elements.settingsDialog.open) elements.settingsDialog.close();
}

function setWorkspace(workspace) {
  state.workspace = workspace;
  const scriptMode = workspace === 'script' || workspace === 'test';
  const controlMode = workspace === 'control';
  const memoryMode = workspace === 'memory';
  const chatMode = !scriptMode && !controlMode && !memoryMode;
  elements.chatWorkspace.classList.toggle('hidden', !chatMode);
  elements.scriptWorkspace.classList.toggle('hidden', !scriptMode);
  elements.controlWorkspace.classList.toggle('hidden', !controlMode);
  elements.memoryWorkspace.classList.toggle('hidden', !memoryMode);
  elements.chatWorkspaceButton.classList.toggle('active', chatMode);
  elements.scriptWorkspaceButton.classList.toggle('active', scriptMode);
  elements.testWorkspaceButton.classList.toggle('active', workspace === 'test');
  elements.scriptWorkspaceButton.classList.toggle('active', workspace === 'script');
  elements.controlWorkspaceButton.classList.toggle('active', controlMode);
  elements.memoryWorkspaceButton.classList.toggle('active', memoryMode);
  if (scriptMode) setScriptEnvironment(workspace === 'test' ? 'test' : 'formal');
}

function setScriptEnvironment(mode) {
  const normalized = mode === 'test' ? 'test' : 'formal';
  const changed = state.scriptMode !== normalized;
  if (changed) {
    const previousMode = state.scriptMode;
    captureActiveScriptSession();
    scheduleConversationSave(previousMode, 0);
  }
  state.scriptMode = normalized;
  if (changed) restoreScriptSessionState(normalized);
  const testMode = normalized === 'test';
  elements.scriptWorkspaceTitle.textContent = testMode ? '测试实验室' : '正式制作';
  elements.scriptWorkspaceSubtitle.textContent = testMode
    ? '独立测试流程；文本、资产、日志和上下文保留 72 小时，不进入正式记忆'
    : '发送剧本并与总控 Agent 对话，确认细节后开始多智能体制作';
  elements.scriptEnvironmentBadge.textContent = testMode ? '独立测试 · 72 小时' : '正式项目';
  elements.scriptEnvironmentBadge.className = `script-environment-badge ${testMode ? 'test' : 'formal'}`;
  elements.chooseScript.textContent = testMode ? '添加测试剧本' : '添加剧本';
  if (changed) {
    renderActiveScriptSession();
    if (!state.conversationSessionId) beginConversationSession(normalized);
    refreshConversationHistory(normalized).catch(() => null);
  }
}

async function beginConversationSession(mode = state.scriptMode, { forceNew = false } = {}) {
  const session = scriptSession(mode);
  if (session.conversationSessionId && !forceNew) return session.conversationSessionId;
  session.conversationSessionId = '';
  if (activeScriptSession(mode)) state.conversationSessionId = '';
  try {
    if (!forceNew && window.desktopAgent.conversation.list && window.desktopAgent.conversation.load) {
      try {
        const recent = await window.desktopAgent.conversation.list({ mode, surface: 'script', limit: 1 });
        if (recent[0]) {
          const restored = await loadConversationById(recent[0].id, mode, { skipPersist: true });
          if (restored) return restored.id;
        }
      } catch {}
    }
    const context = await window.desktopAgent.conversation.create({ mode, surface: 'script', title: '新对话' });
    session.conversationSessionId = context?.sessionId || '';
    session.conversationTitle = '新对话';
    if (activeScriptSession(mode)) state.conversationSessionId = session.conversationSessionId;
    await refreshConversationHistory(mode).catch(() => null);
    return session.conversationSessionId;
  } catch (error) {
    const message = `本地上下文服务暂不可用：${error.message}。普通对话仍可继续。`;
    session.workflowError = message;
    if (activeScriptSession(mode)) elements.workflowError.textContent = message;
    return '';
  }
}

function memoryDate(value) {
  if (!value) return '尚无运行记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN');
}

function memoryStat(label, value) {
  const item = document.createElement('div');
  const number = document.createElement('strong');
  const text = document.createElement('span');
  number.textContent = String(value ?? 0);
  text.textContent = label;
  item.append(number, text);
  return item;
}

function renderMemoryIndex(index) {
  state.memoryIndex = index;
  elements.memoryStats.replaceChildren(
    memoryStat('剧本根', index?.stats?.screenplays),
    memoryStat('剧本版本', index?.stats?.revisions),
    memoryStat('制作运行', index?.stats?.runs),
    memoryStat('摘要', index?.stats?.summaries)
  );
  const scripts = index?.screenplays || [];
  if (!scripts.length) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = index?.unavailable
      ? '本机安全存储不可用，记忆系统没有启动。现有制作功能仍可使用。'
      : '尚未归档剧本。首次导入剧本后会自动建立根分支。';
    elements.memoryScriptList.replaceChildren(empty);
    return;
  }
  const buttons = scripts.map((script) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'memory-script-item';
    button.classList.toggle('active', script.script_root_id === state.selectedMemoryScriptId);
    const title = document.createElement('strong');
    title.textContent = script.canonical_title;
    const counts = document.createElement('span');
    counts.textContent = `${script.revision_count} 个版本 · ${script.run_count} 次制作 · ${script.memory_count} 条摘要`;
    const status = document.createElement('small');
    status.textContent = `${script.latest_status || '未开始'} · ${memoryDate(script.latest_run_at || script.updated_at)}`;
    button.append(title, counts, status);
    button.addEventListener('click', () => selectMemoryScript(script.script_root_id));
    return button;
  });
  elements.memoryScriptList.replaceChildren(...buttons);
}

function memorySummaryCard(record) {
  const details = document.createElement('details');
  details.className = 'memory-summary-card';
  const heading = document.createElement('summary');
  const title = document.createElement('strong');
  title.textContent = record.title;
  const meta = document.createElement('span');
  meta.textContent = `${record.namespace}/${record.category} · ${memoryDate(record.created_at)}`;
  heading.append(title, meta);
  const hash = document.createElement('code');
  hash.textContent = record.summary_hash;
  const body = document.createElement('pre');
  body.textContent = JSON.stringify(record.summary, null, 2);
  details.append(heading, hash, body);
  return details;
}

function renderMemoryDetail(detail, searchRecords = null) {
  state.memoryDetail = detail;
  if (!detail) {
    const empty = document.createElement('div');
    empty.className = 'memory-empty';
    empty.textContent = '没有找到该剧本记忆。';
    elements.memoryDetail.replaceChildren(empty);
    return;
  }
  const header = document.createElement('section');
  header.className = 'memory-detail-header';
  const title = document.createElement('h2');
  title.textContent = detail.screenplay.canonical_title;
  const id = document.createElement('code');
  id.textContent = detail.screenplay.script_root_id;
  const meta = document.createElement('p');
  meta.textContent = `${detail.revisions.length} 个剧本版本 · ${detail.runs.length} 次制作运行`;
  header.append(title, id, meta);

  const revisions = document.createElement('section');
  revisions.className = 'memory-section';
  const revisionTitle = document.createElement('h3');
  revisionTitle.textContent = '剧本版本';
  revisions.append(revisionTitle, ...detail.revisions.map((revision) => {
    const row = document.createElement('article');
    const label = document.createElement('strong');
    label.textContent = `版本 ${revision.revision_number} · ${revision.source_name}`;
    const info = document.createElement('span');
    info.textContent = `${memoryDate(revision.imported_at)} · SHA-256 ${revision.content_sha256.slice(0, 16)}…`;
    row.append(label, info);
    return row;
  }));

  const runs = document.createElement('section');
  runs.className = 'memory-section';
  const runTitle = document.createElement('h3');
  runTitle.textContent = '制作运行';
  runs.append(runTitle, ...detail.runs.map((run) => {
    const row = document.createElement('article');
    const label = document.createElement('strong');
    label.textContent = `${run.run_type} · ${run.status}`;
    const info = document.createElement('span');
    info.textContent = `${memoryDate(run.started_at)} · ${run.run_id.slice(-12)}`;
    row.append(label, info);
    return row;
  }));

  const shortTerm = document.createElement('section');
  shortTerm.className = 'memory-section';
  const shortTermTitle = document.createElement('h3');
  shortTermTitle.textContent = '近期重要改动（7 天短期记忆）';
  const shortTermItems = detail.shortTerm || [];
  shortTerm.append(shortTermTitle, ...(shortTermItems.length
    ? shortTermItems.map((item) => {
        const row = document.createElement('article');
        const label = document.createElement('strong');
        label.textContent = item.content;
        const info = document.createElement('span');
        info.textContent = `${item.category} · 重要度 ${item.importance} · ${memoryDate(item.created_at)}`;
        row.append(label, info);
        return row;
      })
    : [Object.assign(document.createElement('p'), { textContent: '当前没有待保留的重要改动。' })]));

  const summaries = document.createElement('section');
  summaries.className = 'memory-section memory-summary-section';
  const summaryTitle = document.createElement('h3');
  summaryTitle.textContent = searchRecords ? `搜索结果（${searchRecords.length}）` : '当前有效摘要';
  const records = searchRecords || detail.summaries || [];
  summaries.append(summaryTitle, ...(records.length
    ? records.map(memorySummaryCard)
    : [Object.assign(document.createElement('p'), { textContent: '没有匹配的摘要。' })]));
  elements.memoryDetail.replaceChildren(header, revisions, runs, shortTerm, summaries);
}

async function selectMemoryScript(scriptRootId) {
  state.selectedMemoryScriptId = scriptRootId;
  if (state.memoryIndex) renderMemoryIndex(state.memoryIndex);
  elements.memoryStatus.textContent = '正在读取加密记忆摘要…';
  try {
    const detail = await window.desktopAgent.memory.detail(scriptRootId);
    renderMemoryDetail(detail);
    elements.memoryStatus.textContent = '';
  } catch (error) {
    elements.memoryStatus.textContent = `读取失败：${error.message}`;
  }
}

async function loadMemoryWorkspace() {
  elements.memoryStatus.textContent = '正在读取本地记忆索引…';
  try {
    const index = await window.desktopAgent.memory.list();
    renderMemoryIndex(index);
    elements.memoryStatus.textContent = '';
    const preferred = state.selectedMemoryScriptId || index.screenplays?.[0]?.script_root_id;
    if (preferred) await selectMemoryScript(preferred);
  } catch (error) {
    elements.memoryStatus.textContent = `记忆索引读取失败：${error.message}`;
  }
}

function renderWorkflowBindings(bindings) {
  for (const agent of ['character', 'scene', 'prop']) {
    const binding = bindings?.[agent];
    const target = document.querySelector(`#${agent}-workflow-status`);
    if (!target) continue;
    if (!binding) {
      target.textContent = '未导入，使用内置默认';
      target.className = '';
      continue;
    }
    const missing = binding.missingNodes?.length ? ` · 缺少 ${binding.missingNodes.join('、')}` : '';
    target.textContent = binding.compatible
      ? `${binding.name} · ${binding.source === 'comfy-local-match' ? '已匹配 ComfyUI 本机文件' : '软件托管副本'} · ${binding.sha256.slice(0, 12)}`
      : `${binding.name} · 当前回退内置默认${missing}`;
    target.className = binding.compatible ? 'success' : 'warning';
  }
}

async function importAgentWorkflow(agent, button) {
  button.disabled = true;
  elements.workflowImportStatus.textContent = `正在检查 ${agent} 工作流节点与本机 ComfyUI…`;
  elements.workflowImportStatus.className = 'comfy-status testing';
  try {
    const result = await window.desktopAgent.comfy.importWorkflow(agent);
    if (!result) {
      elements.workflowImportStatus.textContent = '';
      return;
    }
    state.settings.workflowBindings = {
      ...(state.settings.workflowBindings || {}),
      [agent]: result.binding
    };
    renderWorkflowBindings(state.settings.workflowBindings);
    elements.workflowImportStatus.textContent = result.binding.compatible
      ? '导入完成：节点已匹配，后续该 Agent 优先使用此工作流。'
      : `导入已保存，但缺少节点：${result.binding.missingNodes.join('、')}。当前安全回退内置默认。`;
    elements.workflowImportStatus.className = result.binding.compatible ? 'comfy-status success' : 'comfy-status error';
  } catch (error) {
    elements.workflowImportStatus.textContent = `导入失败：${error.message}`;
    elements.workflowImportStatus.className = 'comfy-status error';
  } finally {
    button.disabled = false;
  }
}

function activateSettingsCategory(category) {
  document.querySelectorAll('[data-settings-category]').forEach((button) => {
    button.classList.toggle('active', button.dataset.settingsCategory === category);
  });
  document.querySelectorAll('[data-settings-pane]').forEach((pane) => {
    pane.classList.toggle('active', pane.dataset.settingsPane === category);
  });
  if (category === 'memory') loadMemoryWorkspace();
}

function activateSettingsSubcategory(button) {
  const pane = button.closest('[data-settings-pane]');
  if (!pane) return;
  const target = button.dataset.settingsSubcategory;
  pane.querySelectorAll('[data-settings-subcategory]').forEach((candidate) => candidate.classList.toggle('active', candidate === button));
  pane.querySelectorAll('[data-settings-subpane]').forEach((subpane) => subpane.classList.toggle('hidden', subpane.dataset.settingsSubpane !== target));
}

async function searchMemory() {
  if (!state.selectedMemoryScriptId) {
    elements.memoryStatus.textContent = '请先选择一个剧本根分支。';
    return;
  }
  const query = elements.memorySearch.value.trim();
  elements.memoryStatus.textContent = '正在检索分类摘要与哈希…';
  try {
    const result = await window.desktopAgent.memory.search({
      scriptRootId: state.selectedMemoryScriptId,
      query,
      limit: 30
    });
    renderMemoryDetail(state.memoryDetail, result.records || []);
    elements.memoryStatus.textContent = result.records?.length
      ? `找到 ${result.records.length} 条相关摘要。`
      : '没有匹配摘要；本次查询不会写入数据库。';
  } catch (error) {
    elements.memoryStatus.textContent = `搜索失败：${error.message}`;
  }
}

function byteLabel(value) {
  const bytes = Number(value || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return '未知';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function healthCard(title, ok, detail) {
  const card = document.createElement('article');
  card.className = `system-health-card ${ok ? 'ready' : 'warning'}`;
  const heading = document.createElement('strong');
  heading.textContent = `${ok ? '●' : '△'} ${title}`;
  const copy = document.createElement('span');
  copy.textContent = detail;
  card.append(heading, copy);
  return card;
}

async function resumeTask(runId, button) {
  button.disabled = true;
  elements.diagnosticStatus.textContent = '正在准备安全续跑…';
  try {
    const prepared = await window.desktopAgent.tasks.resume(runId);
    if (!prepared.started) {
      elements.diagnosticStatus.textContent = prepared.message;
      return;
    }
    setWorkspace('script');
    await loadConversationById(prepared.conversationId, 'formal', { skipPersist: true });
    state.script = prepared.script;
    state.screenplayResult = prepared.previousResult || state.screenplayResult;
    state.scriptRequestId = prepared.requestId;
    const session = scriptSession('formal');
    session.script = state.script;
    session.screenplayResult = state.screenplayResult;
    session.scriptRequestId = prepared.requestId;
    session.progress = {
      visible: true,
      title: '正在从安全阶段重新开始',
      message: prepared.message,
      percent: 1
    };
    renderActiveScriptSession();
    window.desktopAgent.script.start({
      requestId: prepared.requestId,
      scriptId: prepared.script.id,
      styleBrief: prepared.styleBrief
    });
    elements.diagnosticStatus.textContent = `已创建续跑任务；原任务 ${prepared.previousRunId.slice(-8)} 保留为中断记录。`;
  } catch (error) {
    elements.diagnosticStatus.textContent = `续跑准备失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
}

function renderTaskList(tasks) {
  const statusFilter = elements.taskStatusFilter?.value || 'all';
  const typeFilter = elements.taskTypeFilter?.value || 'all';
  const query = String(elements.diagnosticSearch?.value || '').trim().toLowerCase();
  const recent = (tasks || [])
    .filter((task) => statusFilter === 'all' || task.status === statusFilter)
    .filter((task) => typeFilter === 'all' || task.runType === typeFilter)
    .filter((task) => !query || [
      task.title, task.sourceName, task.runId, task.status, task.runType,
      task.lastCheckpoint?.stage, task.error?.message
    ].some((value) => String(value || '').toLowerCase().includes(query)))
    .slice(0, 30);
  elements.taskList.replaceChildren(...recent.map((task) => {
    const row = document.createElement('article');
    row.className = `task-row ${task.status || ''}`;
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${task.title || task.sourceName || '未命名剧本'} · ${task.runType === 'generation' ? '图片生成' : '剧本分析'}`;
    const badge = document.createElement('span');
    badge.className = 'task-status';
    badge.textContent = task.status || 'unknown';
    title.append(badge);
    const detail = document.createElement('small');
    const checkpoint = task.lastCheckpoint
      ? `${task.lastCheckpoint.stage || '未知阶段'} · ${Number(task.lastCheckpoint.percent || 0)}%`
      : '尚无检查点';
    detail.textContent = `${memoryDate(task.startedAt)} · ${checkpoint}${task.error?.message ? ` · ${task.error.message}` : ''}`;
    copy.append(title, detail);
    row.append(copy);
    if (task.resumable) {
      const resume = document.createElement('button');
      resume.className = 'secondary-button compact';
      resume.type = 'button';
      resume.textContent = '安全续跑';
      resume.addEventListener('click', () => resumeTask(task.runId, resume));
      row.append(resume);
    }
    return row;
  }));
  if (!recent.length) {
    const empty = document.createElement('p');
    empty.className = 'configuration-notice';
    empty.textContent = '当前还没有正式制作任务。';
    elements.taskList.append(empty);
  }
}

function renderDiagnosticErrors(errors) {
  const query = String(elements.diagnosticSearch?.value || '').trim().toLowerCase();
  const recentErrors = (errors || []).filter((error) => !query || [
    error.event,
    error.timestamp,
    error.data?.error?.message,
    error.data?.message
  ].some((value) => String(value || '').toLowerCase().includes(query)));
  elements.diagnosticErrorList.replaceChildren(...recentErrors.map((error) => {
    const item = document.createElement('article');
    const event = document.createElement('strong');
    event.textContent = error.event || 'unknown.error';
    const at = document.createElement('small');
    const detail = error.data?.error?.message || error.data?.message || '';
    at.textContent = `${memoryDate(error.timestamp)}${detail ? ` · ${String(detail).slice(0, 180)}` : ''}`;
    item.append(event, at);
    return item;
  }));
  if (!recentErrors.length) {
    const empty = document.createElement('p');
    empty.className = 'configuration-notice';
    empty.textContent = query ? '没有匹配的错误事件。' : '最近日志中没有错误事件。';
    elements.diagnosticErrorList.append(empty);
  }
}

async function loadSystemHealth({ refreshComfy = false } = {}) {
  if (!window.desktopAgent.system?.health) return;
  elements.refreshSystemHealth.disabled = true;
  elements.diagnosticStatus.textContent = '正在读取本地运行状态…';
  try {
    const [report, tasks] = await Promise.all([
      window.desktopAgent.system.health({ refreshComfy }),
      window.desktopAgent.tasks.list()
    ]);
    const backend = report.services?.backend || {};
    const comfy = report.services?.comfy || {};
    const models = report.services?.models || {};
    const disk = report.storage?.disk || {};
    const logs = report.logs || {};
    const maintenance = report.maintenance || {};
    const comfyNodeSummary = (comfy.nodes || [])
      .filter((node) => node.enabled && node.assigned)
      .map((node) => `${node.name}:${node.ready ? '正常' : node.error || '未识别'}`)
      .join('；');
    elements.systemHealthSummary.replaceChildren(
      healthCard('FastAPI 上下文服务', Boolean(backend.ready || backend.ok), backend.ready || backend.ok ? `仅本机运行 · ${backend.baseUrl || '127.0.0.1'}` : backend.error || '不可用'),
      healthCard('大模型接口配置', Number(models.configured || 0) > 0, `${models.configured || 0}/${models.total || 0} 条连接配置完整 · 连通性需在“模型与 API”中主动测试`),
      healthCard(
        'GPU 工作节点',
        !comfy.enabled || comfy.ready,
        !comfy.enabled
          ? '当前未启用'
          : `${comfy.assignedNodeCount || 0}/${comfy.nodeCount || 0} 个节点被分配 · 共识别 ${comfy.checkpoints || 0} 个模型${comfyNodeSummary ? ` · ${comfyNodeSummary}` : ''}`
      ),
      healthCard('加密项目记忆', !report.memory?.unavailable, report.memory?.unavailable ? '记忆服务不可用' : `${report.memory.screenplays || 0} 个剧本 · ${report.memory.runs || 0} 次运行 · ${report.memory.summaries || 0} 个摘要`),
      healthCard('工作目录与磁盘', Boolean(report.storage?.workspace?.ok && disk.ok), disk.ok ? `可用 ${byteLabel(disk.availableBytes)} / 共 ${byteLabel(disk.totalBytes)}` : disk.error || '无法读取磁盘状态'),
      healthCard(
        '对话持久化',
        report.conversations?.available !== false,
        report.conversations?.available === false
          ? report.conversations?.error || '加密会话存储不可用'
          : `正式 ${report.conversations?.formal || 0} 条 · 测试 ${report.conversations?.test || 0} 条（72小时）`
      ),
      healthCard(
        '维护恢复点',
        Number(maintenance.backupCount || 0) > 0,
        maintenance.latestBackup
          ? `${maintenance.backupCount} 份 · 最近 ${memoryDate(maintenance.latestBackup.createdAt)} · ${maintenance.latestBackup.fileCount || 0} 个关键文件`
          : '尚未创建维护备份'
      ),
      healthCard('系统日志', Number(logs.counts?.error || 0) === 0, `${logs.files?.length || 0} 个日志文件 · 错误 ${logs.counts?.error || 0} · 警告 ${logs.counts?.warn || 0}`)
    );
    state.diagnosticTasks = tasks || [];
    state.diagnosticErrors = logs.recentErrors || [];
    renderDiagnosticErrors(state.diagnosticErrors);
    renderTaskList(state.diagnosticTasks);
    elements.diagnosticStatus.textContent = `状态生成于 ${memoryDate(report.generatedAt)}；诊断数据已脱敏。`;
  } catch (error) {
    elements.diagnosticStatus.textContent = `健康检查失败：${error.message}`;
  } finally {
    elements.refreshSystemHealth.disabled = false;
  }
}

async function createMaintenanceBackup() {
  elements.createMaintenanceBackup.disabled = true;
  elements.maintenanceBackupStatus.textContent = '正在创建一致性的关键数据快照…';
  try {
    const result = await window.desktopAgent.system.createMaintenanceBackup();
    const warning = result.warnings?.length ? `；警告：${result.warnings.join('；')}` : '';
    elements.maintenanceBackupStatus.textContent =
      `维护备份已创建：${result.id} · ${result.fileCount} 个文件 · ${byteLabel(result.totalBytes)}${warning}`;
    await loadSystemHealth();
  } catch (error) {
    elements.maintenanceBackupStatus.textContent = `维护备份失败：${error.message}`;
  } finally {
    elements.createMaintenanceBackup.disabled = false;
  }
}

async function exportDiagnostic() {
  elements.exportDiagnostic.disabled = true;
  try {
    const result = await window.desktopAgent.system.exportDiagnostic();
    await window.desktopAgent.clipboard.write(result.filePath);
    elements.diagnosticStatus.textContent = `脱敏诊断已保存，路径已复制：${result.filePath}`;
  } catch (error) {
    elements.diagnosticStatus.textContent = `诊断导出失败：${error.message}`;
  } finally {
    elements.exportDiagnostic.disabled = false;
  }
}

function renderAgentControl(promptControl) {
  state.promptControl = promptControl;
  elements.preferPromptTemplates.checked = promptControl?.preferTemplates !== false;
  elements.characterPromptTemplate.value = promptControl?.templates?.character || '';
  elements.scenePromptTemplate.value = promptControl?.templates?.scene || '';
  elements.propPromptTemplate.value = promptControl?.templates?.prop || '';
}

async function openAgentControl() {
  setWorkspace('control');
  elements.agentControlStatus.textContent = '正在读取本机模板…';
  try {
    renderAgentControl(await window.desktopAgent.agentControl.get());
    elements.agentControlStatus.textContent = '';
  } catch (error) {
    elements.agentControlStatus.textContent = `读取失败：${error.message}`;
  }
}

async function saveAgentControl(event) {
  event.preventDefault();
  const button = elements.agentControlForm.querySelector('[type="submit"]');
  button.disabled = true;
  elements.agentControlStatus.textContent = '正在保存…';
  try {
    const saved = await window.desktopAgent.agentControl.save({
      preferTemplates: elements.preferPromptTemplates.checked,
      templates: {
        character: elements.characterPromptTemplate.value,
        scene: elements.scenePromptTemplate.value,
        prop: elements.propPromptTemplate.value
      }
    });
    renderAgentControl(saved);
    state.settings.promptControl = saved;
    elements.agentControlStatus.textContent = '已保存。下一次资产分析会使用这些控制规则。';
  } catch (error) {
    elements.agentControlStatus.textContent = `保存失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
}

async function resetAgentControl() {
  renderAgentControl(await window.desktopAgent.agentControl.defaults());
  elements.agentControlStatus.textContent = '已载入默认模板；点击保存后生效。';
}

function autoResizeInput() {
  elements.messageInput.style.height = 'auto';
  elements.messageInput.style.height = `${Math.min(elements.messageInput.scrollHeight, 150)}px`;
  updateSendButton();
}

function updateSendButton() {
  const streaming = Boolean(state.activeRequestId);
  elements.sendButton.classList.toggle('streaming', streaming);
  elements.sendButton.disabled = !streaming && !elements.messageInput.value.trim();
  elements.sendButton.setAttribute('aria-label', streaming ? '停止生成' : '发送');
}

function scrollToBottom() {
  requestAnimationFrame(() => { elements.chatScroll.scrollTop = elements.chatScroll.scrollHeight; });
}

function isNearBottom(element, threshold = 96) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= threshold;
}

function enableScrollNavigation(element) {
  element.addEventListener('wheel', (event) => {
    const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 18
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1;
    element.scrollTop += event.deltaY * scale;
    event.preventDefault();
  }, { passive: false });
  element.addEventListener('keydown', (event) => {
    const page = Math.max(120, element.clientHeight * 0.82);
    const moves = {
      ArrowDown: 48,
      ArrowUp: -48,
      PageDown: page,
      PageUp: -page,
      Home: -element.scrollHeight,
      End: element.scrollHeight
    };
    if (!(event.key in moves)) return;
    element.scrollTop += moves[event.key];
    event.preventDefault();
  });
}

function appendFormattedText(container, text) {
  text.split(/```/).forEach((block, index) => {
    if (index % 2 === 0) return container.append(document.createTextNode(block));
    const firstBreak = block.indexOf('\n');
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = (firstBreak >= 0 ? block.slice(firstBreak + 1) : block).replace(/\n$/, '');
    pre.append(code);
    container.append(pre);
  });
}

function createMessageElement(message) {
  const article = document.createElement('article');
  article.className = `message ${message.role}`;
  article.dataset.id = message.id;
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.textContent = message.role === 'user' ? '你' : 'AI';
  const body = document.createElement('div');
  body.className = 'message-body';
  const meta = document.createElement('div');
  meta.className = 'message-meta';
  meta.textContent = message.role === 'user' ? 'YOU' : state.settings?.model || 'AGENT';
  const content = document.createElement('div');
  content.className = 'message-content';
  if (message.error) content.classList.add('error-message');
  if (message.pending && !message.content) {
    const typing = document.createElement('div');
    typing.className = 'typing-indicator';
    typing.innerHTML = '<span></span><span></span><span></span>';
    content.append(typing);
  } else appendFormattedText(content, message.content);
  body.append(meta, content);
  if (message.settingsAction) body.append(settingsActionButton());
  article.append(avatar, body);
  return article;
}

function renderMessages() {
  const shouldFollow = isNearBottom(elements.chatScroll);
  elements.messages.replaceChildren(...state.messages.map(createMessageElement));
  elements.emptyState.classList.toggle('hidden', state.messages.length > 0);
  if (shouldFollow) scrollToBottom();
}

function updateAssistantMessage(requestId, updater) {
  const message = state.messages.find((item) => item.requestId === requestId);
  if (!message) return;
  updater(message);
  renderMessages();
}

function finishRequest(requestId) {
  if (state.activeRequestId !== requestId) return;
  state.activeRequestId = null;
  updateSendButton();
  elements.messageInput.focus();
}

function setConversationTitle(text) {
  const title = text.replace(/\s+/g, ' ').trim().slice(0, 18) || '新对话';
  elements.conversationTitle.textContent = title;
  elements.pageTitle.textContent = title;
}

function sendMessage(preset) {
  if (state.activeRequestId) return window.desktopAgent.chat.cancel(state.activeRequestId);
  const content = (preset ?? elements.messageInput.value).trim();
  if (!content) return;
  if (!settingsReady(state.settings, ['chat'])) {
    if (state.messages.length === 0) setConversationTitle(content);
    state.messages.push(
      { id: crypto.randomUUID(), role: 'user', content },
      {
        id: crypto.randomUUID(), role: 'assistant', settingsAction: true,
        content: settingsGuidance(state.settings, ['chat'], '发送消息')
      }
    );
    elements.messageInput.value = '';
    autoResizeInput();
    renderMessages();
    scrollToBottom();
    return;
  }
  if (state.messages.length === 0) setConversationTitle(content);
  const requestId = crypto.randomUUID();
  state.messages.push(
    { id: crypto.randomUUID(), role: 'user', content },
    { id: crypto.randomUUID(), requestId, role: 'assistant', content: '', pending: true }
  );
  state.activeRequestId = requestId;
  elements.messageInput.value = '';
  autoResizeInput();
  renderMessages();
  scrollToBottom();
  updateSendButton();
  const apiMessages = state.messages
    .filter((message) => !message.pending || message.role === 'user')
    .filter((message) => !message.error)
    .map(({ role, content: messageContent }) => ({ role, content: messageContent }));
  window.desktopAgent.chat.start({ requestId, messages: apiMessages });
}

function resetChat() {
  if (state.activeRequestId) window.desktopAgent.chat.cancel(state.activeRequestId);
  state.activeRequestId = null;
  state.messages = [];
  elements.conversationTitle.textContent = '新的想法';
  elements.pageTitle.textContent = '新对话';
  elements.messageInput.value = '';
  autoResizeInput();
  renderMessages();
  resetScriptSession();
  setWorkspace(state.scriptMode === 'test' ? 'test' : 'script');
  beginConversationSession(state.scriptMode);
  elements.scriptReply.focus();
}

function formatNumber(value) {
  return new Intl.NumberFormat('zh-CN').format(value);
}

function clearScriptWorkflow(keepConversation = false) {
  state.styleConsultation = null;
  state.selectedStyle = null;
  state.screenplayResult = null;
  state.scriptChatRequestId = null;
  if (!keepConversation) state.scriptConversation = [];
  state.selectedGenerationTasks = new Set();
  state.manualGenerationRequestId = null;
  elements.styleCard.classList.add('hidden');
  elements.progressCard.classList.add('hidden');
  elements.resultsSection.classList.add('hidden');
  elements.manualGenerationActions.classList.add('hidden');
  elements.qualityDelivery.classList.add('hidden');
  elements.projectRunReport.classList.add('hidden');
  elements.projectRunSummary.textContent = '';
  elements.projectRunPath.textContent = '';
  elements.testRunReport.classList.add('hidden');
  elements.testRunSummary.textContent = '';
  elements.testRunPath.textContent = '';
  elements.workflowError.textContent = '';
  if (!keepConversation) elements.scriptFollowupMessages.replaceChildren();
  document.querySelectorAll('.style-response-message').forEach((message) => message.remove());
  if (!keepConversation) elements.scriptReply.value = '';
  elements.scriptReply.disabled = false;
  elements.scriptSend.disabled = !elements.scriptReply.value.trim() && !state.script;
}

function resetScriptSession() {
  if (state.scriptRequestId) scriptBridge().cancel(state.scriptRequestId);
  if (state.scriptChatRequestId) scriptBridge().cancel(state.scriptChatRequestId);
  state.script = null;
  state.scriptRequestId = null;
  state.scriptChatRequestId = null;
  if (state.unifiedRequestId) window.desktopAgent.conversation.cancel(state.unifiedRequestId);
  state.unifiedRequestId = null;
  clearScriptWorkflow();
  elements.uploadCard.classList.remove('hidden');
  elements.fileCard.classList.add('hidden');
  elements.pendingAttachment.classList.add('hidden');
  elements.scriptModeBadge.classList.add('hidden');
  elements.scriptReply.placeholder = '输入制作要求，也可以先添加剧本附件…';
  const session = scriptSession();
  session.attachmentCommitted = false;
  session.styleResponses = [];
  session.progress = null;
  captureActiveScriptSession();
}

function removePendingScript() {
  if (state.scriptRequestId || state.scriptChatRequestId || state.unifiedRequestId) return;
  state.script = null;
  scriptSession().attachmentCommitted = false;
  clearScriptWorkflow(true);
  elements.uploadCard.classList.remove('hidden');
  elements.fileCard.classList.add('hidden');
  elements.pendingAttachment.classList.add('hidden');
  elements.scriptReply.placeholder = '直接输入消息，也可以随时添加剧本附件…';
  renderScriptConversation();
}

function scrollScriptToBottom() {
  requestAnimationFrame(() => {
    elements.scriptChatScroll.scrollTop = elements.scriptChatScroll.scrollHeight;
  });
}

function scriptExtensionLabel(script) {
  return {
    '.fountain': 'FTN', '.markdown': 'MD', '.md': 'MD', '.docx': 'DOCX', '.fdx': 'FDX', '.txt': 'TXT'
  }[script.extension] || script.extension.replace('.', '').slice(0, 4).toUpperCase();
}

function renderSelectedScript(script, pending = true) {
  const extensionLabel = scriptExtensionLabel(script);
  elements.uploadCard.classList.add('hidden');
  elements.fileExtension.textContent = extensionLabel;
  elements.fileName.textContent = script.name;
  const testRun = isTestScript(script)
    ? ` · 独立测试 ${script.testRunId} · 72 小时后清理`
    : '';
  const memoryBranch = isTestScript(script)
    ? ''
    : script.scriptRootId
      ? ` · 记忆版本 ${script.revisionNumber}${script.hasPreviousResult ? ' · 已有历史制作记录' : ''}`
      : script.memoryWarning ? ' · 记忆暂不可用' : '';
  elements.fileMeta.textContent = `${formatNumber(script.characters)} 字符 · ${formatNumber(script.lines)} 行 · ${script.estimatedChunks} 个切片 · 约 ${script.estimatedChunks + 4} 次模型调用${memoryBranch}${testRun}`;
  elements.scriptModeBadge.classList.toggle('hidden', !isTestScript(script));
  elements.scriptModeBadge.textContent = isTestScript(script) ? '独立测试 · 不写入长期记忆' : '';
  elements.pendingFileExtension.textContent = extensionLabel;
  elements.pendingFileName.textContent = script.name;
  elements.pendingFileMeta.textContent = `${formatNumber(script.characters)} 字符 · ${script.estimatedChunks} 个切片${isTestScript(script) ? ' · 72 小时隔离' : ''}`;
  elements.pendingAttachment.classList.toggle('hidden', !pending);
  elements.fileCard.classList.toggle('hidden', pending);
}

function appendStyleResponseNode(text) {
  const article = document.createElement('article');
  article.className = 'script-message user style-response-message';
  const avatar = document.createElement('div');
  avatar.className = 'script-avatar';
  avatar.textContent = '你';
  const bubble = document.createElement('div');
  bubble.className = 'script-bubble text-response-bubble';
  bubble.textContent = text;
  article.append(avatar, bubble);
  const responses = document.querySelectorAll('.style-response-message');
  const anchor = responses.length ? responses[responses.length - 1] : elements.styleCard;
  anchor.insertAdjacentElement('afterend', article);
}

function renderActiveScriptSession() {
  const session = scriptSession();
  elements.styleCard.classList.add('hidden');
  elements.styleLoading.classList.add('hidden');
  elements.styleContent.classList.add('hidden');
  elements.progressCard.classList.add('hidden');
  elements.resultsSection.classList.add('hidden');
  elements.qualityDelivery.classList.add('hidden');
  elements.manualGenerationActions.classList.add('hidden');
  elements.projectRunReport.classList.add('hidden');
  elements.testRunReport.classList.add('hidden');
  document.querySelectorAll('.style-response-message').forEach((message) => message.remove());
  elements.resultList.replaceChildren();
  elements.workflowError.textContent = session.workflowError || '';
  elements.scriptReply.value = session.draft || '';
  elements.scriptReply.style.height = 'auto';

  if (state.script) {
    renderSelectedScript(state.script, !session.attachmentCommitted);
  } else {
    elements.uploadCard.classList.remove('hidden');
    elements.fileCard.classList.add('hidden');
    elements.pendingAttachment.classList.add('hidden');
    elements.scriptModeBadge.classList.add('hidden');
  }

  renderScriptConversation();
  if (state.styleConsultation) {
    elements.styleCard.classList.remove('hidden');
    renderStyleConsultation();
  }
  session.styleResponses.forEach(appendStyleResponseNode);

  if (session.progress?.visible || state.scriptRequestId || state.manualGenerationRequestId) {
    elements.progressCard.classList.remove('hidden');
    elements.progressTitle.textContent = session.progress?.title || '正在处理当前任务';
    elements.progressMessage.textContent = session.progress?.message || '任务仍在后台运行…';
    elements.progressBar.style.width = `${session.progress?.percent || state.maxProgress || 2}%`;
    elements.cancelAnalysis.classList.toggle('hidden', !state.scriptRequestId && !state.manualGenerationRequestId);
  }

  if (state.screenplayResult) {
    const resultTab = session.resultTab;
    const qualityFilter = session.qualityFilter;
    showScreenplayResult(state.screenplayResult);
    state.resultTab = resultTab;
    state.qualityFilter = qualityFilter;
    session.resultTab = resultTab;
    session.qualityFilter = qualityFilter;
    renderResultTab();
  }

  const busy = Boolean(state.scriptRequestId || state.scriptChatRequestId || state.unifiedRequestId);
  elements.scriptReply.disabled = Boolean(state.scriptRequestId || state.scriptChatRequestId || state.unifiedRequestId);
  elements.scriptSend.classList.toggle('streaming', Boolean(state.scriptChatRequestId || state.unifiedRequestId));
  elements.scriptSend.setAttribute('aria-label', state.scriptChatRequestId || state.unifiedRequestId ? '停止回复' : '发送消息');
  elements.scriptSend.disabled = !busy && !elements.scriptReply.value.trim() && !state.script;
  elements.scriptReply.placeholder = state.screenplayResult
    ? '继续问总控 Agent，或提出需要调整的提示词…'
    : state.styleConsultation
      ? '回复你想要的视觉风格，或点击上面的快捷选项…'
      : state.script
        ? '可继续输入风格、受众、写实程度等要求，发送后总控会先询问缺失细节…'
        : '直接输入消息，也可以随时添加剧本附件…';
  requestAnimationFrame(() => { elements.scriptChatScroll.scrollTop = session.scrollTop || 0; });
}

async function chooseScript(testMode = state.scriptMode === 'test') {
  setWorkspace(testMode ? 'test' : 'script');
  const activeBridge = scriptBridge();
  if (state.scriptRequestId) activeBridge.cancel(state.scriptRequestId);
  if (state.scriptChatRequestId) activeBridge.cancel(state.scriptChatRequestId);
  elements.chooseScript.disabled = true;
  elements.chooseTestScript.disabled = true;
  elements.changeScript.disabled = true;
  elements.workflowError.textContent = '';
  try {
    const bridge = testMode ? window.desktopAgent.testScript : window.desktopAgent.script;
    const script = await bridge.choose({ contextSessionId: state.conversationSessionId });
    if (!script) return;
    state.script = script;
    const session = scriptSession();
    session.conversationTitle = script.title || script.name || session.conversationTitle;
    session.attachmentCommitted = false;
    session.styleResponses = [];
    session.progress = null;
    clearScriptWorkflow(true);
    renderSelectedScript(script, true);
    const warnings = [script.memoryWarning, script.projectWorkspaceWarning, script.contextWarning].filter(Boolean);
    if (warnings.length) elements.workflowError.textContent = warnings.join(' ');
    scrollScriptToBottom();
    if (!isTestScript(script) && script.hasPreviousResult) {
      const previous = await bridge.latestResult(script.id, state.conversationSessionId);
      if (previous) {
        state.screenplayResult = previous;
        showScreenplayResult(previous);
        state.scriptConversation.push({
          id: crypto.randomUUID(),
          role: 'assistant',
          content: `【已恢复历史制作】已从《${script.title}》同一记忆分支恢复 ${memoryDate(script.latestRunAt)} 的结果。你可以继续询问进度或重新选择剧本开始新一轮分析。`
        });
        renderScriptConversation();
        elements.pendingAttachment.classList.add('hidden');
        elements.fileCard.classList.remove('hidden');
        scheduleConversationSave(state.scriptMode, 0);
        refreshConversationHistory(state.scriptMode).catch(() => null);
        return;
      }
    }
    elements.scriptReply.disabled = false;
    elements.scriptReply.placeholder = '可继续输入风格、受众、写实程度等要求，发送后总控会先询问缺失细节…';
    elements.scriptSend.disabled = !elements.scriptReply.value.trim() && !state.script;
    elements.scriptReply.focus();
    scheduleConversationSave(state.scriptMode, 0);
    refreshConversationHistory(state.scriptMode).catch(() => null);
  } catch (error) {
    elements.workflowError.textContent = error.message || '读取剧本失败。';
  } finally {
    elements.chooseScript.disabled = false;
    elements.chooseTestScript.disabled = false;
    elements.changeScript.disabled = false;
  }
}

async function requestStyleConsultation(initialMessage = '', { displayUser = true } = {}) {
  if (!state.script) return;
  const mode = state.scriptMode;
  const session = scriptSession(mode);
  const script = state.script;
  const bridge = scriptBridge(script);
  if (initialMessage && displayUser) addStyleResponseMessage(`${initialMessage}\n\n【附件】${state.script.name}`);
  session.attachmentCommitted = true;
  elements.pendingAttachment.classList.add('hidden');
  elements.fileCard.classList.remove('hidden');
  elements.styleCard.classList.remove('hidden');
  elements.styleLoading.classList.remove('hidden');
  elements.styleContent.classList.add('hidden');
  elements.workflowError.textContent = '';
  scrollScriptToBottom();
  try {
    const consultation = await bridge.consultStyle({
      requestId: crypto.randomUUID(),
      scriptId: script.id,
      initialMessage
    });
    session.styleConsultation = consultation;
    if (activeScriptSession(mode)) {
      state.styleConsultation = consultation;
      renderStyleConsultation();
    }
  } catch (error) {
    const message = `总控 Agent 风格咨询失败：${error.message}`;
    session.workflowError = message;
    if (activeScriptSession(mode)) {
      elements.styleLoading.classList.add('hidden');
      elements.workflowError.textContent = message;
    }
  }
  scheduleConversationSave(mode, 0);
}

function renderStyleConsultation() {
  const consultation = state.styleConsultation;
  elements.styleLoading.classList.add('hidden');
  elements.styleContent.classList.remove('hidden');
  elements.scriptUnderstanding.textContent = consultation.scriptUnderstanding;
  elements.styleQuestion.textContent = consultation.question;
  elements.styleHint.textContent = consultation.customStyleHint;
  elements.scriptReply.disabled = false;
  elements.scriptReply.placeholder = '回复你想要的视觉风格，或点击上面的快捷选项…';
  elements.styleOptions.replaceChildren(...consultation.options.map((option) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'style-option';
    if (option.id === consultation.recommendedId) button.classList.add('recommended');
    const title = document.createElement('strong');
    title.textContent = option.name;
    const description = document.createElement('span');
    description.textContent = option.description;
    const keywords = document.createElement('small');
    keywords.textContent = option.visualKeywords.join(' · ');
    button.append(title, description, keywords);
    button.addEventListener('click', () => {
      const brief = `${option.name}：${option.description}。视觉关键词：${option.visualKeywords.join('、')}`;
      submitStyleReply(brief, option.name);
    });
    return button;
  }));
  scrollScriptToBottom();
}

function addStyleResponseMessage(text) {
  scriptSession().styleResponses.push(text);
  appendStyleResponseNode(text);
}

function resetAgentStatuses() {
  [elements.directorStatus, elements.characterStatus, elements.sceneStatus, elements.propStatus].forEach((item) => {
    item.classList.remove('running', 'done', 'error');
  });
  elements.directorStatus.classList.add('running');
  elements.directorStatus.querySelector('small').textContent = '正在切片与整理事实';
  elements.characterStatus.querySelector('small').textContent = '等待结构化数据';
  elements.sceneStatus.querySelector('small').textContent = '等待结构化数据';
  elements.propStatus.querySelector('small').textContent = '等待结构化数据';
}

function submitStyleReply(styleBrief, displayText = styleBrief) {
  if (!state.script || !styleBrief || state.scriptRequestId) return;
  const productionAgents = ['director', 'character', 'scene', 'prop', 'critic'];
  if (!settingsReady(state.settings, productionAgents)) {
    state.scriptConversation.push({
      id: crypto.randomUUID(), role: 'assistant', agentName: '剧本Agent', settingsAction: true,
      content: settingsGuidance(state.settings, productionAgents, '开始剧本制作')
    });
    renderScriptConversation();
    scrollScriptToBottom();
    return;
  }
  addStyleResponseMessage(displayText);
  elements.scriptReply.value = '';
  elements.scriptReply.disabled = true;
  elements.scriptSend.disabled = true;
  startScriptAnalysis(styleBrief);
}

function startScriptAnalysis(styleBrief) {
  state.scriptRequestId = crypto.randomUUID();
  scriptSession().scriptRequestId = state.scriptRequestId;
  state.maxProgress = 0;
  scriptSession().maxProgress = 0;
  state.screenplayResult = null;
  elements.progressCard.classList.remove('hidden');
  elements.resultsSection.classList.add('hidden');
  elements.workflowError.textContent = '';
  elements.progressBar.style.width = '2%';
  elements.progressMessage.textContent = '正在启动总控 Agent…';
  elements.progressTitle.textContent = '正在分析剧本';
  elements.cancelAnalysis.classList.remove('hidden');
  resetAgentStatuses();
  scriptBridge().start({
    requestId: state.scriptRequestId,
    scriptId: state.script.id,
    styleBrief
  });
  scrollScriptToBottom();
}

function setAgentStatus(element, status, detail) {
  element.classList.remove('running', 'done', 'error');
  element.classList.add(status);
  if (detail) element.querySelector('small').textContent = detail;
}

function handleScriptProgress(progress) {
  if (progress.requestId !== state.scriptRequestId) return;
  state.maxProgress = Math.max(state.maxProgress, progress.percent || 0);
  const session = scriptSession();
  session.maxProgress = state.maxProgress;
  session.progress = {
    visible: true,
    title: elements.progressTitle.textContent,
    message: progress.message || '',
    percent: state.maxProgress
  };
  elements.progressBar.style.width = `${state.maxProgress}%`;
  elements.progressMessage.textContent = progress.message || '';
  if (progress.stage === 'handoff') {
    setAgentStatus(elements.directorStatus, 'done', '切片与结构化分发完成');
  }
  if (progress.stage === 'specialists' && progress.agent) {
    const map = {
      character_agent: elements.characterStatus,
      scene_agent: elements.sceneStatus,
      prop_agent: elements.propStatus
    };
    setAgentStatus(map[progress.agent], progress.status === 'done' ? 'done' : 'running', progress.message);
  }
  if (progress.stage === 'comfy_discovery') {
    elements.progressTitle.textContent = '正在识别 ComfyUI 能力';
  }
  if (progress.stage === 'comfy') {
    elements.progressTitle.textContent = '正在并发生成视觉参考图';
    [elements.characterStatus, elements.sceneStatus, elements.propStatus].forEach((item) => {
      if (!item.classList.contains('done')) setAgentStatus(item, 'done', '提示词与生成参数已完成');
    });
  }
}

function textBlock(label, value) {
  const block = document.createElement('div');
  block.className = 'prompt-block';
  const heading = document.createElement('span');
  heading.textContent = label;
  const content = document.createElement('p');
  content.textContent = value || '—';
  block.append(heading, content);
  return block;
}

async function copyText(text, button) {
  try {
    await window.desktopAgent.clipboard.write(text);
    if (button) {
      const previous = button.textContent;
      button.textContent = '已复制';
      setTimeout(() => { button.textContent = previous; }, 1200);
    }
  } catch (error) {
    elements.workflowError.textContent = `复制失败：${error.message}`;
  }
}

function updateManualSelection() {
  const count = state.selectedGenerationTasks.size;
  elements.generateSelected.disabled = count === 0 || Boolean(state.manualGenerationRequestId);
  elements.generateSelected.textContent = state.manualGenerationRequestId ? '正在生成…' : `生成已选项${count ? `（${count}）` : ''}`;
  elements.manualGenerationSummary.textContent = count
    ? `已选择 ${count} 项；生成后会自动评分并返回当前对话供人工审核。`
    : '请选择需要提交给 ComfyUI 的角色、场景或道具。';
}

function promptCard(item, type, qualityRecord, taskId) {
  const card = document.createElement('article');
  card.className = 'prompt-card';
  const header = document.createElement('header');
  const titleWrap = document.createElement('div');
  const eyebrow = document.createElement('small');
  const title = document.createElement('h3');
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'copy-button';
  copy.textContent = '复制提示词';
  let blocks;
  let copyValue;
  if (type === 'characters') {
    eyebrow.textContent = 'CHARACTER PROMPT';
    title.textContent = item.name;
    blocks = [
      textBlock('角色定稿', item.canonicalDescription),
      textBlock('外观提示词', item.appearancePrompt),
      textBlock('服装提示词', item.wardrobePrompt),
      textBlock('性格与表演', item.personalityPerformancePrompt),
      textBlock('ComfyUI 优化正向词', item.comfyPrompt?.positivePrompt),
      textBlock('ComfyUI 优化负向词', item.comfyPrompt?.negativePrompt),
      textBlock('资产布局约束', item.comfyPrompt?.layoutPrompt),
      textBlock('一致性约束', item.comfyPrompt?.consistencyPrompt),
      textBlock('参数调整说明', item.comfyPrompt?.parameterRationale),
      textBlock('一致性锚点', item.consistencyAnchors.join('；')),
      textBlock('负面提示词', item.negativePrompt)
    ];
    copyValue = item.comfyPrompt?.positivePrompt || `${item.appearancePrompt}\n${item.wardrobePrompt}\n${item.personalityPerformancePrompt}`;
  } else if (type === 'scenes') {
    eyebrow.textContent = item.sceneId || 'SCENE PROMPT';
    title.textContent = item.heading;
    blocks = [
      textBlock('叙事功能', item.storyFunction),
      textBlock('环境提示词', item.environmentPrompt),
      textBlock('灯光提示词', item.lightingPrompt),
      textBlock('构图提示词', item.compositionPrompt),
      textBlock('ComfyUI 优化正向词', item.comfyPrompt?.positivePrompt),
      textBlock('ComfyUI 优化负向词', item.comfyPrompt?.negativePrompt),
      textBlock('全景布局约束', item.comfyPrompt?.layoutPrompt),
      textBlock('空间连续性约束', item.comfyPrompt?.consistencyPrompt),
      textBlock('参数调整说明', item.comfyPrompt?.parameterRationale),
      textBlock('连续性锚点', item.continuityAnchors.join('；')),
      textBlock('负面提示词', item.negativePrompt)
    ];
    copyValue = item.comfyPrompt?.positivePrompt || `${item.environmentPrompt}\n${item.lightingPrompt}\n${item.compositionPrompt}`;
  } else {
    eyebrow.textContent = 'KEY PROP PROMPT';
    title.textContent = item.name;
    blocks = [
      textBlock('剧情意义', item.significance),
      textBlock('设计提示词', item.designPrompt),
      textBlock('材质与状态', item.materialAndCondition),
      textBlock('使用方式', item.usagePrompt),
      textBlock('ComfyUI 优化正向词', item.comfyPrompt?.positivePrompt),
      textBlock('ComfyUI 优化负向词', item.comfyPrompt?.negativePrompt),
      textBlock('三视图布局约束', item.comfyPrompt?.layoutPrompt),
      textBlock('材质一致性约束', item.comfyPrompt?.consistencyPrompt),
      textBlock('参数调整说明', item.comfyPrompt?.parameterRationale),
      textBlock('连续性规则', item.continuityRules.join('；')),
      textBlock('负面提示词', item.negativePrompt)
    ];
    copyValue = item.comfyPrompt?.positivePrompt || `${item.designPrompt}\n${item.materialAndCondition}\n${item.usagePrompt}`;
  }
  titleWrap.append(eyebrow, title);
  copy.addEventListener('click', () => copyText(copyValue, copy));
  header.append(titleWrap);
  if (state.screenplayResult?.generationMode === 'manual' && qualityRecord?.status !== 'passed') {
    const select = document.createElement('label');
    select.className = 'generation-select';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.selectedGenerationTasks.has(taskId);
    checkbox.disabled = Boolean(state.manualGenerationRequestId);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selectedGenerationTasks.add(taskId);
      else state.selectedGenerationTasks.delete(taskId);
      updateManualSelection();
    });
    select.append(checkbox, document.createTextNode(item.generation ? '人工重新生成' : '选择生成'));
    header.append(select);
  }
  header.append(copy);
  const refs = document.createElement('div');
  refs.className = 'source-refs';
  (item.sourceRefs || []).slice(0, 8).forEach((ref) => {
    const tag = document.createElement('span');
    tag.textContent = `切片 ${ref.chunkIndex + 1}`;
    tag.title = ref.quote;
    refs.append(tag);
  });
  const quality = qualityPanel(qualityRecord);
  const generation = generationPanel(item);
  card.append(header, ...(quality ? [quality] : []), ...(generation ? [generation] : []), ...blocks, refs);
  return card;
}

function resultTaskId(category, index, item) {
  if (typeof item?.entityId === 'string' && item.entityId) {
    return `${category}:${item.entityId}`;
  }
  const identity = category === 'scene' ? item.sceneId : item.name;
  return `${category}:${index}:${identity}`;
}

function qualityPanel(record) {
  if (!record) return null;
  const panel = document.createElement('div');
  panel.className = `quality-score ${record.status === 'passed' ? 'passed' : 'failed'}`;
  const score = document.createElement('strong');
  score.textContent = `提示词相似度 ${record.promptSimilarityScore} · 风格统一 ${record.styleConsistencyScore} · 第 ${record.attempts}/3 次`;
  const detail = document.createElement('p');
  detail.textContent = record.status === 'passed'
    ? `批判模型评分达到 ${record.threshold || state.screenplayResult?.qualityReview?.threshold || 85} 分质量闸门。`
    : `需人工接管：${record.issues.join('；') || '连续三次未达到质量闸门。'}`;
  panel.append(score, detail);
  return panel;
}

function generationPanel(item) {
  if (!item.generation && !item.generationPlan) return null;
  const panel = document.createElement('div');
  panel.className = 'generation-panel';
  const plan = item.generation?.parameters || item.generationPlan;
  const meta = document.createElement('div');
  meta.className = 'generation-meta';
  const status = item.generation?.status;
  meta.textContent = plan
    ? `${status === 'done' ? 'ComfyUI 已完成' : status === 'error' ? 'ComfyUI 生成失败' : 'ComfyUI 参数计划'} · ${plan.checkpoint} · ${plan.width}×${plan.height} · ${plan.steps} steps · CFG ${plan.cfg}`
    : 'ComfyUI 参数计划未生成';
  panel.append(meta);
  if (item.generation?.workflowProfile) {
    const workflow = document.createElement('div');
    workflow.className = 'generation-meta';
    workflow.textContent = `独立通道：${item.generation.workflowLane || '未记录'} · 工作流：${item.generation.workflowProfile} · 一致性：${item.generation.consistencyMethod || '未记录'}`;
    panel.append(workflow);
  }
  if (status === 'error') {
    const error = document.createElement('p');
    error.className = 'generation-error';
    error.textContent = item.generation.error;
    panel.append(error);
  }
  const images = item.generation?.images || [];
  if (images.length) {
    const gallery = document.createElement('div');
    gallery.className = 'generation-gallery';
    images.forEach((imageRef) => {
      const image = document.createElement('img');
      const viewLabel = imageRef.view ? `（${imageRef.view}）` : '';
      image.alt = `ComfyUI 生成结果${viewLabel}`;
      image.title = imageRef.view || imageRef.filename;
      image.loading = 'lazy';
      const localWorkspaceAsset = ['test', 'project'].includes(imageRef.workspaceScope)
        && imageRef.workspaceRunId
        && imageRef.workspaceAssetId;
      const cacheKey = localWorkspaceAsset
        ? `${imageRef.workspaceScope}/${imageRef.workspaceRunId}/${imageRef.workspaceAssetId}`
        : `comfy/${imageRef.type}/${imageRef.subfolder}/${imageRef.filename}`;
      if (state.imageCache.has(cacheKey)) {
        image.src = state.imageCache.get(cacheKey);
      } else {
        image.classList.add('loading');
        const imageRequest = localWorkspaceAsset && imageRef.workspaceScope === 'test'
          ? window.desktopAgent.testScript.image({
              runId: imageRef.workspaceRunId,
              assetId: imageRef.workspaceAssetId
            })
          : localWorkspaceAsset && imageRef.workspaceScope === 'project'
            ? window.desktopAgent.projectAssets.image({
                workspaceScriptId: imageRef.workspaceScriptRootId,
                workspaceRevisionId: imageRef.workspaceRevisionId,
                runId: imageRef.workspaceRunId,
                assetId: imageRef.workspaceAssetId
              })
          : window.desktopAgent.comfy.image(imageRef);
        imageRequest.then((dataUrl) => {
          state.imageCache.set(cacheKey, dataUrl);
          image.src = dataUrl;
          image.classList.remove('loading');
        }).catch((error) => {
          image.alt = `图片读取失败：${error.message}`;
          image.classList.remove('loading');
          image.classList.add('failed');
        });
      }
      gallery.append(image);
    });
    panel.append(gallery);
  }
  return panel;
}

function renderTestRunReport(result) {
  const testRun = result?.testRun;
  if (!testRun) {
    elements.testRunReport.classList.add('hidden');
    elements.testRunSummary.textContent = '';
    elements.testRunPath.textContent = '';
    return;
  }
  const errors = testRun.errorSummary || {};
  const expiresAt = new Date(testRun.expiresAt);
  const expiryText = Number.isNaN(expiresAt.getTime())
    ? testRun.expiresAt
    : expiresAt.toLocaleString('zh-CN');
  const assetSummary = result.testAssetCollection;
  const assetText = assetSummary?.status === 'failed'
    ? ` · 图片归档失败：${assetSummary.error || '未知错误'}`
    : assetSummary
      ? ` · 已归档 ${assetSummary.uniqueAssets || 0} 个独立图片资产`
      : '';
  elements.testRunSummary.textContent = [
    `状态：${testRun.status}`,
    `错误事件 ${errors.totalIncidents || 0} 条 / ${errors.uniqueProblems || 0} 类`,
    `到期时间：${expiryText}`
  ].join(' · ') + assetText;
  elements.testRunPath.textContent = testRun.rootPath;
  elements.testRunReport.classList.remove('hidden');
}

function renderProjectRunReport(result) {
  const projectRun = result?.projectRun;
  if (!projectRun) {
    elements.projectRunReport.classList.add('hidden');
    elements.projectRunSummary.textContent = '';
    elements.projectRunPath.textContent = '';
    return;
  }
  const assets = result.projectAssetCollection;
  const assetText = assets?.status === 'failed'
    ? `图片归档失败：${assets.error || '未知错误'}`
    : assets
      ? `已收取 ${assets.uniqueAssets || 0} 个图片资产，清理 ${assets.comfySourcesDeleted || 0} 个已校验 ComfyUI 临时文件`
      : '本次运行没有需要收取的图片';
  elements.projectRunSummary.textContent = `${projectRun.status} · ${assetText}`;
  elements.projectRunPath.textContent = projectRun.rootPath;
  elements.projectRunReport.classList.remove('hidden');
}

function renderResultTab() {
  const result = state.screenplayResult;
  if (!result) return;
  const allData = {
    characters: result.characterAgent.characters,
    scenes: result.sceneAgent.scenes,
    props: result.propAgent.props
  }[state.resultTab];
  const category = { characters: 'character', scenes: 'scene', props: 'prop' }[state.resultTab];
  const reviewedIds = result.qualityReview
    ? new Set([...result.qualityReview.passed, ...result.qualityReview.failed].map((item) => item.taskId))
    : new Set();
  let qualityIds = null;
  if (result.qualityReview && state.qualityFilter !== 'pending') {
    qualityIds = new Set(result.qualityReview[state.qualityFilter].map((item) => item.taskId));
  } else if (result.qualityReview && state.qualityFilter === 'pending') {
    const allIds = [];
    for (const [tab, list] of Object.entries({
      characters: result.characterAgent.characters,
      scenes: result.sceneAgent.scenes,
      props: result.propAgent.props
    })) {
      const tabCategory = { characters: 'character', scenes: 'scene', props: 'prop' }[tab];
      list.forEach((item, index) => allIds.push(resultTaskId(tabCategory, index, item)));
    }
    qualityIds = new Set(allIds.filter((taskId) => !reviewedIds.has(taskId)));
  }
  const entries = allData.map((item, index) => {
    const taskId = resultTaskId(category, index, item);
    const qualityRecord = result.qualityReview
      ? [...result.qualityReview.passed, ...result.qualityReview.failed].find((record) => record.taskId === taskId)
      : null;
    return { item, taskId, qualityRecord };
  });
  const data = qualityIds
    ? entries.filter(({ taskId }) => {
        return qualityIds.has(taskId);
      })
    : entries;
  document.querySelectorAll('[data-result-tab]').forEach((button) => {
    button.classList.toggle('active', button.dataset.resultTab === state.resultTab);
  });
  document.querySelectorAll('[data-quality-filter]').forEach((button) => {
    button.classList.toggle('active', button.dataset.qualityFilter === state.qualityFilter);
  });
  elements.resultList.replaceChildren(...data.map(({ item, qualityRecord, taskId }) => promptCard(item, state.resultTab, qualityRecord, taskId)));
  if (!data.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-result';
    empty.textContent = result.qualityReview
      ? `当前类别没有${state.qualityFilter === 'passed' ? '合格' : state.qualityFilter === 'failed' ? '需要人工接管' : '等待生成'}的项目。`
      : '这个 Agent 没有从剧本中识别到符合条件的内容。';
    elements.resultList.append(empty);
  }
}

function showScreenplayResult(result) {
  state.screenplayResult = result;
  state.scriptRequestId = null;
  state.resultTab = 'characters';
  state.qualityFilter = result.qualityReview?.status === 'blocked' ? 'pending' : 'passed';
  const session = scriptSession();
  session.screenplayResult = result;
  session.scriptRequestId = null;
  session.resultTab = state.resultTab;
  session.qualityFilter = state.qualityFilter;
  session.progress = { visible: true, title: '分析与结构化交接完成', message: '', percent: 100 };
  elements.progressTitle.textContent = '分析与结构化交接完成';
  elements.progressBar.style.width = '100%';
  elements.cancelAnalysis.classList.add('hidden');
  elements.resultsSection.classList.remove('hidden');
  renderProjectRunReport(result);
  renderTestRunReport(result);
  elements.resultSummary.textContent = `${result.metadata.chunkCount} 个切片 · 风格：${result.styleBrief}`;
  if (result.comfyGeneration) {
    elements.resultSummary.textContent += ` · ComfyUI ${result.comfyGeneration.completed}/${result.comfyGeneration.total} 个资产任务成功`;
  }
  if (result.qualityReview) {
    elements.qualityDelivery.classList.remove('hidden');
    elements.qualityPassedMessage.textContent = result.directorDelivery?.passedMessage || '合格项目已通过质量闸门。';
    elements.qualityFailedMessage.textContent = result.directorDelivery?.failedMessage || '没有需要人工接管的项目。';
    elements.qualityPassedCount.textContent = result.qualityReview.passed.length;
    elements.qualityFailedCount.textContent = result.qualityReview.failed.length;
    const total = result.characterAgent.characters.length + result.sceneAgent.scenes.length + result.propAgent.props.length;
    elements.qualityPendingCount.textContent = Math.max(0, total - result.qualityReview.passed.length - result.qualityReview.failed.length);
  } else {
    elements.qualityDelivery.classList.add('hidden');
  }
  if (result.generationMode === 'manual') {
    elements.manualGenerationActions.classList.remove('hidden');
    updateManualSelection();
  } else {
    elements.manualGenerationActions.classList.add('hidden');
  }
  elements.characterCount.textContent = result.characterAgent.characters.length;
  elements.sceneCount.textContent = result.sceneAgent.scenes.length;
  elements.propCount.textContent = result.propAgent.props.length;
  elements.scriptReply.disabled = false;
  elements.scriptReply.placeholder = '继续问总控 Agent，或提出需要调整的提示词…';
  elements.scriptSend.disabled = !elements.scriptReply.value.trim();
  renderResultTab();
  scrollScriptToBottom();
  scheduleConversationSave(state.scriptMode, 0);
}

function renderScriptConversation() {
  const shouldFollow = isNearBottom(elements.scriptChatScroll);
  const nodes = state.scriptConversation.map((message) => {
    const article = document.createElement('article');
    article.className = `script-message ${message.role}`;
    const avatar = document.createElement('div');
    avatar.className = 'script-avatar';
    avatar.textContent = message.role === 'user' ? '你' : '总';
    const bubble = document.createElement('div');
    bubble.className = 'script-bubble text-response-bubble';
    if (message.role === 'assistant') {
      const speaker = document.createElement('div');
      speaker.className = 'script-speaker';
      speaker.textContent = message.agentName || (state.screenplayResult ? '总控美术 Agent' : '剧本Agent');
      bubble.append(speaker);
    }
    if (message.pending && !message.content) {
      const typing = document.createElement('div');
      typing.className = 'typing-indicator';
      typing.innerHTML = '<span></span><span></span><span></span>';
      bubble.append(typing);
    } else {
      const content = document.createElement('p');
      content.className = message.error ? 'error-message' : '';
      content.textContent = message.content;
      bubble.append(content);
    }
    if (message.settingsAction) bubble.append(settingsActionButton());
    article.append(avatar, bubble);
    return article;
  });
  elements.scriptFollowupMessages.replaceChildren(...nodes);
  if (shouldFollow) scrollScriptToBottom();
  scheduleConversationSave(state.scriptMode);
}

function startScriptConversation(content) {
  if (!state.screenplayResult || state.scriptChatRequestId || !content) return;
  const requestId = crypto.randomUUID();
  state.scriptChatRequestId = requestId;
  scriptSession().scriptChatRequestId = requestId;
  state.scriptConversation.push(
    { id: crypto.randomUUID(), role: 'user', content },
    { id: crypto.randomUUID(), requestId, role: 'assistant', agentName: '总控美术 Agent', content: '', pending: true }
  );
  elements.scriptReply.value = '';
  elements.scriptReply.disabled = true;
  elements.scriptSend.disabled = false;
  elements.scriptSend.classList.add('streaming');
  elements.scriptSend.setAttribute('aria-label', '停止回复');
  renderScriptConversation();
  scrollScriptToBottom();
  const messages = state.scriptConversation
    .filter((message) => !message.pending && !message.error)
    .map(({ role, content: messageContent }) => ({ role, content: messageContent }));
  scriptBridge().chatStart({
    requestId,
    scriptId: state.script.id,
    messages
  });
}

function updateScriptAssistant(requestId, updater) {
  let mode = state.scriptMode;
  let messages = state.scriptConversation;
  let message = messages.find((item) => item.requestId === requestId);
  if (!message) {
    const inactive = ['formal', 'test'].find((candidate) =>
      candidate !== state.scriptMode
      && scriptSession(candidate).scriptConversation.some((item) => item.requestId === requestId)
    );
    if (!inactive) return null;
    mode = inactive;
    messages = scriptSession(mode).scriptConversation;
    message = messages.find((item) => item.requestId === requestId);
  }
  updater(message);
  if (activeScriptSession(mode)) renderScriptConversation();
  else scheduleConversationSave(mode);
  return { mode, message };
}

function finishScriptConversation(requestId) {
  if (requestId !== state.scriptChatRequestId) {
    const inactive = ['formal', 'test'].find((mode) => scriptSession(mode).scriptChatRequestId === requestId);
    if (inactive) scriptSession(inactive).scriptChatRequestId = null;
    return;
  }
  state.scriptChatRequestId = null;
  scriptSession().scriptChatRequestId = null;
  elements.scriptReply.disabled = false;
  elements.scriptSend.classList.remove('streaming');
  elements.scriptSend.setAttribute('aria-label', '发送消息');
  elements.scriptSend.disabled = !elements.scriptReply.value.trim();
  elements.scriptReply.focus();
}

function allGenerationTaskIds(result) {
  return [
    ...result.characterAgent.characters.map((item, index) => resultTaskId('character', index, item)),
    ...result.sceneAgent.scenes.map((item, index) => resultTaskId('scene', index, item)),
    ...result.propAgent.props.map((item, index) => resultTaskId('prop', index, item))
  ];
}

function startManualGeneration() {
  if (!state.screenplayResult || state.manualGenerationRequestId || !state.selectedGenerationTasks.size) return;
  const requestId = crypto.randomUUID();
  state.manualGenerationRequestId = requestId;
  scriptSession().manualGenerationRequestId = requestId;
  state.maxProgress = 0;
  elements.progressCard.classList.remove('hidden');
  elements.progressTitle.textContent = '正在生成已选视觉参考图';
  elements.progressMessage.textContent = '正在提交人工选择的任务…';
  elements.progressBar.style.width = '2%';
  elements.cancelAnalysis.classList.remove('hidden');
  updateManualSelection();
  scriptBridge().generate({
    requestId,
    scriptId: state.script.id,
    taskIds: [...state.selectedGenerationTasks]
  });
  scrollScriptToBottom();
}

function addQualityDeliveryMessages(result) {
  const passed = result.qualityReview?.passed || [];
  const failed = result.qualityReview?.failed || [];
  if (result.qualityReview?.status === 'blocked') {
    state.scriptConversation.push({
      id: crypto.randomUUID(), role: 'assistant',
      content: `【质量审查暂停】${result.qualityReview.blocker || '批判 Agent 当前不可用。'} 图片结果已保留，未计入不合格，也没有消耗后续返工次数。`
    });
    renderScriptConversation();
    return;
  }
  if (passed.length) {
    state.scriptConversation.push({
      id: crypto.randomUUID(), role: 'assistant',
      content: `【合格交付】${result.directorDelivery?.passedMessage || `${passed.length} 项已达到质量闸门。`}`
    });
  }
  if (failed.length) {
    state.scriptConversation.push({
      id: crypto.randomUUID(), role: 'assistant',
      content: `【人工接管】${result.directorDelivery?.failedMessage || `${failed.length} 项连续三次未通过。`}`
    });
  }
  renderScriptConversation();
}

async function startUnifiedConversation(content) {
  if (state.unifiedRequestId) return;
  const mode = state.scriptMode;
  const activeSession = scriptSession(mode);
  const activeScript = state.script;
  const requiredAgents = state.script ? ['director'] : ['chat'];
  const message = content || (state.script
    ? `我刚刚发送了附件《${state.script.name}》。请先阅读并告诉我你理解的内容，再询问下一步需要我确认什么。`
    : '你好');
  if (!settingsReady(state.settings, requiredAgents)) {
    state.scriptConversation.push(
      { id: crypto.randomUUID(), role: 'user', content: message },
      {
        id: crypto.randomUUID(), role: 'assistant', agentName: '剧本Agent', settingsAction: true,
        content: settingsGuidance(state.settings, requiredAgents, state.script ? '读取并讨论剧本' : '发送消息')
      }
    );
    elements.scriptReply.value = '';
    elements.scriptReply.disabled = false;
    elements.scriptSend.disabled = !state.script;
    renderScriptConversation();
    scrollScriptToBottom();
    return;
  }
  const requestId = crypto.randomUUID();
  const userMessageId = crypto.randomUUID();
  const assistantMessageId = crypto.randomUUID();
  state.unifiedRequestId = requestId;
  activeSession.unifiedRequestId = requestId;
  state.scriptConversation.push(
    { id: userMessageId, role: 'user', content: message },
    { id: assistantMessageId, requestId, role: 'assistant', agentName: '剧本Agent', content: '', pending: true }
  );
  elements.scriptReply.value = '';
  elements.scriptReply.disabled = true;
  elements.scriptSend.disabled = false;
  elements.scriptSend.classList.add('streaming');
  elements.scriptSend.setAttribute('aria-label', '停止回复');
  renderScriptConversation();
  scrollScriptToBottom();
  const messages = state.scriptConversation
    .filter((item) => !item.pending && !item.error)
    .map(({ role, content: messageContent }) => ({ role, content: messageContent }));
  try {
    const route = await window.desktopAgent.conversation.route({
      requestId,
      contextSessionId: state.conversationSessionId,
      mode,
      scriptId: activeScript?.id || '',
      message,
      messages
    });
    if (!scriptRequestActive(mode, 'unifiedRequestId', requestId)) return;
    if (route.nextAction === 'start_production' && activeScript) {
      if (!activeScriptSession(mode)) {
        updateScriptAssistant(requestId, (item) => {
          item.pending = false;
          item.content = '已识别为剧本制作请求。请返回这个对话界面继续确认视觉风格。';
        });
        finishUnifiedConversation(requestId);
        return;
      }
      const productionAgents = ['director', 'character', 'scene', 'prop', 'critic'];
      if (!settingsReady(state.settings, productionAgents)) {
        updateScriptAssistant(requestId, (item) => {
          item.pending = false;
          item.settingsAction = true;
          item.content = settingsGuidance(state.settings, productionAgents, '开始剧本制作');
        });
        finishUnifiedConversation(requestId);
        return;
      }
      state.scriptConversation = state.scriptConversation.filter((item) => item.requestId !== requestId && item.id !== userMessageId);
      activeSession.scriptConversation = state.scriptConversation;
      state.unifiedRequestId = null;
      elements.scriptReply.disabled = false;
      elements.scriptSend.classList.remove('streaming');
      elements.scriptSend.setAttribute('aria-label', '发送消息');
      renderScriptConversation();
      await requestStyleConsultation(message, { displayUser: true });
      return;
    }
    window.desktopAgent.conversation.start({
      requestId,
      assistantMessageId,
      contextSessionId: state.conversationSessionId,
      mode,
      scriptId: activeScript?.id || '',
      route,
      messages
    });
  } catch (error) {
    if (!scriptRequestActive(mode, 'unifiedRequestId', requestId)) return;
    updateScriptAssistant(requestId, (item) => {
      item.pending = false;
      item.error = true;
      item.content = `路由失败：${error.message}`;
    });
    finishUnifiedConversation(requestId);
  }
}

function finishUnifiedConversation(requestId) {
  if (state.unifiedRequestId !== requestId) {
    const inactive = ['formal', 'test'].find((mode) => scriptSession(mode).unifiedRequestId === requestId);
    if (inactive) scriptSession(inactive).unifiedRequestId = null;
    return;
  }
  state.unifiedRequestId = null;
  scriptSession().unifiedRequestId = null;
  elements.scriptReply.disabled = false;
  elements.scriptSend.classList.remove('streaming');
  elements.scriptSend.setAttribute('aria-label', '发送消息');
  elements.scriptSend.disabled = !elements.scriptReply.value.trim() && !state.script;
  elements.scriptReply.focus();
}

function submitScriptComposer() {
  if (state.unifiedRequestId) {
    const requestId = state.unifiedRequestId;
    window.desktopAgent.conversation.cancel(requestId);
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '已停止回复。';
    });
    finishUnifiedConversation(requestId);
    return;
  }
  if (state.scriptChatRequestId) {
    scriptBridge().cancel(state.scriptChatRequestId);
    return;
  }
  const reply = elements.scriptReply.value.trim();
  if (!reply && !state.script) return;
  if (state.screenplayResult) startScriptConversation(reply);
  else if (state.styleConsultation && !state.scriptRequestId) submitStyleReply(reply);
  else startUnifiedConversation(reply);
}

function finishScriptWithError(requestId, message, cancelled = false, mode = state.scriptMode) {
  if (!activeScriptSession(mode)) {
    const session = scriptSession(mode);
    if (requestId !== session.scriptRequestId) return;
    session.scriptRequestId = null;
    session.workflowError = cancelled ? '已停止剧本分析。可以重新确认风格后再开始。' : `分析失败：${message}`;
    session.progress = {
      visible: true,
      title: cancelled ? '分析已停止' : '分析未完成',
      message: session.workflowError,
      percent: session.maxProgress || 0
    };
    scheduleConversationSave(mode, 0);
    return;
  }
  if (requestId !== state.scriptRequestId) return;
  state.scriptRequestId = null;
  scriptSession(mode).scriptRequestId = null;
  elements.cancelAnalysis.classList.add('hidden');
  elements.workflowError.textContent = cancelled ? '已停止剧本分析。可以重新确认风格后再开始。' : `分析失败：${message}`;
  elements.progressTitle.textContent = cancelled ? '分析已停止' : '分析未完成';
  scriptSession(mode).workflowError = elements.workflowError.textContent;
  scriptSession(mode).progress = {
    visible: true,
    title: elements.progressTitle.textContent,
    message: elements.workflowError.textContent,
    percent: state.maxProgress || 0
  };
  elements.scriptReply.disabled = false;
  elements.scriptSend.disabled = !elements.scriptReply.value.trim();
  scheduleConversationSave(mode, 0);
}

function settingsPayload() {
  return {
    apiProfiles: state.settingsProfiles.map((profile) => ({
      id: profile.id,
      name: profile.name,
      apiBaseUrl: profile.apiBaseUrl,
      model: profile.model,
      temperature: profile.temperature,
      apiKey: profile.apiKey || '',
      clearApiKey: Boolean(profile.clearApiKey)
    })),
    agentBindings: { ...state.agentBindings },
    characterStage3: {
      viewMode: elements.characterStage3ViewMode.value === 'front_side_back_v1'
        ? 'front_side_back_v1'
        : 'front_side_v1'
    },
    qualityThresholds: {
      character: boundedInteger(elements.qualityThresholdCharacter.value, 99, 1, 100),
      scene: boundedInteger(elements.qualityThresholdScene.value, 85, 1, 100),
      prop: boundedInteger(elements.qualityThresholdProp.value, 85, 1, 100)
    },
    comfy: comfyPayload(),
    workflowBindings: { ...(state.settings?.workflowBindings || {}) },
    promptControl: {
      preferTemplates: elements.preferPromptTemplates.checked,
      templates: {
        character: elements.characterPromptTemplate.value,
        scene: elements.scenePromptTemplate.value,
        prop: elements.propPromptTemplate.value
      }
    },
    scriptChunkConcurrency: Number(elements.scriptChunkConcurrency.value),
    systemPrompt: elements.systemPrompt.value
  };
}

async function handleSettingsSubmit(event) {
  event.preventDefault();
  elements.formError.textContent = '';
  const submitButton = elements.settingsForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  submitButton.textContent = '保存中…';
  try {
    if (!state.settingsProfiles.length) throw new Error('请至少添加一条 API 连接。');
    const incomplete = state.settingsProfiles.find((profile) =>
      !profile.name?.trim() || !profile.apiBaseUrl?.trim() || !profile.model?.trim()
    );
    if (incomplete) throw new Error('每条 API 连接都需要名称、API 地址和模型 ID。');
    const missingAgent = ['chat', 'director', 'character', 'scene', 'prop', 'critic']
      .find((agent) => !state.agentBindings[agent]);
    if (missingAgent) throw new Error('请为全部 Agent 选择 API 连接。');
    const thresholds = [
      elements.qualityThresholdCharacter,
      elements.qualityThresholdScene,
      elements.qualityThresholdProp
    ].map((input) => Number(input.value));
    if (thresholds.some((value) => !Number.isInteger(value) || value < 1 || value > 100)) {
      throw new Error('人物、场景和道具的批判通过分数都必须是 1–100 的整数。');
    }
    if (elements.comfyEnabled.checked) {
      const comfy = comfyPayload();
      if (!comfy.nodes.length) throw new Error('启用 ComfyUI 后至少需要一个 GPU 工作节点。');
      const invalidNode = comfy.nodes.find((node) => !node.name.trim() || !node.baseUrl.trim());
      if (invalidNode) throw new Error('每个 GPU 工作节点都需要名称和服务地址。');
      const missingGpuAgent = Object.keys(GPU_AGENT_LABELS)
        .find((agent) => !comfy.agentNodeBindings[agent]);
      if (missingGpuAgent) throw new Error(`请为${GPU_AGENT_LABELS[missingGpuAgent]}选择 GPU 工作节点。`);
    }
    state.settings = await window.desktopAgent.settings.save(settingsPayload());
    setConnectionStatus(state.settings);
    closeSettings();
  } catch (error) {
    elements.formError.textContent = error.message || '设置保存失败，请重试。';
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = '保存设置';
  }
}

function registerAgentEvents() {
  window.desktopAgent.chat.onChunk(({ requestId, content }) => updateAssistantMessage(requestId, (message) => {
    message.pending = false;
    message.content += content;
  }));
  window.desktopAgent.chat.onDone(({ requestId }) => {
    updateAssistantMessage(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '模型没有返回文本内容。';
    });
    finishRequest(requestId);
  });
  window.desktopAgent.chat.onError(({ requestId, message }) => {
    updateAssistantMessage(requestId, (item) => {
      item.pending = false;
      item.error = true;
      item.content = `调用失败：${message}`;
    });
    finishRequest(requestId);
  });
  window.desktopAgent.chat.onCancelled(({ requestId }) => {
    updateAssistantMessage(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '已停止生成。';
    });
    finishRequest(requestId);
  });
  window.desktopAgent.conversation.onChunk(({ requestId, content }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = true;
      message.content += content;
    });
  });
  window.desktopAgent.conversation.onDone(({ requestId }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '模型没有返回文字内容。';
    });
    finishUnifiedConversation(requestId);
  });
  window.desktopAgent.conversation.onError(({ requestId, message }) => {
    updateScriptAssistant(requestId, (item) => {
      item.pending = false;
      item.error = true;
      item.content = item.content
        ? `${item.content}\n【回复中断】${message}`
        : `回复失败：${message}`;
    });
    finishUnifiedConversation(requestId);
  });
  window.desktopAgent.conversation.onCancelled(({ requestId }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '已停止回复。';
      else message.content += '\n【已停止】回复已由用户中断。';
    });
    finishUnifiedConversation(requestId);
  });
  registerScriptBridgeEvents(window.desktopAgent.script, 'formal');
  registerScriptBridgeEvents(window.desktopAgent.testScript, 'test');
}

function registerScriptBridgeEvents(bridge, mode) {
  bridge.onProgress((progress) => {
    if (activeScriptSession(mode)) {
      handleScriptProgress(progress);
      return;
    }
    const session = scriptSession(mode);
    if (progress.requestId !== session.scriptRequestId) return;
    session.maxProgress = Math.max(session.maxProgress, progress.percent || 0);
    session.progress = {
      visible: true,
      title: '正在分析剧本',
      message: progress.message || '',
      percent: session.maxProgress
    };
    scheduleConversationSave(mode);
  });
  bridge.onDone(({ requestId, result }) => {
    if (activeScriptSession(mode)) {
      if (requestId === state.scriptRequestId) showScreenplayResult(result);
      return;
    }
    const session = scriptSession(mode);
    if (requestId !== session.scriptRequestId) return;
    session.scriptRequestId = null;
    session.screenplayResult = result;
    session.resultTab = 'characters';
    session.qualityFilter = result.qualityReview?.status === 'blocked' ? 'pending' : 'passed';
    session.progress = { visible: true, title: '分析与结构化交接完成', message: '', percent: 100 };
    scheduleConversationSave(mode, 0);
  });
  bridge.onError(({ requestId, message }) => finishScriptWithError(requestId, message, false, mode));
  bridge.onCancelled(({ requestId }) => finishScriptWithError(requestId, '', true, mode));
  bridge.onGenerationProgress((progress) => {
    if (!activeScriptSession(mode)) {
      const session = scriptSession(mode);
      if (progress.requestId !== session.manualGenerationRequestId) return;
      session.maxProgress = Math.max(session.maxProgress, progress.percent || 0);
      session.progress = {
        visible: true, title: '正在生成已选视觉参考图',
        message: progress.message || '', percent: session.maxProgress
      };
      scheduleConversationSave(mode);
      return;
    }
    if (progress.requestId !== state.manualGenerationRequestId) return;
    state.maxProgress = Math.max(state.maxProgress, progress.percent || 0);
    scriptSession(mode).maxProgress = state.maxProgress;
    elements.progressBar.style.width = `${state.maxProgress}%`;
    elements.progressMessage.textContent = progress.message || '';
  });
  bridge.onGenerationDone(({ requestId, result }) => {
    if (!activeScriptSession(mode)) {
      const session = scriptSession(mode);
      if (requestId !== session.manualGenerationRequestId) return;
      session.manualGenerationRequestId = null;
      session.selectedGenerationTasks = new Set();
      session.screenplayResult = result;
      session.progress = { visible: true, title: '图片生成完成', message: '', percent: 100 };
      scheduleConversationSave(mode, 0);
      return;
    }
    if (requestId !== state.manualGenerationRequestId) return;
    state.manualGenerationRequestId = null;
    scriptSession(mode).manualGenerationRequestId = null;
    state.selectedGenerationTasks = new Set();
    scriptSession(mode).selectedGenerationTasks = state.selectedGenerationTasks;
    showScreenplayResult(result);
    addQualityDeliveryMessages(result);
    elements.cancelAnalysis.classList.add('hidden');
  });
  bridge.onGenerationError(({ requestId, message }) => {
    if (!activeScriptSession(mode)) {
      const session = scriptSession(mode);
      if (requestId !== session.manualGenerationRequestId) return;
      session.manualGenerationRequestId = null;
      session.workflowError = `图片生成失败：${message}`;
      scheduleConversationSave(mode, 0);
      return;
    }
    if (requestId !== state.manualGenerationRequestId) return;
    state.manualGenerationRequestId = null;
    scriptSession(mode).manualGenerationRequestId = null;
    elements.cancelAnalysis.classList.add('hidden');
    elements.workflowError.textContent = `图片生成失败：${message}`;
    updateManualSelection();
  });
  bridge.onGenerationCancelled(({ requestId }) => {
    if (!activeScriptSession(mode)) {
      const session = scriptSession(mode);
      if (requestId !== session.manualGenerationRequestId) return;
      session.manualGenerationRequestId = null;
      session.workflowError = '已停止人工选择的图片生成任务。';
      scheduleConversationSave(mode, 0);
      return;
    }
    if (requestId !== state.manualGenerationRequestId) return;
    state.manualGenerationRequestId = null;
    scriptSession(mode).manualGenerationRequestId = null;
    elements.cancelAnalysis.classList.add('hidden');
    elements.workflowError.textContent = '已停止人工选择的图片生成任务。';
    updateManualSelection();
  });
  bridge.onChatChunk(({ requestId, content }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      message.content += content;
    });
  });
  bridge.onChatDone(({ requestId }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '模型没有返回文字内容。';
    });
    finishScriptConversation(requestId);
  });
  bridge.onChatError(({ requestId, message }) => {
    updateScriptAssistant(requestId, (item) => {
      item.pending = false;
      item.error = true;
      item.content = `回复失败：${message}`;
    });
    finishScriptConversation(requestId);
  });
  bridge.onChatCancelled(({ requestId }) => {
    updateScriptAssistant(requestId, (message) => {
      message.pending = false;
      if (!message.content) message.content = '已停止回复。';
      else message.content += '\n【已停止】当前任务已收到取消请求；支持续跑的已完成状态会保留。';
    });
    finishScriptConversation(requestId);
  });
}

async function initialize() {
  registerAgentEvents();
  window.desktopAgent.lifecycle?.onPrepareClose(async ({ requestId }) => {
    for (const timer of conversationSaveTimers.values()) clearTimeout(timer);
    conversationSaveTimers.clear();
    captureActiveScriptSession();
    await Promise.allSettled([
      persistScriptConversation('formal'),
      persistScriptConversation('test')
    ]);
    await window.desktopAgent.lifecycle.closeReady(requestId).catch(() => false);
  });
  state.settings = await window.desktopAgent.settings.get();
  setConnectionStatus(state.settings);
  setWorkspace('script');
  await beginConversationSession('formal');
  updateSendButton();
}

elements.messageInput.addEventListener('input', autoResizeInput);
elements.messageInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendMessage(); }
});
elements.sendButton.addEventListener('click', () => sendMessage());
elements.newChatButton.addEventListener('click', () => {
  if (state.workspace === 'script' || state.workspace === 'test') {
    newScriptConversation(state.scriptMode).catch((error) => {
      elements.workflowError.textContent = `创建新对话失败：${error.message}`;
    });
  } else resetChat();
});
elements.chatWorkspaceButton.addEventListener('click', () => setWorkspace('chat'));
elements.scriptWorkspaceButton.addEventListener('click', () => setWorkspace('script'));
elements.testWorkspaceButton.addEventListener('click', () => setWorkspace('test'));
elements.controlWorkspaceButton.addEventListener('click', openAgentControl);
elements.memoryWorkspaceButton.addEventListener('click', loadMemoryWorkspace);
elements.refreshMemory.addEventListener('click', loadMemoryWorkspace);
elements.searchMemory.addEventListener('click', searchMemory);
elements.memorySearch.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    searchMemory();
  }
});
elements.openSettings.addEventListener('click', openSettings);
document.querySelectorAll('.model-settings-trigger').forEach((button) => button.addEventListener('click', openSettings));
elements.closeSettings.addEventListener('click', closeSettings);
elements.cancelSettings.addEventListener('click', closeSettings);
elements.settingsForm.addEventListener('submit', handleSettingsSubmit);
elements.characterStage3ViewMode.addEventListener('change', () => {
  const fullTurnaround = elements.characterStage3ViewMode.value === 'front_side_back_v1';
  elements.characterStage3ViewModeHelp.textContent = fullTurnaround
    ? '当前交付正面＋侧面＋背面。正面继续复用已批准基准；侧面与背面分别独立生成和审查。'
    : '当前只交付正面＋侧面。正面继续复用已批准基准；背面不会生成、审查或计入交付门槛。';
});
elements.discoverComfy.addEventListener('click', discoverComfy);
elements.addGpuNode.addEventListener('click', () => {
  const id = `gpu-${crypto.randomUUID()}`;
  state.comfy.nodes.push({
    id,
    name: `GPU 节点 ${state.comfy.nodes.length + 1}`,
    kind: 'lan',
    enabled: true,
    autoDetect: false,
    baseUrl: 'http://192.168.1.20:8188',
    apiKey: '',
    hasApiKey: false,
    clearApiKey: false,
    maxConcurrent: 1,
    timeoutMinutes: 20,
    allowCloudAssets: false,
    inventory: null
  });
  renderGpuNodes();
  elements.gpuNodeStatus.textContent = '节点已添加。请填写地址、检测连接，再人工分配给子 Agent。';
});
document.querySelectorAll('[data-settings-category]').forEach((button) => button.addEventListener('click', () => {
  activateSettingsCategory(button.dataset.settingsCategory);
  if (button.dataset.settingsCategory === 'operations') loadSystemHealth().catch(() => null);
}));
document.querySelectorAll('[data-settings-subcategory]').forEach((button) => button.addEventListener('click', () => activateSettingsSubcategory(button)));
document.querySelectorAll('[data-import-workflow]').forEach((button) => button.addEventListener('click', () => importAgentWorkflow(button.dataset.importWorkflow, button)));
elements.comfyBaseUrl.addEventListener('input', () => {
  const node = characterGpuNode();
  if (node) node.inventory = null;
  renderComfyInventory(null);
});
[
  elements.comfyAutoDetect,
  elements.comfyConcurrency,
  elements.comfyTimeout,
  elements.comfyApiKey,
  elements.comfyClearKey
].forEach((control) => control.addEventListener('input', syncCharacterNodeFromLegacyFields));
elements.addApiProfile.addEventListener('click', () => {
  const index = state.settingsProfiles.length + 1;
  state.settingsProfiles.push({
    id: crypto.randomUUID(),
    name: `API ${index}`,
    apiBaseUrl: 'https://api.openai.com/v1',
    model: '',
    temperature: 0.7,
    apiKey: '',
    hasApiKey: false
  });
  renderApiProfiles();
  renderAgentBindings();
});
elements.settingsDialog.addEventListener('click', (event) => {
  if (event.target === elements.settingsDialog) closeSettings();
});
document.querySelectorAll('[data-prompt]').forEach((button) => button.addEventListener('click', () => sendMessage(button.dataset.prompt)));
elements.chooseScript.addEventListener('click', () => chooseScript(state.scriptMode === 'test'));
elements.chooseTestScript.addEventListener('click', () => chooseScript(true));
elements.changeScript.addEventListener('click', () => chooseScript(state.scriptMode === 'test'));
elements.scriptAttach.addEventListener('click', () => chooseScript(state.scriptMode === 'test'));
elements.removePendingAttachment.addEventListener('click', removePendingScript);
enableScrollNavigation(elements.chatScroll);
enableScrollNavigation(elements.scriptChatScroll);
enableScrollNavigation(elements.controlScroll);
enableScrollNavigation(elements.memoryScroll);
elements.resetAgentControl.addEventListener('click', resetAgentControl);
elements.scriptReply.addEventListener('input', () => {
  elements.scriptReply.style.height = 'auto';
  elements.scriptReply.style.height = `${Math.min(elements.scriptReply.scrollHeight, 110)}px`;
  elements.scriptSend.disabled = (!elements.scriptReply.value.trim() && !state.script)
    || Boolean(state.scriptRequestId || state.scriptChatRequestId || state.unifiedRequestId);
  scriptSession().draft = elements.scriptReply.value;
  scheduleConversationSave(state.scriptMode);
});
elements.scriptReply.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    submitScriptComposer();
  }
});
elements.scriptSend.addEventListener('click', submitScriptComposer);
elements.cancelAnalysis.addEventListener('click', () => {
  const requestId = state.manualGenerationRequestId || state.scriptRequestId;
  if (requestId) scriptBridge().cancel(requestId);
});
elements.generateSelected.addEventListener('click', startManualGeneration);
elements.selectAllGeneration.addEventListener('click', () => {
  if (!state.screenplayResult) return;
  const passed = new Set((state.screenplayResult.qualityReview?.passed || []).map((item) => item.taskId));
  state.selectedGenerationTasks = new Set(allGenerationTaskIds(state.screenplayResult).filter((taskId) => !passed.has(taskId)));
  updateManualSelection();
  renderResultTab();
});
document.querySelectorAll('[data-result-tab]').forEach((button) => button.addEventListener('click', () => {
  state.resultTab = button.dataset.resultTab;
  scriptSession().resultTab = state.resultTab;
  renderResultTab();
}));
document.querySelectorAll('[data-quality-filter]').forEach((button) => button.addEventListener('click', () => {
  state.qualityFilter = button.dataset.qualityFilter;
  scriptSession().qualityFilter = state.qualityFilter;
  renderResultTab();
}));
elements.copyJson.addEventListener('click', () => {
  if (state.screenplayResult) copyText(JSON.stringify(state.screenplayResult, null, 2), elements.copyJson);
});
elements.copyTestRunPath.addEventListener('click', () => {
  const runPath = state.screenplayResult?.testRun?.rootPath;
  if (runPath) copyText(runPath, elements.copyTestRunPath);
});
elements.copyProjectRunPath.addEventListener('click', () => {
  const runPath = state.screenplayResult?.projectRun?.rootPath;
  if (runPath) copyText(runPath, elements.copyProjectRunPath);
});
elements.refreshSystemHealth.addEventListener('click', () => loadSystemHealth({ refreshComfy: true }));
elements.createMaintenanceBackup.addEventListener('click', createMaintenanceBackup);
elements.exportDiagnostic.addEventListener('click', exportDiagnostic);
elements.taskStatusFilter?.addEventListener('change', () => renderTaskList(state.diagnosticTasks));
elements.taskTypeFilter?.addEventListener('change', () => renderTaskList(state.diagnosticTasks));
elements.diagnosticSearch?.addEventListener('input', () => {
  renderTaskList(state.diagnosticTasks);
  renderDiagnosticErrors(state.diagnosticErrors);
});
initialize().catch((error) => {
  console.error('Initialization failed:', error);
  elements.modelName.textContent = '初始化失败';
});

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('desktopAgent', {
  clipboard: {
    write: (value) => ipcRenderer.invoke('clipboard:write', value)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (settings) => ipcRenderer.invoke('settings:save', settings),
    test: (settings) => ipcRenderer.invoke('settings:test', settings)
  },
  comfy: {
    discover: (settings) => ipcRenderer.invoke('comfy:discover', settings),
    importWorkflow: (agent) => ipcRenderer.invoke('comfy:workflow:import', {
      agent: ['character', 'scene', 'prop'].includes(agent) ? agent : ''
    }),
    image: (image) => ipcRenderer.invoke('comfy:image', image)
  },
  projectAssets: {
    image: (request) => ipcRenderer.invoke('project-asset:image', {
      workspaceScriptId: typeof request?.workspaceScriptId === 'string' ? request.workspaceScriptId : '',
      workspaceRevisionId: typeof request?.workspaceRevisionId === 'string' ? request.workspaceRevisionId : '',
      runId: typeof request?.runId === 'string' ? request.runId : '',
      assetId: typeof request?.assetId === 'string' ? request.assetId : ''
    })
  },
  agentControl: {
    get: () => ipcRenderer.invoke('agent-control:get'),
    save: (promptControl) => ipcRenderer.invoke('agent-control:save', promptControl),
    defaults: () => ipcRenderer.invoke('agent-control:defaults')
  },
  memory: {
    list: () => ipcRenderer.invoke('memory:list'),
    detail: (scriptRootId) => ipcRenderer.invoke('memory:detail', scriptRootId),
    search: (request) => ipcRenderer.invoke('memory:search', request)
  },
  system: {
    health: (request = {}) => ipcRenderer.invoke('system:health', {
      refreshComfy: request?.refreshComfy === true
    }),
    exportDiagnostic: () => ipcRenderer.invoke('system:export-diagnostic'),
    createMaintenanceBackup: () => ipcRenderer.invoke('system:maintenance-backup'),
    maintenanceBackups: () => ipcRenderer.invoke('system:maintenance-backups')
  },
  tasks: {
    list: () => ipcRenderer.invoke('tasks:list'),
    resume: (runId) => ipcRenderer.invoke('tasks:resume', {
      runId: typeof runId === 'string' ? runId : ''
    })
  },
  character: {
    stage3: {
      plan: (request) => ipcRenderer.invoke('character:stage3:plan', {
        ...(request?.taskId ? { taskId: request.taskId } : {})
      }),
      execute: (request) => ipcRenderer.invoke('character:stage3:execute', {
        ...(request?.taskId ? { taskId: request.taskId } : {}),
        confirmed: request?.confirmed === true,
        confirmationPhrase: request?.confirmationPhrase === '确认执行人物第三阶段'
          ? '确认执行人物第三阶段'
          : ''
      }),
      cancel: () => ipcRenderer.invoke('character:stage3:cancel'),
      onTransition: (callback) => subscribe('character:stage3:transition', callback)
    }
  },
  chat: {
    start: (request) => ipcRenderer.send('chat:start', request),
    cancel: (requestId) => ipcRenderer.send('chat:cancel', requestId),
    onChunk: (callback) => subscribe('chat:chunk', callback),
    onDone: (callback) => subscribe('chat:done', callback),
    onError: (callback) => subscribe('chat:error', callback),
    onCancelled: (callback) => subscribe('chat:cancelled', callback)
  },
  conversation: {
    create: (request) => ipcRenderer.invoke('conversation:create', typeof request === 'string'
      ? { mode: request === 'test' ? 'test' : 'formal', surface: 'script' }
      : {
          id: typeof request?.id === 'string' ? request.id : '',
          mode: request?.mode === 'test' ? 'test' : 'formal',
          surface: request?.surface === 'chat' ? 'chat' : 'script',
          title: typeof request?.title === 'string' ? request.title : ''
        }),
    list: (request) => ipcRenderer.invoke('conversation:list', {
      mode: request?.mode === 'test' ? 'test' : 'formal',
      surface: request?.surface === 'chat' ? 'chat' : 'script',
      limit: Number(request?.limit) || 50
    }),
    load: (request) => ipcRenderer.invoke('conversation:load', {
      id: typeof request?.id === 'string' ? request.id : '',
      mode: request?.mode === 'test' ? 'test' : 'formal'
    }),
    save: (request) => ipcRenderer.invoke('conversation:save', {
      id: typeof request?.id === 'string' ? request.id : '',
      mode: request?.mode === 'test' ? 'test' : 'formal',
      scriptId: typeof request?.scriptId === 'string' ? request.scriptId : '',
      title: typeof request?.title === 'string' ? request.title : '',
      messages: Array.isArray(request?.messages) ? request.messages : [],
      draft: typeof request?.draft === 'string' ? request.draft : '',
      uiState: request?.uiState && typeof request.uiState === 'object' ? request.uiState : {}
    }),
    archive: (request) => ipcRenderer.invoke('conversation:archive', {
      id: typeof request?.id === 'string' ? request.id : '',
      mode: request?.mode === 'test' ? 'test' : 'formal'
    }),
    route: (request) => ipcRenderer.invoke('conversation:route', {
      requestId: typeof request?.requestId === 'string' ? request.requestId : '',
      contextSessionId: typeof request?.contextSessionId === 'string' ? request.contextSessionId : '',
      mode: request?.mode === 'test' ? 'test' : 'formal',
      scriptId: typeof request?.scriptId === 'string' ? request.scriptId : '',
      message: typeof request?.message === 'string' ? request.message : '',
      messages: Array.isArray(request?.messages) ? request.messages : []
    }),
    start: (request) => ipcRenderer.send('conversation:start', {
      requestId: typeof request?.requestId === 'string' ? request.requestId : '',
      assistantMessageId: typeof request?.assistantMessageId === 'string' ? request.assistantMessageId : '',
      contextSessionId: typeof request?.contextSessionId === 'string' ? request.contextSessionId : '',
      mode: request?.mode === 'test' ? 'test' : 'formal',
      scriptId: typeof request?.scriptId === 'string' ? request.scriptId : '',
      route: request?.route || null,
      messages: Array.isArray(request?.messages) ? request.messages : []
    }),
    cancel: (requestId) => ipcRenderer.send('conversation:cancel', requestId),
    onChunk: (callback) => subscribe('conversation:chunk', callback),
    onDone: (callback) => subscribe('conversation:done', callback),
    onError: (callback) => subscribe('conversation:error', callback),
    onCancelled: (callback) => subscribe('conversation:cancelled', callback)
  },
  lifecycle: {
    onPrepareClose: (callback) => subscribe('app:prepare-close', callback),
    closeReady: (requestId) => ipcRenderer.invoke('app:close-ready', {
      requestId: typeof requestId === 'string' ? requestId : ''
    })
  },
  script: {
    choose: (request) => ipcRenderer.invoke('script:choose', {
      contextSessionId: typeof request?.contextSessionId === 'string' ? request.contextSessionId : ''
    }),
    latestResult: (scriptId, conversationId = '') => ipcRenderer.invoke('script:latest-result', {
      scriptId: typeof scriptId === 'string' ? scriptId : '',
      conversationId: typeof conversationId === 'string' ? conversationId : ''
    }),
    consultStyle: (request) => ipcRenderer.invoke('script:consult-style', request),
    start: (request) => ipcRenderer.send('script:start', request),
    generate: (request) => ipcRenderer.send('script:generation:start', request),
    chatStart: (request) => ipcRenderer.send('script:chat:start', request),
    cancel: (requestId) => ipcRenderer.send('script:cancel', requestId),
    onProgress: (callback) => subscribe('script:progress', callback),
    onDone: (callback) => subscribe('script:done', callback),
    onError: (callback) => subscribe('script:error', callback),
    onCancelled: (callback) => subscribe('script:cancelled', callback),
    onGenerationProgress: (callback) => subscribe('script:generation:progress', callback),
    onGenerationDone: (callback) => subscribe('script:generation:done', callback),
    onGenerationError: (callback) => subscribe('script:generation:error', callback),
    onGenerationCancelled: (callback) => subscribe('script:generation:cancelled', callback),
    onChatChunk: (callback) => subscribe('script:chat:chunk', callback),
    onChatDone: (callback) => subscribe('script:chat:done', callback),
    onChatError: (callback) => subscribe('script:chat:error', callback),
    onChatCancelled: (callback) => subscribe('script:chat:cancelled', callback)
  },
  testScript: {
    choose: (request) => ipcRenderer.invoke('test-script:choose', {
      contextSessionId: typeof request?.contextSessionId === 'string' ? request.contextSessionId : ''
    }),
    latestResult: (scriptId, conversationId = '') => ipcRenderer.invoke('test-script:latest-result', {
      scriptId: typeof scriptId === 'string' ? scriptId : '',
      conversationId: typeof conversationId === 'string' ? conversationId : ''
    }),
    consultStyle: (request) => ipcRenderer.invoke('test-script:consult-style', request),
    listRuns: () => ipcRenderer.invoke('test-script:list'),
    image: (request) => ipcRenderer.invoke('test-script:image', {
      runId: typeof request?.runId === 'string' ? request.runId : '',
      assetId: typeof request?.assetId === 'string' ? request.assetId : ''
    }),
    start: (request) => ipcRenderer.send('test-script:start', request),
    generate: (request) => ipcRenderer.send('test-script:generation:start', request),
    chatStart: (request) => ipcRenderer.send('test-script:chat:start', request),
    cancel: (requestId) => ipcRenderer.send('test-script:cancel', requestId),
    onProgress: (callback) => subscribe('test-script:progress', callback),
    onDone: (callback) => subscribe('test-script:done', callback),
    onError: (callback) => subscribe('test-script:error', callback),
    onCancelled: (callback) => subscribe('test-script:cancelled', callback),
    onGenerationProgress: (callback) => subscribe('test-script:generation:progress', callback),
    onGenerationDone: (callback) => subscribe('test-script:generation:done', callback),
    onGenerationError: (callback) => subscribe('test-script:generation:error', callback),
    onGenerationCancelled: (callback) => subscribe('test-script:generation:cancelled', callback),
    onChatChunk: (callback) => subscribe('test-script:chat:chunk', callback),
    onChatDone: (callback) => subscribe('test-script:chat:done', callback),
    onChatError: (callback) => subscribe('test-script:chat:error', callback),
    onChatCancelled: (callback) => subscribe('test-script:chat:cancelled', callback)
  }
});

const {
  buildDryRunPlan,
  runCharacterStage3Production
} = require('./character-stage3-production');
const {
  createRuntimeDependencies,
  defaultConfig
} = require('./character-stage3-runtime');

const CHARACTER_OWNER = 'character';
const CHARACTER_STAGE3_VIEW_MODES = Object.freeze(['front_side_v1', 'front_side_back_v1']);
const DEFAULT_VIEW_MODE = 'front_side_v1';
const DEFAULT_TASK_IDS = Object.freeze({
  front_side_v1: 'character-front-side-v1',
  front_side_back_v1: 'character-stage3-v1'
});
const DEFAULT_TASK_ID = DEFAULT_TASK_IDS[DEFAULT_VIEW_MODE];
const EXECUTION_CONFIRMATION_PHRASE = '确认执行人物第三阶段';
const TASK_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function errorWithCode(code, message) {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  return error;
}

function requireStrictRequest(request, allowedKeys) {
  if (request === undefined || request === null) return {};
  if (typeof request !== 'object' || Array.isArray(request)) {
    throw errorWithCode('CHARACTER_STAGE3_IPC_REQUEST_INVALID', 'request must be an object.');
  }
  for (const key of Object.keys(request)) {
    if (!allowedKeys.includes(key)) {
      throw errorWithCode('CHARACTER_STAGE3_IPC_FIELD_REJECTED', `field is not allowed: ${key}`);
    }
  }
  return request;
}

function normalizeViewMode(value) {
  return CHARACTER_STAGE3_VIEW_MODES.includes(value) ? value : DEFAULT_VIEW_MODE;
}

function deliveryViews(viewMode) {
  return normalizeViewMode(viewMode) === 'front_side_back_v1'
    ? ['front', 'side', 'back']
    : ['front', 'side'];
}

function normalizeTaskId(value, viewMode = DEFAULT_VIEW_MODE) {
  const taskId = String(value || DEFAULT_TASK_IDS[normalizeViewMode(viewMode)]).trim();
  if (!TASK_ID_PATTERN.test(taskId)) {
    throw errorWithCode(
      'CHARACTER_STAGE3_IPC_TASK_ID_INVALID',
      'taskId must contain only 1-64 ASCII letters, digits, underscores or hyphens.'
    );
  }
  return taskId;
}

function normalizeLoopbackBaseUrl(value) {
  if (!value) return undefined;
  let url;
  try {
    url = new URL(String(value));
  } catch {
    throw errorWithCode('CHARACTER_STAGE3_IPC_COMFY_URL_INVALID', 'saved ComfyUI URL is invalid.');
  }
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
  if (url.protocol !== 'http:' || !loopback || url.username || url.password || (url.pathname && url.pathname !== '/')) {
    throw errorWithCode(
      'CHARACTER_STAGE3_IPC_COMFY_URL_REJECTED',
      'stage-3 production accepts only a local HTTP ComfyUI origin.'
    );
  }
  url.hash = '';
  url.search = '';
  url.pathname = '';
  return url.toString().replace(/\/$/, '');
}

function safeRuntimeOverrides(value) {
  const comfy = value?.comfy && typeof value.comfy === 'object' ? value.comfy : {};
  const characterStage3 = value?.characterStage3 && typeof value.characterStage3 === 'object'
    ? value.characterStage3
    : {};
  const viewMode = normalizeViewMode(
    characterStage3.viewMode ?? characterStage3.deliveryMode ?? value?.viewMode ?? value?.deliveryMode
  );
  const baseUrl = normalizeLoopbackBaseUrl(comfy.baseUrl);
  const timeout = Number(comfy.timeoutMinutes);
  const timeoutMinutes = Number.isFinite(timeout)
    ? Math.max(1, Math.min(60, Math.round(timeout)))
    : undefined;
  return {
    viewMode,
    comfy: {
      ...(baseUrl ? { baseUrl } : {}),
      ...(timeoutMinutes ? { timeoutMinutes } : {})
    }
  };
}

function publicTransition(record, state, configuredViewMode) {
  const sourceData = record?.data && typeof record.data === 'object' ? record.data : {};
  const viewMode = normalizeViewMode(configuredViewMode ?? state?.viewMode);
  if (viewMode === 'front_side_v1' && sourceData.view === 'back') return null;
  const data = {};
  for (const key of [
    'view', 'attempt', 'score', 'phase', 'retry', 'retryLimit', 'selectedRepair',
    'alphaAccepted', 'criticAccepted', 'dispatchable', 'failures', 'operations', 'reviews'
  ]) {
    if (['string', 'number', 'boolean'].includes(typeof sourceData[key])) data[key] = sourceData[key];
  }
  if (sourceData.repair && typeof sourceData.repair === 'object') {
    data.repair = {
      kind: String(sourceData.repair.kind || '').slice(0, 64),
      source: String(sourceData.repair.source || '').slice(0, 64)
    };
  }
  if (typeof sourceData.message === 'string') data.message = sourceData.message.slice(0, 500);
  const laneViews = viewMode === 'front_side_back_v1' ? ['side', 'back'] : ['side'];
  const laneSummary = Object.fromEntries(laneViews.map((view) => [view, {
    status: state?.lanes?.[view]?.status || 'pending',
    qualityFailures: Number(state?.lanes?.[view]?.failureCount || 0),
    operations: Number(state?.lanes?.[view]?.operationCount || 0)
  }]));
  return {
    at: String(record?.at || new Date().toISOString()),
    event: String(record?.event || 'unknown'),
    data,
    taskId: String(state?.taskId || ''),
    status: String(state?.status || 'running'),
    viewMode,
    deliveryViews: deliveryViews(viewMode),
    pausedViews: viewMode === 'front_side_v1' ? ['back'] : [],
    lanes: laneSummary,
    jointFailures: Number(state?.jointFailureCount || 0),
    jointReviews: Number(state?.jointReviewCount || 0)
  };
}

function publicPlan(plan, viewMode) {
  const mode = normalizeViewMode(viewMode);
  const value = structuredClone(plan || {});
  value.viewMode = mode;
  value.deliveryViews = deliveryViews(mode);
  value.pausedViews = mode === 'front_side_v1' ? ['back'] : [];
  if (mode === 'front_side_v1') {
    if (value.lanes && typeof value.lanes === 'object') delete value.lanes.back;
    if (Array.isArray(value.frozenInputs)) {
      value.frozenInputs = value.frozenInputs.map((item) => String(item)
        .replace(/\s+and\s+back-pose\s+SHA-256/iu, '')
        .replace(/\s*back-pose\s+SHA-256\s*/iu, ''));
    }
  }
  return value;
}

function publicResult(result, viewMode) {
  const mode = normalizeViewMode(viewMode);
  const value = structuredClone(result || {});
  value.viewMode = mode;
  value.deliveryViews = deliveryViews(mode);
  value.pausedViews = mode === 'front_side_v1' ? ['back'] : [];
  if (mode === 'front_side_v1') {
    if (value.lanes && typeof value.lanes === 'object') delete value.lanes.back;
    if (value.qualified?.views && typeof value.qualified.views === 'object') delete value.qualified.views.back;
    if (Array.isArray(value.failed)) value.failed = value.failed.filter((item) => item?.view !== 'back');
  }
  return value;
}

function createCharacterStage3IpcController(options = {}) {
  const makeConfig = options.defaultConfig || defaultConfig;
  const makeDependencies = options.createRuntimeDependencies || createRuntimeDependencies;
  const makeDryRunPlan = options.buildDryRunPlan || buildDryRunPlan;
  const runProduction = options.runCharacterStage3Production || runCharacterStage3Production;
  const loadRuntimeSettings = options.loadRuntimeSettings || (async () => ({}));
  const now = options.now || (() => Date.now());
  const planTtlMs = Math.max(60_000, Math.min(60 * 60_000, Number(options.planTtlMs) || 30 * 60_000));
  let active = null;
  const plannedTasks = new Map();

  async function configFor(requestedTaskId, expectedViewMode) {
    const runtimeOverrides = safeRuntimeOverrides(await loadRuntimeSettings());
    if (expectedViewMode && runtimeOverrides.viewMode !== expectedViewMode) {
      throw errorWithCode(
        'CHARACTER_STAGE3_PLAN_MODE_CHANGED',
        'character view mode changed after the plan was shown; request a fresh plan before execution.'
      );
    }
    const taskId = normalizeTaskId(requestedTaskId, runtimeOverrides.viewMode);
    const config = makeConfig({
      ...runtimeOverrides,
      taskId,
      caller: CHARACTER_OWNER
    });
    // This assignment is deliberately last: neither saved settings nor renderer input can select another owner.
    return { ...config, caller: CHARACTER_OWNER, taskId };
  }

  async function plan(request) {
    const input = requireStrictRequest(request, ['taskId']);
    const config = await configFor(input.taskId);
    const value = publicPlan(makeDryRunPlan(config), config.viewMode);
    plannedTasks.set(config.taskId, { expiresAt: now() + planTtlMs, viewMode: config.viewMode });
    while (plannedTasks.size > 64) plannedTasks.delete(plannedTasks.keys().next().value);
    return value;
  }

  async function execute(request, internalOptions = {}) {
    const input = requireStrictRequest(request, ['taskId', 'confirmed', 'confirmationPhrase']);
    if (input.confirmed !== true || input.confirmationPhrase !== EXECUTION_CONFIRMATION_PHRASE) {
      throw errorWithCode(
        'CHARACTER_STAGE3_EXECUTION_NOT_CONFIRMED',
        `confirmed=true and the exact phrase “${EXECUTION_CONFIRMATION_PHRASE}” are required before side effects may run.`
      );
    }
    const taskId = input.taskId
      ? normalizeTaskId(input.taskId)
      : ([...plannedTasks.keys()].filter((key) => Number(plannedTasks.get(key)?.expiresAt || 0) >= now()).at(-1)
        || DEFAULT_TASK_ID);
    if (active) {
      throw errorWithCode(
        'CHARACTER_STAGE3_EXECUTION_ACTIVE',
        `a character stage-3 production run is already active for ${active.taskId}.`
      );
    }
    const planned = plannedTasks.get(taskId);
    if (Number(planned?.expiresAt || 0) < now()) {
      plannedTasks.delete(taskId);
      throw errorWithCode(
        'CHARACTER_STAGE3_PLAN_REQUIRED',
        'a fresh readable plan must be requested before the confirmation phrase can authorize execution.'
      );
    }
    plannedTasks.delete(taskId);
    const controller = new AbortController();
    const reservation = { taskId, controller, run: null };
    // Reserve before the first await so two simultaneous IPC calls cannot both pass the active check.
    active = reservation;
    try {
      const config = await configFor(taskId, planned.viewMode);
      if (controller.signal.aborted) {
        throw Object.assign(new Error('Character stage-3 run aborted before startup.'), { name: 'AbortError' });
      }
      const dependencies = makeDependencies(config);
      const persistTransition = dependencies.onTransition;
      const onTransition = typeof internalOptions?.onTransition === 'function'
        ? internalOptions.onTransition
        : null;
      if (onTransition) {
        dependencies.onTransition = async (record, state) => {
          if (typeof persistTransition === 'function') await persistTransition(record, state);
          try {
            const transition = publicTransition(record, state, config.viewMode);
            if (transition) await onTransition(transition);
          } catch {
            // Renderer delivery must never invalidate a persisted production transition.
          }
        };
      }
      const run = Promise.resolve().then(() => runProduction({
        config,
        dependencies,
        signal: controller.signal
      }));
      reservation.run = run;
      return publicResult(await run, config.viewMode);
    } finally {
      if (active === reservation) active = null;
    }
  }

  function cancel() {
    if (!active) return { cancelled: false, taskId: null };
    const taskId = active.taskId;
    active.controller.abort();
    return { cancelled: true, taskId };
  }

  function status() {
    return active
      ? { active: true, taskId: active.taskId }
      : { active: false, taskId: null };
  }

  return { cancel, execute, plan, status };
}

module.exports = {
  CHARACTER_OWNER,
  CHARACTER_STAGE3_VIEW_MODES,
  DEFAULT_TASK_ID,
  DEFAULT_TASK_IDS,
  DEFAULT_VIEW_MODE,
  EXECUTION_CONFIRMATION_PHRASE,
  createCharacterStage3IpcController,
  normalizeViewMode,
  normalizeTaskId,
  publicPlan,
  publicResult,
  publicTransition,
  safeRuntimeOverrides
};

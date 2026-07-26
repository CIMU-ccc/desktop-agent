const crypto = require('node:crypto');
const { logEvent } = require('../system-log');
const { sha256 } = require('../memory/hash');
const { currentTestContext, recordTestTrace } = require('../testing/context');
const {
  CHARACTER_TOOL_IDS,
  assertCharacterToolDispatchable,
  buildCharacterOpenPoseWorkflow,
  characterToolManifest,
  selectCharacterTool
} = require('./character-tools');
const {
  buildSceneEnvironmentWorkflow,
  sceneToolManifest,
  selectSceneTool
} = require('./scene-tools');
const {
  PROP_TOOL_IDS,
  buildPropPhotorealPlanarRoundWorkflow,
  propToolManifest,
  selectPropTool
} = require('./prop-tools');
const { adaptWorkflow, resolveWorkflowBinding } = require('./workflow-registry');

const CORE_NODES = [
  'CheckpointLoaderSimple', 'EmptyLatentImage', 'CLIPTextEncode',
  'KSampler', 'VAEDecode', 'SaveImage'
];

function normalizeBaseUrl(value) {
  const url = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('ComfyUI 地址只允许使用 http 或 https。');
  }
  if (url.username || url.password) {
    throw new Error('ComfyUI 地址不能内嵌用户名或密码，请使用独立的 API Key 字段。');
  }
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/$/, '');
}

function comfyHeaders(settings, includeJson = false) {
  const headers = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (settings.apiKey) headers['X-API-Key'] = settings.apiKey;
  return headers;
}

async function request(settings, route, { method = 'GET', body, signal } = {}) {
  const baseUrl = normalizeBaseUrl(settings.baseUrl);
  let response;
  try {
    response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: comfyHeaders(settings, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(`无法连接 ComfyUI（${baseUrl}）：${error.message}`);
  }
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 1_000);
    throw new Error(`ComfyUI ${method} ${route} 失败（${response.status}）：${detail || response.statusText}`);
  }
  return response;
}

async function requestJson(settings, route, options) {
  const response = await request(settings, route, options);
  return response.json();
}

function enumValues(objectInfo, nodeName, inputName) {
  const definition = objectInfo?.[nodeName]?.input;
  const input = definition?.required?.[inputName] || definition?.optional?.[inputName];
  return Array.isArray(input?.[0]) ? input[0].filter((item) => typeof item === 'string') : [];
}

function classifyCheckpoint(name) {
  const value = name.toLowerCase();
  if (value.includes('flux')) return 'FLUX';
  if (value.includes('pony')) return 'Pony';
  if (value.includes('xl') || value.includes('sdxl')) return 'SDXL';
  if (value.includes('anime') || value.includes('illustrious')) return '动漫/插画';
  if (
    value.includes('v1-5') || value.includes('sd15') || value.includes('1.5')
    || value.includes('realistic_vision') || value.includes('realistic vision')
    || value.includes('deliberate') || value.includes('dreamshaper')
  ) return 'SD 1.5';
  return '未分类';
}

async function discoverComfy(settings, signal) {
  const [objectInfo, systemStats] = await Promise.all([
    requestJson(settings, '/object_info', { signal }),
    requestJson(settings, '/system_stats', { signal }).catch(() => ({}))
  ]);
  const missingCoreNodes = CORE_NODES.filter((name) => !objectInfo?.[name]);
  const checkpoints = enumValues(objectInfo, 'CheckpointLoaderSimple', 'ckpt_name');
  const samplers = enumValues(objectInfo, 'KSampler', 'sampler_name');
  const schedulers = enumValues(objectInfo, 'KSampler', 'scheduler');
  const families = [...new Set(checkpoints.map(classifyCheckpoint))];
  const ipAdapterModels = enumValues(objectInfo, 'IPAdapterModelLoader', 'ipadapter_file');
  const clipVisionModels = enumValues(objectInfo, 'CLIPVisionLoader', 'clip_name');
  const inputImages = enumValues(objectInfo, 'LoadImage', 'image');
  const loraModels = enumValues(objectInfo, 'LoraLoader', 'lora_name');
  const loraNodes = ['LoraLoader'];
  const missingLoraNodes = loraNodes.filter((name) => !objectInfo?.[name]);
  const ipAdapterNodes = ['IPAdapterAdvanced', 'IPAdapterModelLoader', 'CLIPVisionLoader', 'LoadImage'];
  const missingIpAdapterNodes = ipAdapterNodes.filter((name) => !objectInfo?.[name]);
  const controlNetModels = enumValues(objectInfo, 'ControlNetLoader', 'control_net_name');
  const controlNetNodes = ['ControlNetLoader', 'ControlNetApplyAdvanced'];
  const missingControlNetNodes = controlNetNodes.filter((name) => !objectInfo?.[name]);
  const reactorNodes = ['ReActorFaceSwap'];
  const missingReactorNodes = reactorNodes.filter((name) => !objectInfo?.[name]);
  const reactorSwapModels = enumValues(objectInfo, 'ReActorFaceSwap', 'swap_model');
  const controlPreprocessors = [
    'CannyEdgePreprocessor', 'DepthAnythingPreprocessor', 'DepthAnythingV2Preprocessor',
    'OpenposePreprocessor', 'LineArtPreprocessor', 'M-LSDPreprocessor'
  ].filter((name) => Boolean(objectInfo?.[name]));
  const inventory = {
    discoveredAt: new Date().toISOString(),
    nodeCount: Object.keys(objectInfo || {}).length,
    nodeNames: Object.keys(objectInfo || {}),
    checkpoints,
    samplers,
    schedulers,
    families,
    missingCoreNodes,
    capabilities: {
      ipAdapter: {
        available: missingIpAdapterNodes.length === 0 && ipAdapterModels.length > 0 && clipVisionModels.length > 0,
        missingNodes: missingIpAdapterNodes,
        models: ipAdapterModels,
        clipVisionModels,
        inputImages
      },
      lora: {
        available: missingLoraNodes.length === 0 && loraModels.length > 0,
        missingNodes: missingLoraNodes,
        models: loraModels
      },
      controlNet: {
        available: missingControlNetNodes.length === 0 && controlNetModels.length > 0,
        missingNodes: missingControlNetNodes,
        models: controlNetModels,
        preprocessors: controlPreprocessors
      },
      reactor: {
        available: missingReactorNodes.length === 0 && reactorSwapModels.length > 0,
        missingNodes: missingReactorNodes,
        swapModels: reactorSwapModels
      }
    },
    readyForCoreWorkflow: missingCoreNodes.length === 0 && checkpoints.length > 0,
    device: systemStats?.devices?.[0]
      ? {
          name: systemStats.devices[0].name || '',
          type: systemStats.devices[0].type || '',
          vramTotal: systemStats.devices[0].vram_total || 0
        }
      : null
  };
  logEvent('comfy.discovery.completed', {
    baseUrl: settings.baseUrl,
    nodeCount: inventory.nodeCount,
    checkpoints,
    families,
    missingCoreNodes,
    ipAdapter: inventory.capabilities.ipAdapter,
    lora: inventory.capabilities.lora,
    controlNet: inventory.capabilities.controlNet,
    reactor: inventory.capabilities.reactor,
    device: inventory.device
  });
  return inventory;
}

async function probeComfyEndpoint(settings, baseUrl, parentSignal) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1_500);
  const abortFromParent = () => controller.abort();
  parentSignal?.addEventListener('abort', abortFromParent, { once: true });
  try {
    const candidate = { ...settings, baseUrl };
    const [stats, checkpointNode] = await Promise.all([
      requestJson(candidate, '/system_stats', { signal: controller.signal }),
      requestJson(candidate, '/object_info/CheckpointLoaderSimple', { signal: controller.signal })
    ]);
    const nodePayload = checkpointNode?.CheckpointLoaderSimple || checkpointNode;
    if (!stats || !nodePayload?.input) throw new Error('端口不是 ComfyUI 服务。');
    return normalizeBaseUrl(baseUrl);
  } finally {
    clearTimeout(timeout);
    parentSignal?.removeEventListener('abort', abortFromParent);
  }
}

function localComfyCandidates(configuredUrl) {
  const candidates = [];
  try {
    candidates.push(normalizeBaseUrl(configuredUrl));
  } catch {}
  const commonPorts = [8188, 8189, 8190, 8191, 8192, 8000, 8080, 7860, 8888];
  for (let port = 8193; port <= 8288; port += 1) commonPorts.push(port);
  for (const port of commonPorts) candidates.push(`http://127.0.0.1:${port}`);
  return [...new Set(candidates)];
}

async function detectLocalComfy(settings, signal) {
  const candidates = localComfyCandidates(settings.baseUrl);
  const errors = [];
  for (let offset = 0; offset < candidates.length; offset += 16) {
    if (signal?.aborted) throw Object.assign(new Error('已停止 ComfyUI 端口识别。'), { name: 'AbortError' });
    const batch = candidates.slice(offset, offset + 16);
    const probes = batch.map((baseUrl) =>
      probeComfyEndpoint(settings, baseUrl, signal)
        .then((value) => ({ ok: true, value }))
        .catch((error) => ({ ok: false, error }))
    );
    const results = await Promise.all(probes);
    const match = results.find((result) => result.ok);
    if (match) return match.value;
    errors.push(...results.map((result) => result.error?.message).filter(Boolean));
  }
  throw new Error(`没有在本机找到已启动的 ComfyUI。已检查当前地址及端口 8188–8288。${errors.length ? ' 请确认 ComfyUI 已启动并允许本机访问。' : ''}`);
}

function inventoryForAgent(inventory) {
  return {
    checkpoints: inventory.checkpoints.slice(0, 80),
    checkpointFamilies: inventory.families,
    modelProfiles: inventory.checkpoints.slice(0, 80).map((checkpoint) => {
      const family = classifyCheckpoint(checkpoint);
      return {
        checkpoint,
        family,
        recommended:
          family === 'SD 1.5'
            ? { portrait: '512x768', landscape: '768x512', square: '640x640', steps: '22-32', cfg: '5.5-7.5', promptLanguage: 'English' }
            : family === 'SDXL'
              ? { portrait: '832x1216', landscape: '1216x832', square: '1024x1024', steps: '24-36', cfg: '4.5-7', promptLanguage: 'English' }
              : { portrait: '768x1024', landscape: '1216x704', square: '896x896', steps: '20-36', cfg: 'model dependent', promptLanguage: 'English preferred' }
      };
    }),
    samplers: inventory.samplers,
    schedulers: inventory.schedulers,
    capabilities: inventory.capabilities,
    supportedParameters: ['checkpoint', 'width', 'height', 'steps', 'cfg', 'samplerName', 'scheduler', 'seed'],
    instruction: 'checkpoint、samplerName、scheduler 必须从实际列表选择；角色优先人像模型，场景与道具避开人像偏置 checkpoint。输出模型原生英文 comfyPrompt。角色由程序拆为 hero/front/side/back 四张，道具拆为 front/side/back 三张，提示词不要要求模型在一张图中排多栏。'
  };
}

function closestMultiple64(value, fallback) {
  const number = Number.isFinite(Number(value)) ? Number(value) : fallback;
  return Math.max(512, Math.min(1536, Math.round(number / 64) * 64));
}

function chooseAvailable(requested, available, preferred = []) {
  if (available.includes(requested)) return requested;
  return preferred.find((item) => available.includes(item)) || available[0] || requested || '';
}

function checkpointCategoryScore(name, type) {
  const value = String(name || '').toLowerCase();
  const family = classifyCheckpoint(value);
  let score = family === 'SDXL' ? 35 : family === 'FLUX' ? 40 : family === 'SD 1.5' ? 20 : 5;
  if (type === 'character') {
    if (/realistic.?vision|portrait|photo|juggernaut/.test(value)) score += 45;
    if (/deliberate|dreamshaper/.test(value)) score += 20;
  } else if (type === 'scene') {
    if (/cinematic|landscape|architecture|deliberate|dreamshaper/.test(value)) score += 45;
    if (/realistic.?vision|portrait|face/.test(value)) score -= 35;
  } else if (type === 'prop') {
    if (/product|object|design|deliberate|dreamshaper/.test(value)) score += 45;
    if (/realistic.?vision|portrait|face/.test(value)) score -= 45;
  }
  if (/nsfw|hentai|porn/.test(value)) score -= 200;
  return score;
}

function chooseCategoryCheckpoint(requested, checkpoints, type) {
  const available = Array.isArray(checkpoints) ? checkpoints : [];
  if (!available.length) return requested || '';
  const ranked = [...available].sort((a, b) => checkpointCategoryScore(b, type) - checkpointCategoryScore(a, type));
  const requestedScore = checkpointCategoryScore(requested, type);
  const bestScore = checkpointCategoryScore(ranked[0], type);
  if (available.includes(requested) && requestedScore >= bestScore - 10) return requested;
  return ranked[0];
}

function normalizePlan(plan, inventory, type) {
  const dimensions = {
    character: [768, 1024],
    scene: [1216, 704],
    prop: [896, 896]
  }[type] || [896, 896];
  const checkpoint = chooseCategoryCheckpoint(plan?.checkpoint, inventory.checkpoints, type);
  const family = classifyCheckpoint(checkpoint);
  const flux = family === 'FLUX';
  let width = closestMultiple64(plan?.width, dimensions[0]);
  let height = closestMultiple64(plan?.height, dimensions[1]);
  if (family === 'SD 1.5') {
    if (type === 'scene') [width, height] = [768, 512];
    else if (type === 'character') [width, height] = [512, 768];
    else if (type === 'prop') [width, height] = [640, 640];
    else {
      const ratio = width / height;
      if (ratio > 1.15) [width, height] = [768, 512];
      else if (ratio < 0.87) [width, height] = [512, 768];
      else [width, height] = [640, 640];
    }
  }
  const rawSteps = Math.round(Number(plan?.steps) || (flux ? 24 : 30));
  const rawCfg = Number(plan?.cfg) || (flux ? 1.5 : 6.5);
  return {
    checkpoint,
    checkpointFamily: family,
    width,
    height,
    steps: family === 'SD 1.5' ? Math.max(18, Math.min(36, rawSteps)) : Math.max(4, Math.min(80, rawSteps)),
    cfg: family === 'SD 1.5' ? Math.max(4.5, Math.min(8, rawCfg)) : Math.max(1, Math.min(20, rawCfg)),
    samplerName: chooseAvailable(plan?.samplerName, inventory.samplers, ['dpmpp_2m_sde', 'dpmpp_2m', 'euler']),
    scheduler: chooseAvailable(plan?.scheduler, inventory.schedulers, ['karras', 'normal', 'simple']),
    seed: Number.isSafeInteger(plan?.seed) && plan.seed >= 0
      ? plan.seed
      : crypto.randomInt(0, 2_147_483_647)
  };
}

function coreWorkflow({ plan, positivePrompt, negativePrompt, filenamePrefix }) {
  return {
    '3': {
      class_type: 'KSampler',
      inputs: {
        cfg: plan.cfg,
        denoise: 1,
        latent_image: ['5', 0],
        model: ['4', 0],
        negative: ['7', 0],
        positive: ['6', 0],
        sampler_name: plan.samplerName,
        scheduler: plan.scheduler,
        seed: plan.seed,
        steps: plan.steps
      }
    },
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: { batch_size: 1, height: plan.height, width: plan.width }
    },
    '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: positivePrompt } },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: filenamePrefix, images: ['8', 0] } }
  };
}

function chooseIpAdapterAsset(values, family, type) {
  const normalizedFamily = family === 'SDXL' ? /sdxl|xl/i : /sd.?1?5|sd15|plus_sd15/i;
  const compatible = values.filter((value) => normalizedFamily.test(value) && !/faceid/i.test(value));
  const preferences = type === 'character'
    ? [/^ip-adapter_sd15\.safetensors$/i, /plus_sd15/i, /full.?face/i, /light/i]
    : [/plus_sd15/i, /^ip-adapter_sd15\.safetensors$/i, /light/i, /full.?face/i];
  return preferences.map((pattern) => compatible.find((value) => pattern.test(value))).find(Boolean)
    || compatible[0]
    || values.find((value) => !/faceid/i.test(value))
    || '';
}

function singleGraphMultiViewWorkflow({
  plan, views, positivePrompt, negativePrompt, filenamePrefix,
  sourceReferenceImage, ipAdapterModel, clipVisionModel, type
}) {
  const workflow = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: plan.checkpoint } },
    '7': { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: negativePrompt } },
    '12': { class_type: 'CLIPVisionLoader', inputs: { clip_name: clipVisionModel } },
    '14': { class_type: 'IPAdapterModelLoader', inputs: { ipadapter_file: ipAdapterModel } }
  };
  const outputViews = [];
  let identityImage;
  let startIndex = 0;

  if (sourceReferenceImage) {
    workflow['11'] = { class_type: 'LoadImage', inputs: { image: sourceReferenceImage } };
    identityImage = ['11', 0];
  } else {
    const [view, instruction] = views[0];
    workflow['100'] = { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, height: plan.height, width: plan.width } };
    workflow['101'] = { class_type: 'CLIPTextEncode', inputs: { clip: ['4', 1], text: `${instruction}, ${positivePrompt}` } };
    workflow['102'] = {
      class_type: 'KSampler',
      inputs: {
        cfg: plan.cfg, denoise: 1, latent_image: ['100', 0], model: ['4', 0],
        negative: ['7', 0], positive: ['101', 0], sampler_name: plan.samplerName,
        scheduler: plan.scheduler, seed: plan.seed, steps: plan.steps
      }
    };
    workflow['103'] = { class_type: 'VAEDecode', inputs: { samples: ['102', 0], vae: ['4', 2] } };
    workflow['104'] = { class_type: 'SaveImage', inputs: { filename_prefix: `${filenamePrefix}_${view}`, images: ['103', 0] } };
    identityImage = ['103', 0];
    outputViews.push(view);
    startIndex = 1;
  }

  workflow['10'] = {
    class_type: 'IPAdapterAdvanced',
    inputs: {
      add_noise: true,
      cfg_intensity: 1,
      clip_vision: ['12', 0],
      combine_embeds: 'average',
      embeds_scaling: 'V only',
      end_at: 0.9,
      image: identityImage,
      ipadapter: ['14', 0],
      model: ['4', 0],
      noise_type: 'masked',
      start_at: 0,
      weight: type === 'character' ? 1 : 0.72,
      weight_type: 'linear'
    }
  };

  views.slice(startIndex).forEach(([view, instruction], offset) => {
    const index = startIndex + offset;
    const base = 200 + index * 10;
    workflow[String(base)] = { class_type: 'EmptyLatentImage', inputs: { batch_size: 1, height: plan.height, width: plan.width } };
    workflow[String(base + 1)] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        clip: ['4', 1],
        text: `${instruction}, preserve the exact identity and design from the reference image, ${positivePrompt}`
      }
    };
    workflow[String(base + 2)] = {
      class_type: 'KSampler',
      inputs: {
        cfg: plan.cfg,
        denoise: 1,
        latent_image: [String(base), 0],
        model: ['10', 0],
        negative: ['7', 0],
        positive: [String(base + 1), 0],
        sampler_name: plan.samplerName,
        scheduler: plan.scheduler,
        seed: planForView(plan, index).seed,
        steps: plan.steps
      }
    };
    workflow[String(base + 3)] = { class_type: 'VAEDecode', inputs: { samples: [String(base + 2), 0], vae: ['4', 2] } };
    workflow[String(base + 4)] = {
      class_type: 'SaveImage',
      inputs: { filename_prefix: `${filenamePrefix}_${view}`, images: [String(base + 3), 0] }
    };
    outputViews.push(view);
  });
  return { workflow, outputViews };
}

async function fetchComfyImageBytes(settings, image, signal) {
  const query = new URLSearchParams({
    filename: String(image?.filename || ''),
    subfolder: String(image?.subfolder || ''),
    type: String(image?.type || 'output')
  });
  if (!image?.filename || image.filename.includes('..') || image.subfolder?.includes('..')) {
    throw new Error('ComfyUI 图片引用无效。');
  }
  const response = await request(settings, `/view?${query}`, { signal });
  const contentType = response.headers.get('content-type') || 'image/png';
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > 30 * 1024 * 1024) throw new Error('ComfyUI 图片超过 30MB 安全限制。');
  return { bytes, contentType };
}

function promptCompatibilityIssue(prompt, family, type = '') {
  const value = String(prompt || '').trim();
  if (!value) return '专业 Agent 没有生成 ComfyUI 专用提示词。';
  if (['SD 1.5', 'SDXL', 'FLUX'].includes(family)) {
    const latinWords = value.match(/[A-Za-z]{3,}/g)?.length || 0;
    const hanCharacters = value.match(/[\u3400-\u9fff]/g)?.length || 0;
    if (latinWords < 8 || hanCharacters > 12) {
      return `${family} 需要英文模型提示词，当前输出仍包含过多中文或有效英文不足。`;
    }
  }
  if (/\b(two shots?|multiple shots?|cut to|then camera|transition to)\b/i.test(value)) {
    return 'ComfyUI 提示词包含多镜头或转场描述，必须改写为单个静止画面。';
  }
  if (['character', 'prop'].includes(type) && /\b(three|four|multiple)\s+panels?\b|\bcollage\b|\bcontact sheet\b|\bturnaround sheet\b/i.test(value)) {
    return '人物和道具已经由程序拆分成独立视图，专业 Agent 不得再要求单图多栏或拼贴。';
  }
  return '';
}

function wait(delay, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, delay);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('已停止 ComfyUI 生成。'), { name: 'AbortError' }));
    }, { once: true });
  });
}

function historyEntry(payload, promptId) {
  return payload?.[promptId] || (payload?.outputs ? payload : null);
}

function outputImages(entry) {
  return Object.values(entry?.outputs || {}).flatMap((output) =>
    Array.isArray(output?.images)
      ? output.images.map((image) => ({
          filename: image.filename,
          subfolder: image.subfolder || '',
          type: image.type || 'output'
        }))
      : []
  );
}

async function queueAndWait(settings, workflow, signal) {
  const clientId = crypto.randomUUID();
  await recordTestTrace('comfy.workflow.queued', {
    baseUrl: settings.baseUrl,
    clientId,
    workflow
  });
  const queued = await requestJson(settings, '/prompt', {
    method: 'POST',
    body: { prompt: workflow, client_id: clientId },
    signal
  });
  if (!queued.prompt_id) {
    await recordTestTrace('comfy.workflow.queue_error', {
      clientId,
      response: queued
    }, 'error');
    throw new Error(`ComfyUI 未返回任务 ID：${JSON.stringify(queued).slice(0, 800)}`);
  }
  const timeoutMs = Math.max(1, Math.min(120, Number(settings.timeoutMinutes) || 20)) * 60_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const payload = await requestJson(settings, `/history/${encodeURIComponent(queued.prompt_id)}`, { signal });
    const entry = historyEntry(payload, queued.prompt_id);
    if (entry) {
      const status = entry.status || {};
      const executionFailed = status.status_str === 'error' || (status.messages || []).some((message) =>
        Array.isArray(message) ? message[0] === 'execution_error' : message?.type === 'execution_error'
      );
      if (executionFailed) {
        await recordTestTrace('comfy.workflow.execution_error', {
          promptId: queued.prompt_id,
          queueNumber: queued.number,
          status
        }, 'error');
        throw new Error(`ComfyUI 执行失败：${JSON.stringify(status.messages || status).slice(0, 1_000)}`);
      }
      const images = outputImages(entry);
      if (images.length || status.completed === true) {
        await recordTestTrace('comfy.workflow.completed', {
          promptId: queued.prompt_id,
          queueNumber: queued.number,
          status,
          images
        });
        return { promptId: queued.prompt_id, queueNumber: queued.number, images };
      }
    }
    await wait(750, signal);
  }
  throw new Error(`ComfyUI 任务等待超过 ${Math.round(timeoutMs / 60_000)} 分钟。`);
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, run));
  return results;
}

const nodeExecutionStates = new Map();

async function withNodeExecutionSlot(nodeId, limit, signal, worker) {
  const safeNodeId = String(nodeId || 'legacy-default');
  const safeLimit = Math.max(1, Math.min(8, Math.round(Number(limit) || 1)));
  let state = nodeExecutionStates.get(safeNodeId);
  if (!state) {
    state = { active: 0, limit: safeLimit, queue: [] };
    nodeExecutionStates.set(safeNodeId, state);
  }
  state.limit = safeLimit;
  if (signal?.aborted) throw Object.assign(new Error('ComfyUI 任务已停止。'), { name: 'AbortError' });
  if (state.active >= state.limit) {
    await new Promise((resolve, reject) => {
      const queued = { resolve, reject, signal, onAbort: null };
      queued.onAbort = () => {
        const index = state.queue.indexOf(queued);
        if (index >= 0) state.queue.splice(index, 1);
        reject(Object.assign(new Error('ComfyUI 任务已停止。'), { name: 'AbortError' }));
      };
      signal?.addEventListener('abort', queued.onAbort, { once: true });
      state.queue.push(queued);
    });
  } else {
    state.active += 1;
  }
  try {
    return await worker();
  } finally {
    state.active = Math.max(0, state.active - 1);
    while (state.active < state.limit && state.queue.length) {
      const queued = state.queue.shift();
      queued.signal?.removeEventListener('abort', queued.onAbort);
      if (queued.signal?.aborted) {
        queued.reject(Object.assign(new Error('ComfyUI 任务已停止。'), { name: 'AbortError' }));
        continue;
      }
      state.active += 1;
      queued.resolve();
    }
    if (state.active === 0 && state.queue.length === 0) nodeExecutionStates.delete(safeNodeId);
  }
}

function taskId(type, index, item) {
  if (typeof item.entityId === 'string' && item.entityId) {
    return `${type}:${item.entityId}`;
  }
  const identity = type === 'scene' ? item.sceneId : item.name;
  return `${type}:${index}:${identity}`;
}

function generationTasks(result) {
  const safetyNegative = 'nsfw, nude, naked, topless, exposed breasts, nipples, genitalia, lingerie, underwear, erotic, pornographic, fetish, suggestive pose, explicit content, person on bed, glamour bedroom scene, low quality, blurry, deformed anatomy, extra limbs, watermark';
  const optimized = (item, type) => {
    const prefix = {
      character: '(single full-body character reference image:1.4), one fully clothed adult character, neutral standing pose, head to toe visible, plain neutral studio background, safe for work',
      scene: '(environment-first panoramic establishing shot:1.5), (complete spatial layout:1.4), wide horizontal composition, architecture and geography clearly visible, safe for work',
      prop: '(single object product reference:1.5), one isolated prop, complete silhouette visible, plain neutral background, no people, safe for work'
    }[type];
    const positive = String(item.comfyPrompt?.positivePrompt || '').trim();
    const negative = String(item.comfyPrompt?.negativePrompt || '').trim();
    const peopleRequired = /\b(person|people|man|woman|girl|boy|child|father|mother|daughter|son|adult|elderly|character|worker|police|soldier|customer|pedestrian|crowd)\b/i.test(positive);
    return {
      positive: `${prefix}, ${positive}, ${String(item.comfyPrompt?.consistencyPrompt || '')}`,
      negative: `${safetyNegative}, duplicate subject, collage, split screen, contact sheet, multiple panels, ${type === 'prop' ? 'person, people, face, body, hands, human model, fashion photo, ' : ''}${type === 'scene' ? `portrait close-up, studio portrait, fashion photography, glamour photography, cropped environment, ${peopleRequired ? '' : 'person, people, human figure, '} ` : ''}${negative}`
    };
  };
  return [
    ...result.characterAgent.characters.map((item, index) => ({
      taskId: taskId('character', index, item), type: 'character', index, item,
      positivePrompt: optimized(item, 'character').positive,
      negativePrompt: optimized(item, 'character').negative
    })),
    ...result.sceneAgent.scenes.map((item, index) => ({
      taskId: taskId('scene', index, item), type: 'scene', index, item,
      positivePrompt: optimized(item, 'scene').positive,
      negativePrompt: optimized(item, 'scene').negative
    })),
    ...result.propAgent.props.map((item, index) => ({
      taskId: taskId('prop', index, item), type: 'prop', index, item,
      positivePrompt: optimized(item, 'prop').positive,
      negativePrompt: optimized(item, 'prop').negative
    }))
  ];
}

function requiredViews(type) {
  if (type === 'character') {
    return [
      ['hero', 'single full-body three-quarter hero view, natural neutral stance, entire head and both feet visible'],
      ['front', 'strict full-body front view, orthographic character reference, arms relaxed at sides, entire head and both feet visible'],
      ['side', 'strict full-body left side profile view, orthographic character reference, arms relaxed at sides, entire head and both feet visible'],
      ['back', 'strict full-body back view, orthographic character reference, arms relaxed at sides, entire head and both feet visible']
    ];
  }
  if (type === 'prop') {
    return [
      ['front', 'strict front orthographic product view, single isolated object centered'],
      ['side', 'strict left side orthographic product view, single isolated object centered'],
      ['back', 'strict back orthographic product view, single isolated object centered']
    ];
  }
  return [['panorama', 'wide panoramic environment establishing shot, complete foreground middle ground and background']];
}

function planForView(plan, viewIndex) {
  return { ...plan, seed: (plan.seed + viewIndex * 104729) % 2_147_483_647 };
}

async function generateSceneTask({ settings, inventory, task, plan, prefix, signal }) {
  const [view, viewPrompt] = requiredViews('scene')[0];
  const selectedTool = selectSceneTool({
    caller: 'scene',
    inventory,
    requestedToolId: task.item.sceneToolId
  });
  const positivePrompt = `${viewPrompt}, ${task.positivePrompt}, ${String(task.item.comfyPrompt?.layoutPrompt || '')}`;
  const workflow = buildSceneEnvironmentWorkflow({
    caller: 'scene',
    checkpoint: selectedTool.resources.checkpoint,
    refineCheckpoint: selectedTool.resources.refineCheckpoint,
    positivePrompt,
    negativePrompt: task.negativePrompt,
    refinePositivePrompt: `RAW photorealistic cinematic environment still, ${positivePrompt}`,
    refineNegativePrompt: `${task.negativePrompt}, cgi, 3d render, illustration, concept art, game engine`,
    filenamePrefix: `${prefix}_${view}`,
    seed: plan.seed,
    samplerName: plan.samplerName,
    scheduler: plan.scheduler,
    baseSteps: plan.steps,
    cfg: plan.cfg,
    refineSteps: plan.steps,
    refineDenoise: 0.4
  });
  const output = await queueAndWait(settings, workflow, signal);
  if (!output.images.length) throw new Error('ComfyUI 场景工作流完成但没有返回图片。');
  return {
    ...output,
    promptIds: [output.promptId],
    toolId: selectedTool.id,
    workflowProfile: 'scene_environment_panorama_hybrid_two_model',
    workflowLane: 'scene',
    consistencyMethod: 'frozen_style_bible_two_model_refine',
    images: output.images.slice(0, 1).map((image) => ({ ...image, view }))
  };
}

async function generatePropTask({
  settings,
  inventory,
  task,
  plan,
  prefix,
  signal,
  allowCalibration = false
}) {
  const explicitGeometryClass = String(task.item.geometryClass || '').trim();
  const descriptor = [
    task.item.name,
    task.item.designPrompt,
    task.item.materialAndCondition,
    task.positivePrompt
  ].filter(Boolean).join(' ');
  const geometryClass = explicitGeometryClass || (
    /pocket\s*watch|closed[-\s]*lid.*round|怀表|圆形.*表壳|圆盘.*表冠/i.test(descriptor)
      ? 'planar_round'
      : 'unsupported'
  );
  const selectedTool = selectPropTool({
    caller: 'prop',
    inventory,
    requestedToolId: task.item.propToolId,
    geometryClass,
    allowCalibration
  });
  if (selectedTool.id !== PROP_TOOL_IDS.TURNAROUND_HYBRID) {
    throw new Error(
      `${selectedTool.id} is a read-only parameterized geometry calibration tool and cannot be queued through the production prop workflow.`
    );
  }
  plan.checkpoint = selectedTool.resources.refineCheckpoint;
  plan.checkpointFamily = classifyCheckpoint(selectedTool.resources.refineCheckpoint);
  plan.width = 640;
  plan.height = 640;
  plan.steps = 18;
  plan.cfg = 5.4;
  plan.seed = selectedTool.resources.approvedSeed;
  const workflow = buildPropPhotorealPlanarRoundWorkflow({
    caller: 'prop',
    geometryClass,
    checkpoint: selectedTool.resources.refineCheckpoint,
    positivePrompt: task.positivePrompt,
    negativePrompt: task.negativePrompt,
    consistencyPrompt: task.item.comfyPrompt?.consistencyPrompt,
    filenamePrefix: prefix,
    baseImages: selectedTool.resources.templateInputs.bases,
    materialImages: selectedTool.resources.templateInputs.materials,
    materialMasks: selectedTool.resources.templateInputs.masks,
    seed: selectedTool.resources.approvedSeed,
    samplerName: plan.samplerName,
    scheduler: plan.scheduler,
    steps: 18,
    cfg: 5.4,
    denoise: 0.28,
    colorTransferStrength: 0.14,
    materialBlendFactor: 0.42,
    contrastFactor: 0.97
  });
  const output = await queueAndWait(settings, workflow, signal);
  const images = requiredViews('prop').map(([view]) => {
    const image = output.images.find((candidate) => candidate.filename.includes(`_${view}_`));
    if (!image) throw new Error(`道具专属三视图工作流缺少 ${view} 输出。`);
    return { ...image, view };
  });
  return {
    promptId: output.promptId,
    queueNumber: output.queueNumber,
    promptIds: [output.promptId],
    toolId: selectedTool.id,
    workflowProfile: 'prop_planar_round_independent_img2img_masked_material_v1',
    workflowLane: 'prop',
    geometryClass,
    consistencyMethod: 'independent_geometry_bases_shared_frozen_style_and_masked_material_finish',
    images
  };
}

async function generateMultiViewTask({ settings, inventory, task, plan, prefix, signal }) {
  if (task.type !== 'character') {
    throw new Error('通用多视图函数只允许人物 Agent 调用；道具必须使用独立专属工作流。');
  }
  const ipAdapter = inventory.capabilities?.ipAdapter;
  if (!ipAdapter?.available) {
    const missing = [
      ...(ipAdapter?.missingNodes || []),
      ...(!ipAdapter?.models?.length ? ['IP-Adapter model'] : []),
      ...(!ipAdapter?.clipVisionModels?.length ? ['CLIP Vision model'] : [])
    ];
    throw new Error(`生成人物多视图需要 IP-Adapter 一致性工作流，当前缺少：${[...new Set(missing)].join('、') || '可用能力'}。`);
  }
  const views = requiredViews(task.type);
  const selectedCharacterTool = selectCharacterTool({
    caller: 'character',
    inventory,
    requestedToolId: task.item.characterToolId,
    referenceImage: task.item.referenceImage
  });
  if (selectedCharacterTool) assertCharacterToolDispatchable(selectedCharacterTool);
  const ipAdapterModel = chooseIpAdapterAsset(ipAdapter.models, plan.checkpointFamily, task.type);
  const clipVisionModel = ipAdapter.clipVisionModels[0];
  const requestedSource = String(task.item.referenceImage || '').replace(/\\/g, '/');
  const sourceReferenceImage = requestedSource
    && !requestedSource.includes('..')
    && ipAdapter.inputImages.includes(requestedSource)
    ? requestedSource
    : '';
  if (selectedCharacterTool?.id === CHARACTER_TOOL_IDS.IDENTITY_MASTER) {
    throw new Error('人物全身母图工具只用于预检，不能直接作为四视图交付工具。');
  }
  if ([
    CHARACTER_TOOL_IDS.OPENPOSE_FACE_FOUR_VIEW,
    CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW,
    CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW
  ].includes(selectedCharacterTool?.id)) {
    const faceReferenceImage = sourceReferenceImage
      || selectedCharacterTool.resources.faceReferences.find((name) => /character_identity_approved/i.test(name))
      || selectedCharacterTool.resources.faceReferences[0];
    const poseSheetImage = selectedCharacterTool.resources.poseSheets[0];
    const heroPoseImage = selectedCharacterTool.resources.approvedFrontImage
      || selectedCharacterTool.resources.heroPoseImages.find((name) =>
        String(name).includes(String(task.item.name || ''))
      ) || selectedCharacterTool.resources.heroPoseImages[0];
    const workflow = buildCharacterOpenPoseWorkflow({
      plan,
      positivePrompt: task.positivePrompt,
      negativePrompt: task.negativePrompt,
      filenamePrefix: prefix,
      faceReferenceImage,
      poseSheetImage,
      heroPoseImage,
      ipAdapterModel,
      clipVisionModel,
      openPoseModel: selectedCharacterTool.resources.openPoseModel,
      controlStrength: selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW ? 1.25 : 1.05,
      useOutfitReference: [
        CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW,
        CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW
      ].includes(selectedCharacterTool.id),
      outfitWeight: 0.8,
      useFaceSwap: selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW,
      reactorSwapModel: selectedCharacterTool.resources.reactorSwapModel
    });
    const output = await queueAndWait(settings, workflow, signal);
    const images = views.map(([view]) => {
      const image = output.images.find((candidate) => candidate.filename.includes(`_${view}_`));
      if (!image) throw new Error(`人物 OpenPose 工作流缺少 ${view} 输出。`);
      return { ...image, view };
    });
    return {
      promptId: output.promptId,
      queueNumber: output.queueNumber,
      promptIds: [output.promptId],
      toolId: selectedCharacterTool.id,
      workflowProfile: selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW
        ? 'character_openpose_dual_ipadapter_reactor_single_graph_four_view'
        : selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW
          ? 'character_openpose_dual_ipadapter_single_graph_four_view'
          : 'character_openpose_ipadapter_single_graph_four_view',
      workflowLane: 'character',
      consistencyMethod: selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_REACTOR_IDENTITY_FOUR_VIEW
        ? 'openpose_face_outfit_and_reactor_single_graph'
        : selectedCharacterTool.id === CHARACTER_TOOL_IDS.OPENPOSE_IDENTITY_OUTFIT_FOUR_VIEW
          ? 'openpose_face_and_outfit_reference_single_graph'
          : 'openpose_and_direct_face_reference_single_graph',
      referenceImage: faceReferenceImage,
      sourceReferenceImage: faceReferenceImage,
      images
    };
  }
  const built = singleGraphMultiViewWorkflow({
    plan,
    views,
    positivePrompt: task.positivePrompt,
    negativePrompt: task.negativePrompt,
    filenamePrefix: prefix,
    sourceReferenceImage,
    ipAdapterModel,
    clipVisionModel,
    type: 'character'
  });
  const output = await queueAndWait(settings, built.workflow, signal);
  const images = views.map(([view]) => {
    const marker = `_${view}_`;
    const image = output.images.find((candidate) => candidate.filename.includes(marker));
    if (!image) throw new Error(`ComfyUI 单图工作流缺少 ${view} 输出。`);
    return { ...image, view };
  });
  return {
    promptId: output.promptId,
    queueNumber: output.queueNumber,
    promptIds: [output.promptId],
    workflowProfile: 'character_ipadapter_single_graph_four_view',
    toolId: selectedCharacterTool?.id,
    workflowLane: task.type,
    consistencyMethod: sourceReferenceImage ? 'direct_face_reference_single_graph' : 'internal_anchor_single_graph',
    referenceImage: sourceReferenceImage || undefined,
    sourceReferenceImage: sourceReferenceImage || undefined,
    images
  };
}

async function generateImportedWorkflowTask({ settings, inventory, task, plan, prefix, signal }) {
  const binding = settings.workflowBindings?.[task.type];
  const resolved = await resolveWorkflowBinding(binding, inventory);
  if (!resolved.graph) return null;
  const workflow = adaptWorkflow(resolved.graph, {
    positivePrompt: task.positivePrompt,
    negativePrompt: task.negativePrompt,
    plan,
    filenamePrefix: prefix
  });
  const output = await queueAndWait(settings, workflow, signal);
  const expected = requiredViews(task.type);
  if (!output.images.length) throw new Error(`导入的 ${task.type} 工作流没有返回图片。`);
  const remaining = [...output.images];
  const images = expected.slice(0, output.images.length).map(([view]) => {
    const index = remaining.findIndex((candidate) => candidate.filename.includes(`_${view}_`));
    const [image] = remaining.splice(index >= 0 ? index : 0, 1);
    return { ...image, view };
  });
  images.push(...remaining.map((image, index) => ({ ...image, view: `output_${images.length + index + 1}` })));
  return {
    ...output,
    promptIds: [output.promptId],
    workflowProfile: `imported_${task.type}_${resolved.sha256.slice(0, 12)}`,
    workflowLane: task.type,
    consistencyMethod: 'user_imported_isolated_workflow',
    workflowSource: resolved.source,
    images
  };
}

async function generateScreenplayImages({
  settings,
  inventory,
  nodeContexts = null,
  result,
  signal,
  onProgress,
  taskIds = null,
  attempt = 1,
  allowPropCalibration = false,
  outputContext = null
}) {
  const allTasks = generationTasks(result);
  const selected = taskIds ? new Set(taskIds) : null;
  const tasks = selected ? allTasks.filter((task) => selected.has(task.taskId)) : allTasks;
  const contextFor = (task) => nodeContexts?.[task.type] || {
    settings,
    inventory,
    node: { id: 'legacy-default', name: '默认ComfyUI', kind: 'local' }
  };
  for (const task of tasks) {
    const context = contextFor(task);
    if (!context?.inventory?.readyForCoreWorkflow) {
      const missing = context?.inventory?.missingCoreNodes?.join('、');
      throw new Error(missing
        ? `${context.node?.name || task.type} 缺少基础工作流节点：${missing}`
        : `${context.node?.name || task.type} 没有识别到可用的 checkpoint。`);
    }
  }
  let completed = 0;
  const activeNodeIds = [...new Set(tasks.map((task) => contextFor(task).node?.id).filter(Boolean))];
  onProgress?.({
    stage: 'comfy', status: 'running', completed, total: tasks.length,
    message: `${activeNodeIds.length} 个GPU节点正在处理 ${tasks.length} 个资产任务`, percent: 90
  });
  const processTask = async (task) => {
    const context = contextFor(task);
    const taskInventory = context.inventory;
    const taskSettings = {
      ...context.settings,
      workflowBindings: settings.workflowBindings || context.settings?.workflowBindings || {}
    };
    const plan = normalizePlan(task.item.generationPlan, taskInventory, task.type);
    if (attempt > 1) plan.seed = crypto.randomInt(0, 2_147_483_647);
    const testContext = currentTestContext();
    const entitySegment = String(task.item.entityId || task.index + 1)
      .replace(/[^a-z0-9_-]+/gi, '_')
      .slice(0, 80);
    const prefix = testContext?.runId
      ? `DesktopAgent/_staging/${testContext.runId}/${task.type}/${entitySegment}/try_${attempt}`
      : outputContext?.scope === 'project' && outputContext.runId
        ? `DesktopAgent/_staging/project/${outputContext.runId}/${task.type}/${entitySegment}/try_${attempt}`
      : `DesktopAgent/${task.type}_${String(task.index + 1).padStart(3, '0')}_try${attempt}`;
    if (task.item.generation) {
      task.item.generationHistory = [...(task.item.generationHistory || []), task.item.generation];
    }
    const missingAssetFields = !task.item.comfyPrompt?.layoutPrompt || !task.item.comfyPrompt?.consistencyPrompt
      ? '缺少资产布局或一致性提示词。'
      : '';
    const compatibilityIssue = missingAssetFields
      || promptCompatibilityIssue(task.item.comfyPrompt?.positivePrompt, plan.checkpointFamily, task.type);
    logEvent('comfy.task.planned', {
      taskId: task.taskId,
      category: task.type,
      attempt,
      plan,
      requiredViews: requiredViews(task.type).map(([view]) => view),
      positivePromptSha256: sha256(task.positivePrompt),
      positivePromptCharacters: task.positivePrompt.length,
      negativePromptSha256: sha256(task.negativePrompt),
      negativePromptCharacters: task.negativePrompt.length,
      gpuNodeId: context.node?.id,
      gpuNodeKind: context.node?.kind,
      ipAdapterAvailable: Boolean(taskInventory.capabilities?.ipAdapter?.available)
    });
    if (compatibilityIssue) {
      task.item.generation = {
        status: 'error', attempt,
        error: `提示词优化未通过：${compatibilityIssue}`,
        parameters: plan,
        images: []
      };
    } else try {
      const importedOutput = await generateImportedWorkflowTask({
        settings: taskSettings,
        inventory: taskInventory,
        task,
        plan,
        prefix,
        signal
      });
      const output = importedOutput || (task.type === 'scene'
        ? await generateSceneTask({
            settings: taskSettings,
            inventory: taskInventory,
            task,
            plan,
            prefix,
            signal
          })
        : task.type === 'prop'
          ? await generatePropTask({
            settings: taskSettings,
            inventory: taskInventory,
            task,
            plan,
            prefix,
            signal,
            allowCalibration: allowPropCalibration
          })
          : await generateMultiViewTask({
              settings: taskSettings,
              inventory: taskInventory,
              task,
              plan,
              prefix,
              signal
            }));
      const images = (output.images || []).map((image) => ({
        ...image,
        comfyNodeId: context.node?.id || 'legacy-default'
      }));
      task.item.generation = {
        status: 'done',
        attempt,
        ...output,
        images,
        parameters: plan,
        comfyNodeId: context.node?.id || 'legacy-default',
        comfyNodeKind: context.node?.kind || 'local'
      };
      logEvent('comfy.task.completed', {
        taskId: task.taskId,
        category: task.type,
        attempt,
        workflowProfile: output.workflowProfile,
        workflowLane: output.workflowLane,
        consistencyMethod: output.consistencyMethod,
        promptIds: output.promptIds,
        gpuNodeId: context.node?.id,
        images
      });
    } catch (error) {
      if (signal?.aborted || error.name === 'AbortError') throw error;
      task.item.generation = { status: 'error', attempt, error: error.message, parameters: plan, images: [] };
      logEvent('comfy.task.failed', { taskId: task.taskId, category: task.type, attempt, plan, error }, 'error');
    }
    completed += 1;
    onProgress?.({
      stage: 'comfy', status: completed === tasks.length ? 'done' : 'running',
      completed, total: tasks.length,
      message: `ComfyUI 已完成 ${completed}/${tasks.length} 个生成任务`,
      percent: 90 + Math.round((completed / Math.max(1, tasks.length)) * 9)
    });
  };
  const tasksByNode = new Map();
  for (const task of tasks) {
    const nodeId = contextFor(task).node?.id || 'legacy-default';
    if (!tasksByNode.has(nodeId)) tasksByNode.set(nodeId, []);
    tasksByNode.get(nodeId).push(task);
  }
  await Promise.all([...tasksByNode.values()].map((nodeTasks) => {
    const context = contextFor(nodeTasks[0]);
    const concurrency = Math.max(1, Math.min(
      8,
      Number(context.settings?.maxConcurrent) || Number(settings.maxConcurrent) || 1
    ));
    return mapWithConcurrency(
      nodeTasks,
      concurrency,
      (task) => withNodeExecutionSlot(context.node?.id, concurrency, signal, () => processTask(task))
    );
  }));
  result.comfyGeneration = {
    enabled: true,
    total: allTasks.length,
    completed: allTasks.filter((task) => task.item.generation?.status === 'done').length,
    failed: allTasks.filter((task) => task.item.generation?.status === 'error').length,
    inventoryDiscoveredAt: inventory?.discoveredAt
      || Object.values(nodeContexts || {})
        .map((context) => context.inventory?.discoveredAt)
        .filter(Boolean)
        .sort()
        .at(-1)
      || null,
    nodeIds: activeNodeIds
  };
  return result;
}

async function fetchComfyImage(settings, image, signal) {
  const { bytes, contentType } = await fetchComfyImageBytes(settings, image, signal);
  return `data:${contentType};base64,${bytes.toString('base64')}`;
}

module.exports = {
  coreWorkflow,
  detectLocalComfy,
  discoverComfy,
  fetchComfyImage,
  fetchComfyImageBytes,
  generateScreenplayImages,
  generationTasks,
  inventoryForAgent,
  normalizeBaseUrl,
  normalizePlan,
  chooseCategoryCheckpoint,
  chooseIpAdapterAsset,
  characterToolManifest,
  sceneToolManifest,
  propToolManifest,
  promptCompatibilityIssue,
  queueAndWait,
  withNodeExecutionSlot
};

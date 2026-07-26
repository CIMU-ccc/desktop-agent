const crypto = require('node:crypto');
const { normalizeBaseUrl } = require('./client');

const GPU_AGENT_KEYS = Object.freeze(['character', 'scene', 'prop']);
const DEFAULT_NODE_ID = 'local-default';
const NODE_KINDS = Object.freeze(['local', 'lan', 'cloud']);

function boundedInteger(value, fallback, min, max) {
  const number = Math.round(Number(value));
  return Math.max(min, Math.min(max, Number.isFinite(number) ? number : fallback));
}

function safeId(value, fallback = '') {
  const normalized = String(value || '')
    .normalize('NFKC')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return normalized || fallback;
}

function ipv4Kind(hostname) {
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return '';
  }
  if (parts[0] === 127) return 'local';
  if (
    parts[0] === 10
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168)
    || (parts[0] === 169 && parts[1] === 254)
  ) return 'lan';
  return 'cloud';
}

function classifyNodeAddress(baseUrl) {
  const normalized = normalizeBaseUrl(baseUrl);
  const url = new URL(normalized);
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (['localhost', '::1'].includes(hostname)) {
    return { baseUrl: normalized, addressKind: 'local', secureTransport: true };
  }
  const ipv4 = ipv4Kind(hostname);
  if (ipv4) {
    return {
      baseUrl: normalized,
      addressKind: ipv4,
      secureTransport: url.protocol === 'https:' || ipv4 === 'local'
    };
  }
  if (
    hostname.endsWith('.local')
    || !hostname.includes('.')
    || /^(?:fc|fd)[0-9a-f]{2}:/.test(hostname)
    || /^fe[89ab][0-9a-f]:/.test(hostname)
  ) {
    return { baseUrl: normalized, addressKind: 'lan', secureTransport: url.protocol === 'https:' };
  }
  return { baseUrl: normalized, addressKind: 'cloud', secureTransport: url.protocol === 'https:' };
}

function defaultGpuNode(legacy = {}) {
  return {
    id: DEFAULT_NODE_ID,
    name: '本机 ComfyUI',
    kind: 'local',
    enabled: true,
    autoDetect: legacy.autoDetect !== false,
    baseUrl: legacy.baseUrl || 'http://127.0.0.1:8188',
    apiKey: legacy.apiKey || '',
    credentialStatus: legacy.credentialStatus || (legacy.apiKey ? 'ready' : 'missing'),
    preservedEncryptedApiKey: legacy.preservedEncryptedApiKey || '',
    maxConcurrent: boundedInteger(legacy.maxConcurrent, 3, 1, 8),
    timeoutMinutes: boundedInteger(legacy.timeoutMinutes, 20, 1, 120),
    allowCloudAssets: false,
    inventory: legacy.inventory || null
  };
}

function normalizeGpuNode(raw, previous = null, index = 0) {
  const fallback = previous || defaultGpuNode();
  const id = safeId(raw?.id, fallback.id || `gpu-node-${index + 1}`);
  const baseUrl = normalizeBaseUrl(raw?.baseUrl || fallback.baseUrl);
  const address = classifyNodeAddress(baseUrl);
  const requestedKind = NODE_KINDS.includes(raw?.kind) ? raw.kind : fallback.kind;
  const kind = requestedKind === 'cloud' || address.addressKind === 'cloud'
    ? 'cloud'
    : requestedKind === 'lan' || address.addressKind === 'lan'
      ? 'lan'
      : 'local';
  if (kind === 'local' && address.addressKind !== 'local') {
    throw new Error(`${raw?.name || id} 标记为本机节点，但地址不是 127.0.0.1 或 localhost。`);
  }
  if (kind === 'cloud' && !address.secureTransport) {
    throw new Error(`${raw?.name || id} 是云端节点，必须使用 HTTPS。`);
  }
  let apiKey = typeof raw?.apiKey === 'string' && raw.apiKey.trim()
    ? raw.apiKey.trim()
    : fallback.apiKey || '';
  if (raw?.clearApiKey === true) apiKey = '';
  const receivedNewKey = typeof raw?.apiKey === 'string' && Boolean(raw.apiKey.trim());
  const preservedEncryptedApiKey = raw?.clearApiKey === true || receivedNewKey
    ? ''
    : fallback.preservedEncryptedApiKey || '';
  return {
    id,
    name: String(raw?.name || fallback.name || `GPU节点 ${index + 1}`).trim().slice(0, 80),
    kind,
    enabled: raw?.enabled === undefined ? fallback.enabled !== false : Boolean(raw.enabled),
    autoDetect: kind === 'local' && (raw?.autoDetect === undefined
      ? fallback.autoDetect !== false
      : Boolean(raw.autoDetect)),
    baseUrl,
    apiKey,
    credentialStatus: apiKey
      ? 'ready'
      : preservedEncryptedApiKey
        ? fallback.credentialStatus || 'ready'
        : 'missing',
    preservedEncryptedApiKey,
    maxConcurrent: boundedInteger(raw?.maxConcurrent, fallback.maxConcurrent || 1, 1, 8),
    timeoutMinutes: boundedInteger(raw?.timeoutMinutes, fallback.timeoutMinutes || 20, 1, 120),
    allowCloudAssets: kind === 'cloud' && Boolean(raw?.allowCloudAssets),
    inventory: raw?.inventory || (baseUrl === fallback.baseUrl ? fallback.inventory || null : null)
  };
}

function normalizeComfyTopology(comfy = {}, previousComfy = {}) {
  const previousNodes = Array.isArray(previousComfy.nodes) && previousComfy.nodes.length
    ? previousComfy.nodes
    : [defaultGpuNode(previousComfy)];
  const rawNodes = Array.isArray(comfy.nodes) && comfy.nodes.length
    ? comfy.nodes
    : [defaultGpuNode({ ...previousComfy, ...comfy })];
  const nodes = rawNodes.map((node, index) => {
    const previous = previousNodes.find((item) => item.id === node?.id) || previousNodes[index] || null;
    return normalizeGpuNode(node, previous, index);
  });
  const ids = nodes.map((node) => node.id);
  if (new Set(ids).size !== ids.length) throw new Error('GPU工作节点ID重复，请删除重复节点。');
  const enabledIds = new Set(nodes.filter((node) => node.enabled).map((node) => node.id));
  const fallbackId = nodes.find((node) => node.enabled)?.id || nodes[0]?.id || '';
  const previousBindings = previousComfy.agentNodeBindings || {};
  const requestedBindings = comfy.agentNodeBindings || {};
  const agentNodeBindings = Object.fromEntries(GPU_AGENT_KEYS.map((agent) => {
    const requested = requestedBindings[agent] ?? previousBindings[agent];
    return [agent, enabledIds.has(requested) ? requested : fallbackId];
  }));
  const primary = nodes.find((node) => node.id === agentNodeBindings.character) || nodes[0] || defaultGpuNode();
  return {
    ...comfy,
    nodes,
    agentNodeBindings,
    routingMode: 'manual',
    cloudTransferPolicy: 'explicit_per_node',
    // Legacy aliases keep old code and existing settings compatible.
    autoDetect: primary.autoDetect,
    baseUrl: primary.baseUrl,
    apiKey: primary.apiKey,
    credentialStatus: primary.credentialStatus,
    preservedEncryptedApiKey: primary.preservedEncryptedApiKey,
    maxConcurrent: primary.maxConcurrent,
    timeoutMinutes: primary.timeoutMinutes,
    inventory: primary.inventory
  };
}

function publicGpuNode(node) {
  const {
    apiKey,
    preservedEncryptedApiKey: _preservedEncryptedApiKey,
    ...safe
  } = node;
  return { ...safe, hasApiKey: Boolean(apiKey) };
}

function resolveAgentNode(comfy, agent) {
  if (!GPU_AGENT_KEYS.includes(agent)) throw new Error(`未知GPU节点类别：${agent}`);
  const topology = normalizeComfyTopology(comfy, comfy);
  const id = topology.agentNodeBindings[agent];
  const node = topology.nodes.find((item) => item.id === id && item.enabled);
  if (!node) throw new Error(`${agent} Agent 尚未分配可用GPU工作节点。`);
  if (node.kind === 'cloud' && !node.allowCloudAssets) {
    const error = new Error(`${node.name} 是云端GPU节点。请先在设置中明确允许向该节点传输剧本资产。`);
    error.code = 'CLOUD_ASSET_CONSENT_REQUIRED';
    throw error;
  }
  return { ...node, agent };
}

function createGpuNodeId() {
  return `gpu-${crypto.randomUUID()}`;
}

module.exports = {
  DEFAULT_NODE_ID,
  GPU_AGENT_KEYS,
  NODE_KINDS,
  classifyNodeAddress,
  createGpuNodeId,
  defaultGpuNode,
  normalizeComfyTopology,
  normalizeGpuNode,
  publicGpuNode,
  resolveAgentNode,
  safeId
};

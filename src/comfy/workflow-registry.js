const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WORKSPACE_PATHS, pathIsWithin, safeSegment } = require('../workspace');

const AGENTS = new Set(['character', 'scene', 'prop']);
const MAX_WORKFLOW_BYTES = 5 * 1024 * 1024;
const DANGEROUS_NODE = /(shell|command|terminal|power.?shell|python.?script|execute|download|install|subprocess)/i;

function stableJson(value) {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableJson(value[key])]));
  }
  return value;
}

function hashGraph(graph) {
  return crypto.createHash('sha256').update(JSON.stringify(stableJson(graph))).digest('hex');
}

function extractApiGraph(payload) {
  const candidate = payload?.prompt && typeof payload.prompt === 'object' ? payload.prompt : payload;
  if (!candidate || Array.isArray(candidate) || typeof candidate !== 'object') {
    throw new Error('工作流 JSON 不是对象。');
  }
  const entries = Object.entries(candidate);
  if (!entries.length || !entries.every(([, node]) => node && typeof node === 'object' && typeof node.class_type === 'string')) {
    if (Array.isArray(payload?.nodes)) {
      throw new Error('这是 ComfyUI 界面工作流，请先在 ComfyUI 中导出“API 格式”工作流。');
    }
    throw new Error('未识别到 API 格式节点（class_type）。');
  }
  return candidate;
}

function inspectWorkflow(payload, inventory = null) {
  const graph = extractApiGraph(payload);
  const nodeTypes = [...new Set(Object.values(graph).map((node) => node.class_type))].sort();
  const unsafeNodes = nodeTypes.filter((name) => DANGEROUS_NODE.test(name));
  if (unsafeNodes.length) throw new Error(`工作流包含高风险执行节点，已拒绝导入：${unsafeNodes.join('、')}`);
  const available = new Set(inventory?.nodeNames || []);
  const missingNodes = available.size ? nodeTypes.filter((name) => !available.has(name)) : [];
  const outputNodes = Object.values(graph).filter((node) => node.class_type === 'SaveImage').length;
  if (!outputNodes) throw new Error('工作流缺少 SaveImage 输出节点。');
  return {
    graph,
    sha256: hashGraph(graph),
    nodeTypes,
    missingNodes,
    outputNodes,
    compatible: available.size > 0 && missingNodes.length === 0
  };
}

async function knownComfyWorkflowFolders() {
  const candidates = [
    'E:\\ComfyUI\\user\\default\\workflows',
    'E:\\ComfyUI\\workflows',
    'C:\\ComfyUI\\user\\default\\workflows',
    'C:\\ComfyUI\\workflows'
  ];
  const existing = [];
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(candidate)).isDirectory()) existing.push(candidate);
    } catch {}
  }
  return existing;
}

async function findMatchingLocalWorkflow(hash) {
  const folders = await knownComfyWorkflowFolders();
  let inspected = 0;
  for (const folder of folders) {
    const pending = [folder];
    while (pending.length && inspected < 1000) {
      const current = pending.shift();
      let entries = [];
      try { entries = await fs.readdir(current, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (inspected >= 1000) break;
        const candidate = path.join(current, entry.name);
        if (entry.isDirectory()) pending.push(candidate);
        if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.json') continue;
        inspected += 1;
        try {
          const stat = await fs.stat(candidate);
          if (stat.size > MAX_WORKFLOW_BYTES) continue;
          const payload = JSON.parse(await fs.readFile(candidate, 'utf8'));
          if (hashGraph(extractApiGraph(payload)) === hash) return candidate;
        } catch {}
      }
    }
  }
  return null;
}

async function importWorkflow({ agent, filePath, inventory }) {
  if (!AGENTS.has(agent)) throw new Error('未知的子 Agent 工作流归属。');
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('只允许导入普通 JSON 文件。');
  if (stat.size > MAX_WORKFLOW_BYTES) throw new Error('工作流文件超过 5 MB。');
  const payload = JSON.parse(await fs.readFile(filePath, 'utf8'));
  const inspection = inspectWorkflow(payload, inventory);
  const directory = path.join(WORKSPACE_PATHS.workflows, safeSegment(agent));
  await fs.mkdir(directory, { recursive: true });
  const managedPath = path.join(directory, `${inspection.sha256}.json`);
  if (!pathIsWithin(managedPath, WORKSPACE_PATHS.workflows)) throw new Error('工作流保存路径越界。');
  if (!fsSync.existsSync(managedPath)) {
    const temporary = `${managedPath}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(inspection.graph, null, 2), 'utf8');
    await fs.rename(temporary, managedPath);
  }
  const localMatch = await findMatchingLocalWorkflow(inspection.sha256);
  return {
    agent,
    name: path.basename(filePath),
    sha256: inspection.sha256,
    managedPath,
    localMatch: localMatch || '',
    source: localMatch ? 'comfy-local-match' : 'managed-copy',
    nodeTypes: inspection.nodeTypes,
    missingNodes: inspection.missingNodes,
    outputNodes: inspection.outputNodes,
    compatible: inspection.compatible,
    importedAt: new Date().toISOString(),
    priority: inspection.compatible ? 'imported' : 'built-in-default'
  };
}

async function resolveWorkflowBinding(binding, inventory) {
  if (!binding?.managedPath || !pathIsWithin(binding.managedPath, WORKSPACE_PATHS.workflows)) {
    return { source: 'built-in-default', graph: null, reason: 'not-imported' };
  }
  try {
    const knownFolders = await knownComfyWorkflowFolders();
    const trustedLocalMatch = binding.localMatch && knownFolders.some((folder) => pathIsWithin(binding.localMatch, folder))
      ? binding.localMatch
      : '';
    const selectedPath = trustedLocalMatch && fsSync.existsSync(trustedLocalMatch)
      ? trustedLocalMatch
      : binding.managedPath;
    const payload = JSON.parse(await fs.readFile(selectedPath, 'utf8'));
    const inspection = inspectWorkflow(payload, inventory);
    if (inspection.sha256 !== binding.sha256) throw new Error('工作流哈希与导入记录不一致。');
    if (!inspection.compatible) {
      return { source: 'built-in-default', graph: null, reason: 'missing-nodes', missingNodes: inspection.missingNodes };
    }
    return { source: selectedPath === trustedLocalMatch ? 'comfy-local-match' : 'managed-copy', graph: inspection.graph, sha256: inspection.sha256 };
  } catch (error) {
    return { source: 'built-in-default', graph: null, reason: error.message };
  }
}

function adaptWorkflow(graph, { positivePrompt, negativePrompt, plan, filenamePrefix }) {
  const copy = JSON.parse(JSON.stringify(graph));
  const textNodes = Object.values(copy).filter((node) => node.class_type === 'CLIPTextEncode');
  textNodes.forEach((node, index) => {
    const current = String(node.inputs?.text || '');
    const looksNegative = /(negative|low quality|blurry|worst quality|nsfw)/i.test(current) || index === 1;
    node.inputs.text = looksNegative ? negativePrompt : positivePrompt;
  });
  for (const node of Object.values(copy)) {
    const inputs = node.inputs || {};
    if (node.class_type === 'CheckpointLoaderSimple' && plan.checkpoint) inputs.ckpt_name = plan.checkpoint;
    if (node.class_type === 'EmptyLatentImage') {
      inputs.width = plan.width;
      inputs.height = plan.height;
      inputs.batch_size = 1;
    }
    if (node.class_type === 'KSampler') {
      inputs.seed = plan.seed;
      inputs.steps = plan.steps;
      inputs.cfg = plan.cfg;
      if (plan.samplerName) inputs.sampler_name = plan.samplerName;
      if (plan.scheduler) inputs.scheduler = plan.scheduler;
    }
    if (node.class_type === 'SaveImage') inputs.filename_prefix = filenamePrefix;
  }
  return copy;
}

module.exports = {
  AGENTS,
  MAX_WORKFLOW_BYTES,
  adaptWorkflow,
  extractApiGraph,
  findMatchingLocalWorkflow,
  hashGraph,
  importWorkflow,
  inspectWorkflow,
  resolveWorkflowBinding
};

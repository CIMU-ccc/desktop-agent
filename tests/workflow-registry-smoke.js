const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

const root = path.join(__dirname, '..', 'workspace', 'tests', `workflow-smoke-${Date.now()}`);
process.env.DESKTOP_AGENT_WORKSPACE_DIR = root;
const {
  adaptWorkflow, importWorkflow, inspectWorkflow, resolveWorkflowBinding
} = require('../src/comfy/workflow-registry');

const graph = {
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'old.safetensors' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text: 'positive', clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'negative, blurry', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: 512, height: 512, batch_size: 1 } },
  5: { class_type: 'KSampler', inputs: { seed: 1, steps: 10, cfg: 7, sampler_name: 'euler', scheduler: 'normal' } },
  6: { class_type: 'SaveImage', inputs: { filename_prefix: 'old', images: ['5', 0] } }
};
const inventory = { nodeNames: [...new Set(Object.values(graph).map((node) => node.class_type))] };

(async () => {
  const source = path.join(root, 'input.json');
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(source, JSON.stringify(graph), 'utf8');
  const binding = await importWorkflow({ agent: 'scene', filePath: source, inventory });
  assert.equal(binding.compatible, true);
  const resolved = await resolveWorkflowBinding(binding, inventory);
  assert.ok(resolved.graph);
  const adapted = adaptWorkflow(resolved.graph, {
    positivePrompt: 'cinematic city', negativePrompt: 'anime', filenamePrefix: 'ScriptAgent/scene',
    plan: { checkpoint: 'new.safetensors', width: 1216, height: 704, seed: 99, steps: 28, cfg: 5, samplerName: 'dpmpp_2m', scheduler: 'karras' }
  });
  assert.equal(adapted['1'].inputs.ckpt_name, 'new.safetensors');
  assert.equal(adapted['4'].inputs.width, 1216);
  assert.equal(adapted['6'].inputs.filename_prefix, 'ScriptAgent/scene');
  assert.throws(() => inspectWorkflow({ 1: { class_type: 'ShellCommand', inputs: {} }, 2: graph[6] }, inventory), /高风险/);
  const fallback = await resolveWorkflowBinding({ ...binding, sha256: '0'.repeat(64) }, inventory);
  assert.equal(fallback.source, 'built-in-default');
  console.log('WORKFLOW_REGISTRY_SMOKE_OK', { sha256: binding.sha256, source: binding.source });
  await fs.rm(root, { recursive: true, force: true });
})().catch(async (error) => {
  console.error(error);
  await fs.rm(root, { recursive: true, force: true });
  process.exitCode = 1;
});

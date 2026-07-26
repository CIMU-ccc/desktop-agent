const http = require('node:http');
const assert = require('node:assert/strict');
const {
  discoverComfy,
  detectLocalComfy,
  fetchComfyImage,
  generateScreenplayImages,
  inventoryForAgent,
  normalizePlan,
  promptCompatibilityIssue,
  chooseIpAdapterAsset
} = require('../src/comfy/client');

const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

const objectInfo = {
  CheckpointLoaderSimple: { input: { required: { ckpt_name: [['Realistic_Vision_V6.0.safetensors', 'Deliberate_v2.safetensors']] } } },
  EmptyLatentImage: { input: { required: {} } },
  CLIPTextEncode: { input: { required: {} } },
  KSampler: { input: { required: {
    sampler_name: [['euler', 'dpmpp_2m_sde']],
    scheduler: [['normal', 'karras']]
  } } },
  LatentUpscale: { input: { required: {} } },
  VAEDecode: { input: { required: {} } },
  VAEDecodeTiled: { input: { required: {} } },
  VAEEncodeTiled: { input: { required: {} } },
  ImageCrop: { input: { required: {} } },
  ImageScale: { input: { required: {} } },
  SaveImage: { input: { required: {} } },
  IPAdapterAdvanced: { input: { required: {} } },
  IPAdapterModelLoader: { input: { required: { ipadapter_file: [['ip-adapter-plus_sd15.safetensors', 'ip-adapter_sd15.safetensors']] } } },
  CLIPVisionLoader: { input: { required: { clip_name: [['CLIP-ViT-H-14.safetensors']] } } },
  LoadImage: { input: { required: { image: [[
    'reference.png',
    'prop_planar_round_front_base_v5.png',
    'prop_planar_round_side_base_v5.png',
    'prop_planar_round_back_base_v5.png',
    'prop_planar_round_front_material_v1.png',
    'prop_planar_round_side_material_v1.png',
    'prop_planar_round_back_material_v1.png',
    'prop_planar_round_front_material_mask_v1.png',
    'prop_planar_round_side_material_mask_v1.png',
    'prop_planar_round_back_material_mask_v1.png'
  ]] } } },
  LoadImageMask: { input: { required: {} } },
  ColorTransfer: { input: { required: {} } },
  ImageBlend: { input: { required: {} } },
  FeatherMask: { input: { required: {} } },
  ImageCompositeMasked: { input: { required: {} } },
  AdjustContrast: { input: { required: {} } }
};

function itemPlan(checkpoint = 'Realistic_Vision_V6.0.safetensors') {
  return {
    checkpoint, width: 777, height: 999, steps: 28, cfg: 6,
    samplerName: 'dpmpp_2m_sde', scheduler: 'karras', seed: 42
  };
}

function screenplayResult(title) {
  const sourceRefs = [{ chunkIndex: 0, quote: '测试' }];
  const optimized = {
    character: { positivePrompt: 'cinematic single full body image of a fully clothed adult woman in a dark coat on a neutral background', negativePrompt: 'nsfw, nude, lingerie, low quality', layoutPrompt: 'deliver separate hero front side and back full body files', consistencyPrompt: 'same face hair proportions clothing and colors in all views', parameterRationale: '角色独立视图。' },
    scene: { positivePrompt: 'cinematic panoramic environment concept overview of a detailed rusty railway station at sunset', negativePrompt: 'nsfw, nude, studio portrait, low quality', layoutPrompt: 'wide establishing shot with full spatial depth and landmarks', consistencyPrompt: 'same station geography lighting direction and muted palette', parameterRationale: '场景全景。' },
    prop: { positivePrompt: 'single isolated worn brass pocket watch product reference on a neutral background, no people', negativePrompt: 'person, face, body, nsfw, nude, low quality', layoutPrompt: 'deliver separate front side and back orthographic files', consistencyPrompt: 'same proportions brass wear scratches and chain', parameterRationale: '道具独立视图。' }
  };
  return {
    version: 1,
    scriptTitle: title,
    styleBrief: '写实电影感，低饱和自然光',
    generatedAt: new Date().toISOString(),
    metadata: { chunkCount: 1, characterFactCount: 1, sceneFactCount: 1, propFactCount: 1 },
    characterAgent: { agentSummary: '完成', characters: [{
      name: '林夏', canonicalDescription: '主角', appearancePrompt: '短发年轻女性', wardrobePrompt: '深色风衣',
      personalityPerformancePrompt: '谨慎神情', consistencyAnchors: [], negativePrompt: '夸张妆容',
      referenceImage: 'reference.png',
      generationPlan: itemPlan(), comfyPrompt: optimized.character, sourceRefs
    }] },
    sceneAgent: { agentSummary: '完成', scenes: [{
      sceneId: 'S1', heading: '废弃车站', storyFunction: '线索场景', environmentPrompt: '锈蚀站台',
      lightingPrompt: '黄昏逆光', compositionPrompt: '宽银幕远景', continuityAnchors: [], negativePrompt: '现代广告',
      generationPlan: itemPlan(), comfyPrompt: optimized.scene, sourceRefs
    }] },
    propAgent: { agentSummary: '完成', props: [{
      name: '怀表', significance: '线索', designPrompt: '黄铜怀表', materialAndCondition: '氧化磨损',
      usagePrompt: '双手握紧', continuityRules: [], negativePrompt: '崭新镜面',
      geometryClass: 'planar_round',
      generationPlan: itemPlan(), comfyPrompt: optimized.prop, sourceRefs
    }] }
  };
}

async function main() {
  let promptCounter = 0;
  let activePosts = 0;
  let maxActivePosts = 0;
  let uploadedReferences = 0;
  const promptWorkflows = new Map();
  const submitted = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/object_info') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(objectInfo));
    }
    if (req.method === 'GET' && req.url === '/object_info/CheckpointLoaderSimple') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ CheckpointLoaderSimple: objectInfo.CheckpointLoaderSimple }));
    }
    if (req.method === 'GET' && req.url === '/system_stats') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ devices: [{ name: 'Mock GPU', type: 'cuda', vram_total: 12_000_000_000 }] }));
    }
    if (req.method === 'POST' && req.url === '/prompt') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        activePosts += 1;
        maxActivePosts = Math.max(maxActivePosts, activePosts);
        const payload = JSON.parse(body);
        submitted.push(payload.prompt);
        const promptId = `prompt-${++promptCounter}`;
        promptWorkflows.set(promptId, payload.prompt);
        setTimeout(() => {
          activePosts -= 1;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ prompt_id: promptId, number: promptCounter }));
        }, 45);
      });
      return;
    }
    if (req.method === 'POST' && req.url === '/upload/image') {
      req.on('data', () => {});
      req.on('end', () => {
        uploadedReferences += 1;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ name: `reference-${uploadedReferences}.png`, subfolder: 'DesktopAgent/references', type: 'input' }));
      });
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/history/')) {
      const promptId = decodeURIComponent(req.url.slice('/history/'.length));
      const workflow = promptWorkflows.get(promptId) || {};
      const outputs = Object.fromEntries(Object.entries(workflow)
        .filter(([, node]) => node.class_type === 'SaveImage')
        .map(([nodeId, node]) => [nodeId, { images: [{
          filename: `${node.inputs.filename_prefix}_00001_.png`, subfolder: '', type: 'output'
        }] }]));
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({
        [promptId]: {
          status: { completed: true, status_str: 'success' },
          outputs
        }
      }));
    }
    if (req.method === 'GET' && req.url.startsWith('/view?')) {
      res.setHeader('Content-Type', 'image/png');
      return res.end(tinyPng);
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const settings = {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    apiKey: '', maxConcurrent: 3, timeoutMinutes: 1
  };
  try {
    const inventory = await discoverComfy(settings, new AbortController().signal);
    const detected = await detectLocalComfy(settings, new AbortController().signal);
    assert.equal(detected, settings.baseUrl);
    assert.equal(inventory.readyForCoreWorkflow, true);
    assert.equal(inventory.checkpoints.length, 2);
    assert.equal(inventory.capabilities.ipAdapter.available, true);
    const liveLikeAdapters = [
      'ip-adapter-faceid-plusv2_sd15.bin',
      'ip-adapter-full-face_sd15.safetensors',
      'ip-adapter-plus_sd15.safetensors',
      'ip-adapter_sd15.safetensors'
    ];
    assert.equal(chooseIpAdapterAsset(liveLikeAdapters, 'SD 1.5', 'character'), 'ip-adapter_sd15.safetensors');
    assert.equal(chooseIpAdapterAsset(liveLikeAdapters, 'SD 1.5', 'prop'), 'ip-adapter-plus_sd15.safetensors');
    assert.equal(inventoryForAgent(inventory).checkpoints[0], 'Realistic_Vision_V6.0.safetensors');
    const normalized = normalizePlan({ checkpoint: 'missing', width: 777, height: 999 }, inventory, 'character');
    assert.equal(normalized.checkpoint, 'Realistic_Vision_V6.0.safetensors');
    assert.equal(normalized.width % 64, 0);
    assert.equal(normalized.height % 64, 0);
    assert.match(promptCompatibilityIssue('暖黄家庭场景，父女在饭桌旁讨论文件', 'SD 1.5'), /需要英文/);
    assert.equal(promptCompatibilityIssue('cinematic wide film still of a modest family dining room with fully clothed adult characters', 'SD 1.5'), '');

    const progress = [];
    const [first, second] = await Promise.all([
      generateScreenplayImages({
        settings, inventory, result: screenplayResult('剧本 A'), signal: new AbortController().signal,
        allowPropCalibration: true,
        outputContext: { scope: 'project', runId: 'run_comfy_smoke_a' },
        onProgress: (event) => progress.push(event)
      }),
      generateScreenplayImages({
        settings, inventory, result: screenplayResult('剧本 B'), signal: new AbortController().signal,
        allowPropCalibration: true,
        onProgress: (event) => progress.push(event)
      })
    ]);
    assert.equal(first.comfyGeneration.completed, 3);
    assert.equal(second.comfyGeneration.completed, 3);
    assert.equal(submitted.length, 6);
    const savePrefixes = submitted.flatMap((workflow) => Object.values(workflow)
      .filter((node) => node.class_type === 'SaveImage')
      .map((node) => node.inputs.filename_prefix));
    assert.ok(savePrefixes.some((prefix) =>
      prefix.startsWith('DesktopAgent/_staging/project/run_comfy_smoke_a/')
    ));
    assert.equal(uploadedReferences, 0);
    assert.ok(maxActivePosts >= 2, 'multiple screenplay jobs were not submitted concurrently');
    assert.equal(submitted[0]['4'].inputs.ckpt_name, 'Realistic_Vision_V6.0.safetensors');
    assert.ok(Object.values(submitted[0]).some((node) => node.class_type === 'CLIPTextEncode' && /fully clothed adult/.test(node.inputs.text)));
    assert.match(submitted[0]['7'].inputs.text, /nsfw, nude, naked/);
    assert.ok(submitted.some((workflow) => workflow['10']?.class_type === 'IPAdapterAdvanced'));
    assert.ok(submitted.some((workflow) => workflow['15']?.class_type === 'ColorTransfer'));
    assert.ok(submitted.some((workflow) => workflow['20']?.class_type === 'ImageCompositeMasked'));
    assert.equal(first.characterAgent.characters[0].generation.sourceReferenceImage, 'reference.png');
    assert.equal(first.characterAgent.characters[0].generation.consistencyMethod, 'direct_face_reference_single_graph');
    assert.equal(first.characterAgent.characters[0].generation.promptIds.length, 1);
    assert.equal(first.propAgent.props[0].generation.promptIds.length, 1);
    assert.deepEqual(first.characterAgent.characters[0].generation.images.map((item) => item.view), ['hero', 'front', 'side', 'back']);
    assert.deepEqual(first.sceneAgent.scenes[0].generation.images.map((item) => item.view), ['panorama']);
    assert.deepEqual(first.propAgent.props[0].generation.images.map((item) => item.view), ['front', 'side', 'back']);
    assert.equal(first.characterAgent.characters[0].generation.workflowLane, 'character');
    assert.equal(first.sceneAgent.scenes[0].generation.workflowLane, 'scene');
    assert.equal(first.propAgent.props[0].generation.workflowLane, 'prop');
    assert.equal(first.propAgent.props[0].generation.geometryClass, 'planar_round');
    assert.equal(first.propAgent.props[0].generation.workflowProfile, 'prop_planar_round_independent_img2img_masked_material_v1');
    assert.ok(progress.some((event) => event.stage === 'comfy' && event.status === 'done'));
    const image = await fetchComfyImage(settings, first.characterAgent.characters[0].generation.images[0]);
    assert.match(image, /^data:image\/png;base64,/);
    console.log('COMFY_MULTI_SCRIPT_CONCURRENCY_OK', {
      checkpoints: inventory.checkpoints.length,
      submitted: submitted.length,
      uploadedReferences,
      maxActivePosts,
      firstCompleted: first.comfyGeneration.completed,
      secondCompleted: second.comfyGeneration.completed
    });
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

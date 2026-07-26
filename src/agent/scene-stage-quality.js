const { z } = require('zod');
const { invokeStructuredAgent } = require('./structured');
const { logEvent } = require('../system-log');

const SCENE_WORKFLOW_THRESHOLD = 85;
const SCENE_FINAL_THRESHOLD = 85;
const SCENE_REQUIRED_METRICS = Object.freeze([
  'script_semantic_fidelity',
  'spatial_layout_usability',
  'visual_style_fidelity',
  'technical_quality',
  'production_usability'
]);

const sceneMetricSchema = z.object({
  key: z.string(),
  score: z.number().min(0).max(100),
  evidence: z.array(z.string()).max(5)
});

const sceneFailureSchema = z.object({
  code: z.string(),
  expected: z.string(),
  observed: z.string(),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']),
  repairInstruction: z.string()
});

const sceneCriticSchema = z.object({
  promptSimilarityScore: z.number().min(0).max(100),
  styleConsistencyScore: z.number().min(0).max(100),
  metrics: z.array(sceneMetricSchema).min(5).max(7),
  hardFailures: z.array(sceneFailureSchema).max(6),
  strengths: z.array(z.string()).max(5),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']),
  confidence: z.number().min(0).max(100)
});

async function reviewSceneEnvironment({
  criticSettings,
  sceneSpec,
  styleBible,
  imageDataUrl,
  workflowThreshold = SCENE_WORKFLOW_THRESHOLD,
  finalThreshold = SCENE_FINAL_THRESHOLD,
  signal
}) {
  const effectiveWorkflowThreshold = Math.max(
    1,
    Math.min(100, Math.round(Number(workflowThreshold) || SCENE_WORKFLOW_THRESHOLD))
  );
  const effectiveFinalThreshold = Math.max(
    1,
    Math.min(100, Math.round(Number(finalThreshold) || SCENE_FINAL_THRESHOLD))
  );
  const frozenSceneSpec = {
    sceneId: sceneSpec?.sceneId,
    heading: sceneSpec?.heading,
    ...(Array.isArray(sceneSpec?.scriptFacts) ? { scriptFacts: sceneSpec.scriptFacts } : {}),
    ...(sceneSpec?.environmentPrompt ? { environmentPrompt: sceneSpec.environmentPrompt } : {}),
    ...(sceneSpec?.lightingPrompt ? { lightingPrompt: sceneSpec.lightingPrompt } : {}),
    ...(sceneSpec?.compositionPrompt ? { compositionPrompt: sceneSpec.compositionPrompt } : {}),
    ...(Array.isArray(sceneSpec?.continuityAnchors) ? { continuityAnchors: sceneSpec.continuityAnchors } : {})
  };
  const result = await invokeStructuredAgent({
    settings: criticSettings,
    name: 'scene_environment_workflow_critic',
    schema: sceneCriticSchema,
    signal,
    maxTokens: 900,
    systemPrompt: `你是独立的影视场景资产批判 Agent。只审核一张场景全景图，不参与创作。
必须输出精确、可复核的结构化评分，不能因为画面漂亮而提高分数。
逐项核对剧本场景事实、前中后景与走位空间、冻结风格、技术瑕疵和后续分镜可用性。
绝对无人意味着画面中不能出现人物、剪影、倒影中的人或可识别人脸；出现任一项必须列为 hardFailure。
文字、logo、水印、乱码、高饱和赛博朋克、近景人物肖像、空间被裁切也必须从严扣分。
冻结场景规格只包含剧本事实；不得把生成阶段的临时修复措辞、物件数量、UI图形类型或工作流参数升级为剧本硬要求。
广角建立镜头允许非核心前景家具作为框景自然触及或越出画面边缘；只要核心地标、主走道、前中后景和后续走位空间完整，这不属于裁切失败，也不能因此扣技术质量。
promptSimilarityScore 衡量图片对全部场景提示词事实的整体相似度。
styleConsistencyScore 衡量对冻结风格圣经的符合度。两个分数均达到 ${effectiveFinalThreshold} 即满足当前场景验收线，但仍必须按画面事实客观评分。
metrics 必须且只能至少覆盖：${SCENE_REQUIRED_METRICS.join('、')}。
rootCause 必须定位为 specialist_prompt、comfy_workflow、checkpoint_capability、generation_parameters 或 mixed。`,
    input: [
      {
        type: 'text',
        text: `【冻结场景规格】\n${JSON.stringify(frozenSceneSpec)}\n\n【冻结风格圣经】\n${JSON.stringify(styleBible || {})}\n\n图片是场景 Agent 独立工作流的 panorama 最终输出。不得引用人物 Agent 或道具 Agent 的数据。`
      },
      { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } }
    ]
  });
  const byKey = new Map(result.metrics.map((metric) => [metric.key, metric]));
  const missingMetrics = SCENE_REQUIRED_METRICS.filter((key) => !byKey.has(key));
  const workflowScore = missingMetrics.length
    ? 0
    : Math.min(...SCENE_REQUIRED_METRICS.map((key) => byKey.get(key).score));
  const workflowPassed = missingMetrics.length === 0
    && workflowScore >= effectiveWorkflowThreshold
    && result.hardFailures.length === 0;
  const finalPassed = workflowPassed
    && result.promptSimilarityScore >= effectiveFinalThreshold
    && result.styleConsistencyScore >= effectiveFinalThreshold;
  const reviewed = {
    ...result,
    requiredMetrics: [...SCENE_REQUIRED_METRICS],
    missingMetrics,
    workflowThreshold: effectiveWorkflowThreshold,
    finalThreshold: effectiveFinalThreshold,
    workflowScore,
    workflowPassed,
    finalPassed
  };
  logEvent('critic.scene_environment.reviewed', reviewed);
  return reviewed;
}

module.exports = {
  SCENE_FINAL_THRESHOLD,
  SCENE_REQUIRED_METRICS,
  SCENE_WORKFLOW_THRESHOLD,
  reviewSceneEnvironment,
  sceneCriticSchema
};

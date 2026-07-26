const { invokeStructuredAgent } = require('./structured');
const { generationTasks } = require('../comfy/client');
const { logEvent } = require('../system-log');
const {
  criticItemScoreSchema,
  qualityDeliverySchema
} = require('../script/schemas');

const QUALITY_THRESHOLDS = Object.freeze({
  character: 99,
  scene: 85,
  prop: 85
});
const QUALITY_THRESHOLD = Math.min(...Object.values(QUALITY_THRESHOLDS));
const MAX_ATTEMPTS = 3;

function criticSystemPrompt(thresholds) {
  return `你是独立的影视视觉质量批判 Agent，只负责审查，不参与创作，也不得修改其他 Agent 的数据。
评分必须严格、可复核，范围 0 到 100。评分必须反映图片本身，不能为了迎合通过阈值抬分。当前人工设置的通过阈值为：人物 ${thresholdForCategory('character', thresholds)}，场景 ${thresholdForCategory('scene', thresholds)}，道具 ${thresholdForCategory('prop', thresholds)}。
不要因为画面美观而提高相似度；未在图片中明确可见的提示词要求必须扣分。必须区分问题主要来自 specialist_prompt、comfy_workflow、checkpoint_capability、generation_parameters 或 mixed，并给出可执行的工作流建议。输出必须满足结构化 Schema。`;
}

const REQUIRED_VIEWS = Object.freeze({
  character: ['hero', 'front', 'side', 'back'],
  scene: ['panorama'],
  prop: ['front', 'side', 'back']
});

function normalizeQualityThresholds(value = QUALITY_THRESHOLDS) {
  return Object.fromEntries(Object.keys(QUALITY_THRESHOLDS).map((category) => {
    const candidate = Number(value?.[category]);
    return [
      category,
      Math.max(1, Math.min(100, Number.isFinite(candidate)
        ? Math.round(candidate)
        : QUALITY_THRESHOLDS[category]))
    ];
  }));
}

function thresholdForCategory(category, thresholds = QUALITY_THRESHOLDS) {
  const normalized = normalizeQualityThresholds(thresholds);
  return normalized[category] || Math.min(...Object.values(normalized));
}

function isCriticInfrastructureError(error) {
  const message = `${error?.status || ''} ${error?.message || ''}`.toLowerCase();
  return /\b401\b|\b403\b|\b429\b|\b5\d\d\b|unauthorized|forbidden|api key|model.*not found|无权访问|不支持.*图片|vision.*not supported|fetch failed|timed?\s*out|gateway|cloudflare|econnrefused/.test(message);
}

function criticUnavailable(error) {
  const wrapped = new Error(`批判 Agent 当前不可用，已停止质量重试且未把资产误判为失败：${error.message}`);
  wrapped.name = 'CriticUnavailableError';
  wrapped.code = 'CRITIC_UNAVAILABLE';
  return wrapped;
}

function promptForTask(task, styleBrief) {
  const optimized = task.item.comfyPrompt?.positivePrompt
    ? `；实际送入 ComfyUI 的优化词：${task.item.comfyPrompt.positivePrompt}`
    : '';
  if (task.type === 'character') {
    return [styleBrief, task.item.appearancePrompt, task.item.wardrobePrompt, task.item.personalityPerformancePrompt].join('；') + optimized;
  }
  if (task.type === 'scene') {
    return [styleBrief, task.item.environmentPrompt, task.item.lightingPrompt, task.item.compositionPrompt].join('；') + optimized;
  }
  return [styleBrief, task.item.designPrompt, task.item.materialAndCondition, task.item.usagePrompt].join('；') + optimized;
}

function taskLabel(task) {
  return task.type === 'scene' ? task.item.heading : task.item.name;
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

async function imageContent(loadImage, imageRef) {
  const dataUrl = await loadImage(imageRef);
  return { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } };
}

function failedGenerationReview(task, attempt, thresholds) {
  const threshold = thresholdForCategory(task.type, thresholds);
  return {
    taskId: task.taskId,
    entityId: task.item?.entityId,
    category: task.type,
    label: taskLabel(task),
    attempt,
    promptSimilarityScore: 0,
    styleConsistencyScore: 0,
    confidence: 100,
    issues: [task.item.generation?.error || '没有可供批判模型审查的生成图片。'],
    revisionInstructions: ['检查 ComfyUI 工作流、模型兼容性与生成参数后重新生成。'],
    rootCause: 'comfy_workflow',
    workflowRecommendations: ['确认分类工作流、必要节点与模型文件均已识别。'],
    threshold,
    passed: false
  };
}

async function reviewTask({ criticSettings, result, task, loadImage, attempt, thresholds, signal }) {
  if (task.item.generation?.status !== 'done' || !task.item.generation.images?.[0]) {
    return failedGenerationReview(task, attempt, thresholds);
  }
  const expectedViews = REQUIRED_VIEWS[task.type];
  const images = task.item.generation.images || [];
  const receivedViews = images.map((image) => image.view).filter(Boolean);
  const missingViews = expectedViews.filter((view) => !receivedViews.includes(view));
  if (missingViews.length) {
    return {
      ...failedGenerationReview(task, attempt, thresholds),
      issues: [`分类工作流缺少必要视图：${missingViews.join('、')}。当前收到：${receivedViews.join('、') || '未标记'}。`],
      workflowRecommendations: [`重新运行 ${task.type} 分类工作流并完整生成 ${expectedViews.join('/')}。`]
    };
  }
  try {
    const threshold = thresholdForCategory(task.type, thresholds);
    const content = [
      {
        type: 'text',
        text: `任务编号：${task.taskId}\n类别：${task.type}\n本类别通过阈值：${threshold}\n独立工作流通道：${task.item.generation.workflowLane || task.type}\n总控风格：${result.styleBrief}\n本通道唯一允许读取的冻结风格圣经：${JSON.stringify(result.styleBible || {})}\n待核对提示词：${promptForTask(task, result.styleBrief)}\n工作流：${task.item.generation.workflowProfile || 'unknown'}\n一致性方法：${task.item.generation.consistencyMethod || 'unknown'}\n图片顺序：${images.map((image) => image.view).join('、')}\n只审查本通道图片：promptSimilarityScore 评价提示词语义和必要视图；styleConsistencyScore 评价本通道图片对冻结风格圣经的符合度。人物和道具还必须检查所有视图是否为同一身份/同一设计。不得引用、推测或评价其他子 Agent 的任务数据。两个分数都按最差必要视图从严给出。`
      }
    ];
    for (const image of images) content.push(await imageContent(loadImage, image));
    const score = await invokeStructuredAgent({
      settings: criticSettings,
      name: `${task.type}_prompt_image_critic`,
      systemPrompt: criticSystemPrompt(thresholds),
      schema: criticItemScoreSchema,
      input: content,
      signal
    });
    const passed = score.promptSimilarityScore >= threshold
      && score.styleConsistencyScore >= threshold;
    const review = {
      taskId: task.taskId,
      entityId: task.item?.entityId,
      category: task.type,
      label: taskLabel(task),
      attempt,
      promptSimilarityScore: score.promptSimilarityScore,
      styleConsistencyScore: score.styleConsistencyScore,
      confidence: score.confidence,
      issues: score.mismatches,
      revisionInstructions: score.revisionInstructions,
      rootCause: score.rootCause || 'mixed',
      workflowRecommendations: score.workflowRecommendations || [],
      threshold,
      passed
    };
    logEvent('critic.task.reviewed', {
      taskId: task.taskId,
      category: task.type,
      attempt,
      expectedViews,
      receivedViews,
      workflowProfile: task.item.generation.workflowProfile,
      workflowLane: task.item.generation.workflowLane,
      score,
      styleConsistencyScore: score.styleConsistencyScore,
      threshold,
      passed
    });
    return review;
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw error;
    if (isCriticInfrastructureError(error)) throw criticUnavailable(error);
    return {
      taskId: task.taskId,
      entityId: task.item?.entityId,
      category: task.type,
      label: taskLabel(task),
      attempt,
      promptSimilarityScore: 0,
      styleConsistencyScore: 0,
      confidence: 0,
      issues: [`批判模型无法完成视觉评分：${error.message}`],
      revisionInstructions: ['确认批判 Agent 使用支持图片输入与结构化输出的视觉模型。'],
      rootCause: 'mixed',
      workflowRecommendations: ['将批判 Agent 切换为稳定支持多图输入的视觉模型。'],
      threshold: thresholdForCategory(task.type, thresholds),
      passed: false
    };
  }
}

async function reviewQualityRound({
  criticSettings, result, pendingTaskIds, loadImage, attempt, thresholds, signal, onProgress
}) {
  const allTasks = generationTasks(result);
  const pending = new Set(pendingTaskIds || allTasks.map((task) => task.taskId));
  const tasks = allTasks.filter((task) => pending.has(task.taskId));
  onProgress?.({
    stage: 'critic', status: 'running', completed: 0, total: tasks.length,
    message: `批判 Agent 正在进行第 ${attempt}/${MAX_ATTEMPTS} 轮独立评分`, percent: 96
  });
  let completed = 0;
  const reviews = await mapWithConcurrency(tasks, 3, async (task) => {
    const review = await reviewTask({
      criticSettings, result, task, loadImage, attempt, thresholds, signal
    });
    completed += 1;
    onProgress?.({
      stage: 'critic', status: completed === tasks.length ? 'done' : 'running',
      completed, total: tasks.length,
      message: `批判 Agent 已评分 ${completed}/${tasks.length} 项`, percent: 96 + Math.round((completed / Math.max(1, tasks.length)) * 2)
    });
    return review;
  });
  const styleConsistencyScore = reviews.length
    ? Math.min(...reviews.map((review) => review.styleConsistencyScore))
    : 0;
  return {
    styleReview: {
      styleConsistencyScore,
      sharedStyleEvidence: ['三个独立通道分别对同一冻结风格圣经评分；总控取最低分。'],
      styleConflicts: reviews.flatMap((review) => review.issues),
      sharedRevisionInstructions: [],
      confidence: reviews.length ? Math.min(...reviews.map((review) => review.confidence)) : 0
    },
    reviews
  };
}

async function createDirectorDelivery({ directorSettings, result, passed, failed, signal }) {
  try {
    return await invokeStructuredAgent({
      settings: directorSettings,
      name: 'quality_delivery_director',
      systemPrompt: `你是总控 Agent。用自然、简洁的中文对客户交付质量审查结果。
passedMessage 只谈合格项；failedMessage 只谈三次失败、需要人工接管的项目。两类信息绝对不能混写。若某类为空，明确说该类为空。不得虚构分数。`,
      schema: qualityDeliverySchema,
      input: JSON.stringify({
        styleBrief: result.styleBrief,
        passed: passed.map((item) => ({ label: item.label, category: item.category, prompt: item.promptSimilarityScore, style: item.styleConsistencyScore })),
        failed: failed.map((item) => ({ label: item.label, category: item.category, issues: item.issues }))
      }),
      signal
    });
  } catch (error) {
    return {
      passedMessage: passed.length
        ? `已通过质量闸门：${passed.map((item) => item.label).join('、')}。`
        : '本轮没有达到对应类别质量闸门的项目。',
      failedMessage: failed.length
        ? `以下项目连续三次未通过，需要人工接管：${failed.map((item) => item.label).join('、')}。`
        : '没有需要人工接管的失败项目。'
    };
  }
}

function finalizeQualityReview(records, rounds, thresholds = QUALITY_THRESHOLDS) {
  const normalizedThresholds = normalizeQualityThresholds(thresholds);
  const passed = [];
  const failed = [];
  for (const record of records.values()) {
    const normalized = {
      taskId: record.taskId,
      entityId: record.entityId,
      category: record.category,
      label: record.label,
      attempts: record.attempt,
      promptSimilarityScore: record.promptSimilarityScore,
      styleConsistencyScore: record.styleConsistencyScore,
      confidence: record.confidence,
      issues: record.issues,
      revisionInstructions: record.revisionInstructions,
      rootCause: record.rootCause,
      workflowRecommendations: record.workflowRecommendations || [],
      threshold: record.threshold || thresholdForCategory(record.category, normalizedThresholds),
      status: record.passed ? 'passed' : 'manual_takeover'
    };
    (record.passed ? passed : failed).push(normalized);
  }
  return {
    threshold: Math.min(...Object.values(normalizedThresholds)),
    thresholds: normalizedThresholds,
    maxAttempts: MAX_ATTEMPTS,
    scoreType: 'vision_model_assessment',
    passed,
    failed,
    rounds
  };
}

module.exports = {
  MAX_ATTEMPTS,
  QUALITY_THRESHOLD,
  QUALITY_THRESHOLDS,
  createDirectorDelivery,
  finalizeQualityReview,
  isCriticInfrastructureError,
  normalizeQualityThresholds,
  reviewQualityRound,
  thresholdForCategory
};

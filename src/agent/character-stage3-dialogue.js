const { EXECUTION_CONFIRMATION_PHRASE, normalizeViewMode } = require('./character-stage3-ipc');

const CONFIRM_EXECUTION_PHRASE = EXECUTION_CONFIRMATION_PHRASE;
const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;

function latestUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user' && typeof message.content === 'string') return message.content.trim();
  }
  return '';
}

function classifyCharacterStage3Dialogue(messages) {
  const text = latestUserText(messages);
  if (!text) return { action: 'none', text };
  if (text === CONFIRM_EXECUTION_PHRASE) return { action: 'execute', text };
  const requestsCharacterTurnaround = /(?:人物|角色).{0,12}(?:第三阶段|三视图|正侧背|侧面.{0,8}背面|turnaround)/iu.test(text)
    || /(?:第三阶段|三视图|正侧背).{0,12}(?:人物|角色)/iu.test(text)
    || /人物三视图|角色三视图/iu.test(text)
    || /(?:人物|角色).{0,16}(?:正面.{0,8}侧面|暂停背面|不生成背面|只用正面.{0,4}侧面)/iu.test(text);
  return { action: requestsCharacterTurnaround ? 'plan' : 'none', text };
}

function formatCharacterStage3Plan(plan) {
  const viewMode = normalizeViewMode(plan?.viewMode);
  const frontSideOnly = viewMode === 'front_side_v1';
  const sideStages = Array.isArray(plan?.lanes?.side?.stages) ? plan.lanes.side.stages.join(' → ') : '';
  const backStages = Array.isArray(plan?.lanes?.back?.stages) ? plan.lanes.back.stages.join(' → ') : '';
  const frozenInputs = Array.isArray(plan?.frozenInputs) ? plan.frozenInputs.map((item) => `- ${item}`).join('\n') : '- 未知';
  const repairs = Array.isArray(plan?.repairRouting) ? plan.repairRouting.join('、') : '';
  return [
    `【人物第三阶段执行计划·${frontSideOnly ? '正面＋侧面' : '正侧背三视图'}】`,
    `质量门槛：${Number(plan?.threshold || 85)} 分；同一画质任务最多 ${Number(plan?.maxAttemptsPerTask || 3)} 次。`,
    '正面：复用已批准的正面全身基准，不重复生成。',
    `侧面独立链：${sideStages}`,
    frontSideOnly
      ? '背面：已暂停；不生成、不审查，也不作为本次交付门槛。'
      : `背面独立链：${backStages}`,
    `定向修复：${repairs}`,
    '冻结并复核：',
    frozenInputs,
    `故障策略：${plan?.infrastructurePolicy || '基础设施故障不消耗画质失败次数。'}`,
    frontSideOnly
      ? '安全约束：侧面工作流不读取其他 Agent 输出；界面不能传入路径、脚本或工作流。'
      : '安全约束：侧面与背面工作流互不读取输出，也不读取其他 Agent 输出；界面不能传入路径、脚本或工作流。',
    `若同意启动，请单独回复：${CONFIRM_EXECUTION_PHRASE}`
  ].filter(Boolean).join('\n');
}

function viewLabel(view) {
  return view === 'side' ? '侧面' : view === 'back' ? '背面' : view === 'joint' ? '联合检查' : String(view || '任务');
}

function formatCharacterStage3Transition(transition) {
  const data = transition?.data || {};
  const frontSideOnly = normalizeViewMode(transition?.viewMode) === 'front_side_v1';
  if (frontSideOnly && data.view === 'back') return '';
  switch (transition?.event) {
    case 'inputs.frozen':
    case 'state.resumed':
      return '【人物第三阶段】输入、风格与工具链指纹已冻结，开始执行。';
    case 'comfy.detected':
      return '【人物第三阶段】ComfyUI 与专属模型/节点已复核通过。';
    case 'lane.attempt_started':
      return `【人物第三阶段】${viewLabel(data.view)}第 ${Number(data.attempt || 1)} 次操作：${data.repair?.kind || 'generate'}。`;
    case 'lane.preflight_failed':
    case 'lane.alpha_failed':
    case 'lane.final_review_failed':
      return `【人物第三阶段·不合格】${viewLabel(data.view)}未通过，已定位为 ${data.selectedRepair || '定向修复'}，准备同通道返工。`;
    case 'lane.passed':
      return `【人物第三阶段·合格】${viewLabel(data.view)}已通过，分数 ${Number(data.score || 0)}。`;
    case 'infrastructure.retry':
      return `【人物第三阶段·运行故障】${viewLabel(data.view)}的 ${data.phase || '当前步骤'} 暂时失败，重试 ${Number(data.retry || 1)}/${Number(data.retryLimit || 3)}；不计入画质失败。`;
    case 'joint.failed':
      return `【人物第三阶段·不合格】${frontSideOnly ? '正面＋侧面' : '三视图'}联合检查第 ${Number(data.attempt || 1)} 次未通过，按批判结果返回对应独立通道修复。`;
    case 'joint.passed':
      return `【人物第三阶段·合格】${frontSideOnly ? '正面＋侧面' : '三视图'}联合检查通过，分数 ${Number(data.score || 0)}。`;
    case 'human_takeover_required':
      return `【人物第三阶段·人工接管】${data.message || '自动修复已到上限。'}`;
    case 'stage3.approved_readonly':
      return '【人物第三阶段·合格】资产包已按只读方式登记，其他 Agent 只能读取批准资产，不能改写。';
    default:
      return '';
  }
}

function formatCharacterStage3Result(result, requestedViewMode) {
  const frontSideOnly = normalizeViewMode(requestedViewMode ?? result?.viewMode) === 'front_side_v1';
  if (result?.status === 'approved') {
    return frontSideOnly
      ? '【人物第三阶段·合格交付】正面基准、侧面资产及双视图联合一致性检查全部通过；背面保持暂停，批准资产与不合格记录已分开保存。'
      : '【人物第三阶段·合格交付】正面、侧面、背面及三视图联合一致性检查全部通过；批准资产与不合格记录已分开保存。';
  }
  if (result?.status === 'human_takeover') {
    const takeover = result.humanTakeover || {};
    return `【人物第三阶段·未合格/人工接管】${takeover.message || '自动处理未达到质量门槛。'} 合格资产保持独立，不会与失败结果混放。`;
  }
  if (result?.status === 'cancelled') return '【人物第三阶段】执行已停止，已完成的状态记录保留，可安全续跑。';
  return `【人物第三阶段】执行结束，状态：${String(result?.status || 'unknown')}。`;
}

function createCharacterStage3DialogueRouter({
  controller,
  now = () => Date.now(),
  approvalTtlMs = DEFAULT_APPROVAL_TTL_MS
} = {}) {
  if (!controller || typeof controller.plan !== 'function'
    || typeof controller.execute !== 'function' || typeof controller.cancel !== 'function') {
    throw new Error('CHARACTER_STAGE3_DIALOGUE_CONTROLLER_REQUIRED');
  }
  const pendingApprovals = new Map();

  async function emit(onChunk, content) {
    if (content && typeof onChunk === 'function') await onChunk(content);
  }

  async function showPlan(scriptId, onChunk) {
    const plan = await controller.plan({});
    pendingApprovals.set(scriptId, {
      taskId: plan.taskId,
      viewMode: normalizeViewMode(plan.viewMode),
      expiresAt: now() + approvalTtlMs
    });
    await emit(onChunk, formatCharacterStage3Plan(plan));
    return { handled: true, action: 'plan', status: 'awaiting_confirmation', plan };
  }

  async function route({ scriptId, messages, signal, onChunk } = {}) {
    if (typeof scriptId !== 'string' || !scriptId) throw new Error('CHARACTER_STAGE3_DIALOGUE_SCRIPT_ID_REQUIRED');
    const intent = classifyCharacterStage3Dialogue(messages);
    if (intent.action === 'none') return { handled: false, action: 'none' };
    if (intent.action === 'plan') return showPlan(scriptId, onChunk);

    const pending = pendingApprovals.get(scriptId);
    if (!pending || pending.expiresAt < now()) {
      pendingApprovals.delete(scriptId);
      await emit(onChunk, '尚未建立有效的人物第三阶段执行计划。下面先展示计划；阅读后请再次单独回复确认短语。\n');
      return showPlan(scriptId, onChunk);
    }

    // One confirmation authorizes one run only. Delete before awaiting to prevent replay/concurrent execution.
    pendingApprovals.delete(scriptId);
    await emit(onChunk, '【人物第三阶段】已收到明确确认，正在启动安全执行链。\n');
    const abort = () => controller.cancel();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) {
      abort();
      signal.removeEventListener('abort', abort);
      throw Object.assign(new Error('Character stage-3 dialogue run aborted before startup.'), { name: 'AbortError' });
    }
    try {
      const result = await controller.execute(
        {
          taskId: pending.taskId,
          confirmed: true,
          confirmationPhrase: CONFIRM_EXECUTION_PHRASE
        },
        {
          onTransition: async (transition) => {
            const line = formatCharacterStage3Transition(transition);
            if (line) await emit(onChunk, `\n${line}\n`);
          }
        }
      );
      await emit(onChunk, `\n${formatCharacterStage3Result(result, pending.viewMode)}`);
      return { handled: true, action: 'execute', status: result?.status || 'unknown', result };
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  return {
    clear(scriptId) {
      pendingApprovals.delete(scriptId);
    },
    route
  };
}

module.exports = {
  CONFIRM_EXECUTION_PHRASE,
  classifyCharacterStage3Dialogue,
  createCharacterStage3DialogueRouter,
  formatCharacterStage3Plan,
  formatCharacterStage3Result,
  formatCharacterStage3Transition
};

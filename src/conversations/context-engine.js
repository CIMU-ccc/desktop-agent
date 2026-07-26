const { hashCanonical } = require('../memory/hash');

const DECISION_PATTERN = /(确认|决定|改为|调整为|必须|不要|不允许|优先|暂停|继续|通过|采用|要求)/;
const FACT_PATTERN = /(剧本|角色|人物|场景|道具|风格|画风|受众|时长|集数|比例|分辨率|模型|工作流|ComfyUI|API)/i;

function cleanText(value, limit = 100_000) {
  return String(value || '').replace(/\r\n?/g, '\n').trim().slice(0, limit);
}

function normalizeMessages(messages, limit = 2_000) {
  const byId = new Map();
  for (const source of Array.isArray(messages) ? messages.slice(-limit) : []) {
    if (!['user', 'assistant', 'system', 'tool'].includes(source?.role)) continue;
    const content = cleanText(source.content);
    if (!content && !source.pending) continue;
    const id = cleanText(source.id || hashCanonical({ role: source.role, content, requestId: source.requestId || '' }), 160);
    byId.set(id, {
      id,
      role: source.role,
      content,
      ...(source.requestId ? { requestId: cleanText(source.requestId, 160) } : {}),
      ...(source.agentName ? { agentName: cleanText(source.agentName, 100) } : {}),
      ...(source.pending ? { pending: true } : {}),
      ...(source.error ? { error: true } : {}),
      ...(source.settingsAction ? { settingsAction: true } : {})
    });
  }
  return [...byId.values()].slice(-limit);
}

function uniqueRecent(values, limit) {
  const seen = new Set();
  const output = [];
  for (const value of [...values].reverse()) {
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    output.push(normalized);
    if (output.length >= limit) break;
  }
  return output.reverse();
}

function summarizeConversation(messages, previous = null) {
  const normalized = normalizeMessages(messages, 500);
  const userTexts = normalized.filter((item) => item.role === 'user').map((item) => item.content);
  const clauses = userTexts.flatMap((text) => text.split(/[。！？!?\n]+/).map((item) => item.trim()));
  const decisions = uniqueRecent([
    ...(Array.isArray(previous?.decisions) ? previous.decisions : []),
    ...clauses.filter((item) => DECISION_PATTERN.test(item))
  ], 40);
  const facts = uniqueRecent([
    ...(Array.isArray(previous?.facts) ? previous.facts : []),
    ...clauses.filter((item) => FACT_PATTERN.test(item))
  ], 48);
  const recentIntent = userTexts.at(-1)?.slice(0, 1_000) || previous?.recentIntent || '';
  const summary = {
    version: 2,
    messageCount: Math.max(normalized.length, Number(previous?.messageCount || 0)),
    recentIntent,
    decisions,
    facts,
    generatedAt: new Date().toISOString()
  };
  summary.hash = hashCanonical({ ...summary, generatedAt: undefined });
  return summary;
}

function compactForModel(messages, summary, { maxChars = 48_000, maxMessages = 30 } = {}) {
  const normalized = normalizeMessages(messages).filter((item) => !item.pending && !item.error);
  let used = 0;
  const recent = [];
  for (let index = normalized.length - 1; index >= 0 && recent.length < maxMessages; index -= 1) {
    const item = normalized[index];
    const cost = item.content.length + 80;
    if (recent.length && used + cost > maxChars) break;
    used += cost;
    recent.unshift({ role: item.role, content: item.content });
  }
  const retainedConversationMessages = recent.length;
  const olderWereCompacted = retainedConversationMessages < normalized.length;
  if (olderWereCompacted && summary) {
    const summaryText = [
      '以下是此前对话的本地结构化摘要，仅用于恢复上下文：',
      summary.recentIntent ? `最近目标：${summary.recentIntent}` : '',
      summary.decisions?.length ? `已确认决定：\n- ${summary.decisions.join('\n- ')}` : '',
      summary.facts?.length ? `相关事实：\n- ${summary.facts.join('\n- ')}` : ''
    ].filter(Boolean).join('\n');
    recent.unshift({ role: 'system', content: summaryText.slice(0, 10_000) });
  }
  return {
    messages: recent,
    summaryHash: summary?.hash || '',
    compactedMessageCount: Math.max(0, normalized.length - retainedConversationMessages),
    approximateChars: recent.reduce((total, item) => total + item.content.length, 0)
  };
}

module.exports = { cleanText, compactForModel, normalizeMessages, summarizeConversation };

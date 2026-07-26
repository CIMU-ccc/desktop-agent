const assert = require('node:assert/strict');
const { fallbackRoute, unifiedConversationSystemPrompt } = require('../src/agent/conversation-router');

const general = fallbackRoute({ message: '你好，今天怎么样？', hasScript: false });
assert.equal(general.intent, 'general_chat');
assert.equal(general.nextAction, 'reply');
assert.equal(general.requiresScreenplay, false);

const missing = fallbackRoute({ message: '请开始制作角色和场景资产', hasScript: false });
assert.equal(missing.intent, 'screenplay_production');
assert.equal(missing.nextAction, 'ask_clarification');
assert.equal(missing.requiresScreenplay, true);

const discussion = fallbackRoute({ message: '帮我看看这个剧本主要讲什么', hasScript: true });
assert.equal(discussion.intent, 'screenplay_discussion');
assert.equal(discussion.nextAction, 'reply');

const production = fallbackRoute({ message: '根据附件开始分析剧本并制作资产', hasScript: true });
assert.equal(production.intent, 'screenplay_production');
assert.equal(production.nextAction, 'start_production');

const prompt = unifiedConversationSystemPrompt({
  route: general,
  mode: 'formal',
  script: null
});
assert.match(prompt, /不能因为没有附件而拒绝普通对话/);
assert.match(prompt, /当前没有附加剧本/);

console.log('UNIFIED_CONVERSATION_ROUTER_OK', {
  general: general.nextAction,
  missingMaterial: missing.nextAction,
  discussion: discussion.nextAction,
  production: production.nextAction
});

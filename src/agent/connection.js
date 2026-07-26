const { createChatModel } = require('./model');

function inferProvider(settings) {
  const base = String(settings.apiBaseUrl || '').toLowerCase();
  if (base.includes('api.deepseek.com')) return 'DeepSeek';
  if (base.includes('api.openai.com')) return 'OpenAI';
  return 'OpenAI 兼容服务';
}

function friendlyModelError(error) {
  const raw = `${error?.status || ''} ${error?.message || '未知错误'}`;
  const normalized = raw.toLowerCase();
  if (/\b401\b|authentication|invalid.*api.?key|unauthorized/.test(normalized)) {
    return 'API Key 无效，或者 Key 与当前服务商地址不匹配。';
  }
  if (/\b403\b|permission|forbidden/.test(normalized)) {
    return 'API Key 没有调用该模型的权限。';
  }
  if (/\b404\b|model.*not found|unknown model/.test(normalized)) {
    return '模型 ID 不存在，或者 API 地址与模型服务商不匹配。';
  }
  if (/\b429\b|rate limit|quota|insufficient_quota/.test(normalized)) {
    return '接口限流或账户余额不足，请稍后重试或检查服务商余额。';
  }
  if (/\b5\d\d\b|gateway|upstream|cloudflare/.test(normalized)) {
    return '模型服务商上游暂时不可用或响应超时，请稍后重试；这不是本机设置或资产内容错误。';
  }
  if (/fetch failed|enotfound|econnrefused|network|timeout/.test(normalized)) {
    return '无法连接模型服务，请检查 API 地址和网络。';
  }
  if (/模型 json 无法修复|结构化输出二次修复|expected ['",}]|invalid json|json.*parse/.test(normalized)) {
    return '模型返回的数据格式不完整。程序已自动修复并重试，但仍未通过；请重试，若持续发生请为该 Agent 更换结构化输出更稳定的模型。';
  }
  return raw.replace(/\s+/g, ' ').slice(0, 500);
}

async function testModelConnection(settings, signal) {
  const model = await createChatModel(settings, { streaming: false });
  try {
    const response = await model.invoke(
      [{ role: 'user', content: '这是连接测试。请只回复 OK。' }],
      { signal }
    );
    if (!response?.content) throw new Error('模型返回了空内容。');
    return { ok: true, provider: inferProvider(settings), model: settings.model };
  } catch (error) {
    throw new Error(friendlyModelError(error));
  }
}

module.exports = { friendlyModelError, inferProvider, testModelConnection };

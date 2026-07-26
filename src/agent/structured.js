const { createChatModel } = require('./model');
const { toJSONSchema } = require('zod');
const { jsonrepair } = require('jsonrepair');
const { logEvent } = require('../system-log');
const { hashCanonical, sha256 } = require('../memory/hash');
const { recordTestTrace } = require('../testing/context');

function contentToText(message) {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) {
    return message.content
      .map((block) => (typeof block === 'string' ? block : block?.text || ''))
      .join('');
  }
  return '';
}

function parseJsonObject(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  const candidates = [cleaned];
  if (start >= 0 && end > start) candidates.push(cleaned.slice(start, end + 1));
  let lastError;
  for (const candidate of [...new Set(candidates)]) {
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
    }
    try {
      return JSON.parse(jsonrepair(candidate));
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`模型 JSON 无法修复：${lastError?.message || '没有找到完整对象'}`);
}

function shouldNotFallback(error) {
  const message = `${error?.status || ''} ${error?.message || ''}`.toLowerCase();
  if (/invalid character ['"]?<['"]?|looking for beginning of value/.test(message)) return false;
  return /\b401\b|\b403\b|\b5\d\d\b|authentication|api key|unauthorized|insufficient_quota|model.*not found|gateway|timed?\s*out/.test(message);
}

async function invokeJsonFallback({ settings, systemPrompt, schema, input, signal, maxTokens = 1_600 }) {
  const model = await createChatModel(settings, {
    streaming: false,
    maxRetries: 0,
    timeout: 240_000,
    maxTokens
  });
  const jsonSchema = toJSONSchema(schema, { target: 'draft-7' });
  const response = await model.invoke(
    [
      {
        role: 'system',
        content: `${systemPrompt}\n你当前使用 JSON 兼容模式。必须只返回一个 JSON 对象，不要 Markdown、解释或代码围栏。输出必须满足以下 JSON Schema：\n${JSON.stringify(jsonSchema)}`
      },
      { role: 'user', content: input }
    ],
    { signal }
  );
  const firstText = contentToText(response);
  await recordTestTrace('agent.structured.raw_response', {
    transport: 'json_compatibility',
    responseText: firstText
  });
  try {
    return schema.parse(parseJsonObject(firstText));
  } catch (firstError) {
    const repairResponse = await model.invoke(
      [
        {
          role: 'system',
          content: `你是 JSON 修复器。只返回修复后的 JSON 对象，不要解释或代码围栏。结果必须满足这个 JSON Schema：\n${JSON.stringify(jsonSchema)}`
        },
        {
          role: 'user',
          content: `上次输出未通过校验：${firstError.message}\n\n请修复下面的输出：\n${firstText.slice(0, 100_000)}`
        }
      ],
      { signal }
    );
    const repairText = contentToText(repairResponse);
    await recordTestTrace('agent.structured.repair_response', {
      transport: 'json_compatibility',
      validationError: firstError.message,
      responseText: repairText
    });
    try {
      return schema.parse(parseJsonObject(repairText));
    } catch (repairError) {
      throw new Error(`结构化输出二次修复仍未通过：${repairError.message}`);
    }
  }
}

function requiresJsonCompatibility(settings) {
  return settings?.supportsToolCalls === false
    || /opencowbot\.com/i.test(String(settings?.apiBaseUrl || ''));
}

async function invokeStructuredAgent({
  settings,
  name,
  systemPrompt,
  schema,
  input,
  signal,
  maxTokens = 1_600
}) {
  const startedAt = Date.now();
  await recordTestTrace('agent.structured.request', {
    agent: name,
    model: settings.model,
    apiBaseUrl: settings.apiBaseUrl,
    systemPrompt,
    input,
    maxTokens
  });
  logEvent('agent.structured.started', {
    agent: name,
    model: settings.model,
    apiBaseUrl: settings.apiBaseUrl,
    inputSha256: sha256(input),
    inputCharacters: String(input || '').length
  });
  if (requiresJsonCompatibility(settings)) {
    try {
      const parsed = await invokeJsonFallback({ settings, systemPrompt, schema, input, signal, maxTokens });
      logEvent('agent.structured.completed', {
        agent: name,
        model: settings.model,
        transport: 'json_compatibility',
        durationMs: Date.now() - startedAt,
        outputSha256: hashCanonical(parsed),
        outputKeys: Object.keys(parsed || {})
      });
      await recordTestTrace('agent.structured.response', {
        agent: name,
        model: settings.model,
        transport: 'json_compatibility',
        durationMs: Date.now() - startedAt,
        output: parsed
      });
      return parsed;
    } catch (error) {
      logEvent('agent.structured.failed', {
        agent: name,
        model: settings.model,
        transport: 'json_compatibility',
        durationMs: Date.now() - startedAt,
        error
      }, 'error');
      await recordTestTrace('agent.structured.error', {
        agent: name,
        model: settings.model,
        transport: 'json_compatibility',
        durationMs: Date.now() - startedAt,
        error
      }, 'error');
      throw error;
    }
  }
  const [{ createAgent, toolStrategy }, model] = await Promise.all([
    import('langchain'),
    createChatModel(settings, { streaming: false })
  ]);

  const agent = createAgent({
    name,
    model,
    tools: [],
    systemPrompt,
    responseFormat: toolStrategy(schema, { handleError: true })
  });
  try {
    const result = await agent.invoke(
      { messages: [{ role: 'user', content: input }] },
      { signal }
    );
    const parsed = schema.parse(result.structuredResponse);
    logEvent('agent.structured.completed', {
      agent: name,
      model: settings.model,
      transport: 'tool_strategy',
      durationMs: Date.now() - startedAt,
      outputSha256: hashCanonical(parsed),
      outputKeys: Object.keys(parsed || {})
    });
    await recordTestTrace('agent.structured.response', {
      agent: name,
      model: settings.model,
      transport: 'tool_strategy',
      durationMs: Date.now() - startedAt,
      output: parsed
    });
    return parsed;
  } catch (error) {
    if (signal?.aborted || shouldNotFallback(error)) {
      logEvent('agent.structured.failed', { agent: name, model: settings.model, durationMs: Date.now() - startedAt, error }, 'error');
      await recordTestTrace('agent.structured.error', {
        agent: name,
        model: settings.model,
        transport: 'tool_strategy',
        durationMs: Date.now() - startedAt,
        error
      }, 'error');
      throw error;
    }
    logEvent('agent.structured.fallback', { agent: name, model: settings.model, primaryError: error }, 'warn');
    await recordTestTrace('agent.structured.fallback', {
      agent: name,
      model: settings.model,
      durationMs: Date.now() - startedAt,
      primaryError: error
    }, 'warn');
    try {
      const parsed = await invokeJsonFallback({ settings, systemPrompt, schema, input, signal, maxTokens });
      logEvent('agent.structured.completed', {
        agent: name,
        model: settings.model,
        transport: 'json_fallback',
        durationMs: Date.now() - startedAt,
        outputSha256: hashCanonical(parsed),
        outputKeys: Object.keys(parsed || {})
      });
      await recordTestTrace('agent.structured.response', {
        agent: name,
        model: settings.model,
        transport: 'json_fallback',
        durationMs: Date.now() - startedAt,
        output: parsed
      });
      return parsed;
    } catch (fallbackError) {
      logEvent('agent.structured.failed', { agent: name, model: settings.model, durationMs: Date.now() - startedAt, error: fallbackError }, 'error');
      await recordTestTrace('agent.structured.error', {
        agent: name,
        model: settings.model,
        transport: 'json_fallback',
        durationMs: Date.now() - startedAt,
        error: fallbackError
      }, 'error');
      throw fallbackError;
    }
  }
}

module.exports = { invokeStructuredAgent, parseJsonObject, requiresJsonCompatibility };

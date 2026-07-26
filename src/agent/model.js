function normalizeBaseUrl(value) {
  return value.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

async function createChatModel(settings, options = {}) {
  const { ChatOpenAI } = await import('@langchain/openai');

  return new ChatOpenAI({
    apiKey: settings.apiKey,
    model: settings.model,
    temperature: settings.temperature,
    streaming: options.streaming ?? true,
    streamUsage: false,
    useResponsesApi: false,
    maxRetries: options.maxRetries ?? 2,
    timeout: options.timeout ?? 120_000,
    maxTokens: options.maxTokens ?? settings.maxTokens,
    configuration: {
      baseURL: normalizeBaseUrl(settings.apiBaseUrl)
    }
  });
}

module.exports = { createChatModel };

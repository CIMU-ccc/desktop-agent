const { createDesktopAgent } = require('./agent');

function textFromToken(token) {
  if (typeof token?.content === 'string') return token.content;

  if (Array.isArray(token?.content)) {
    return token.content
      .filter((block) => block?.type === 'text' || typeof block === 'string')
      .map((block) => (typeof block === 'string' ? block : block.text || ''))
      .join('');
  }

  if (Array.isArray(token?.contentBlocks)) {
    return token.contentBlocks
      .filter((block) => block?.type === 'text')
      .map((block) => block.text || '')
      .join('');
  }

  return '';
}

async function streamAgentResponse({ settings, messages, signal, systemPrompt, onToken }) {
  let emitted = false;
  try {
    const agent = await createDesktopAgent(settings, { streaming: true, systemPrompt });
    const stream = await agent.stream(
      { messages },
      { streamMode: 'messages', signal }
    );

    for await (const chunk of stream) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const token = Array.isArray(chunk) ? chunk[0] : chunk;
      const text = textFromToken(token);
      if (text) {
        emitted = true;
        onToken(text);
      }
    }
  } catch (error) {
    if (signal.aborted || emitted) throw error;
    const fallbackAgent = await createDesktopAgent(settings, { streaming: false, systemPrompt });
    const result = await fallbackAgent.invoke({ messages }, { signal });
    const lastMessage = result?.messages?.at(-1);
    const text = textFromToken(lastMessage);
    if (!text) throw error;
    onToken(text);
  }
}

module.exports = { streamAgentResponse, textFromToken };

const { createChatModel } = require('./model');

/**
 * The single construction point for the desktop agent.
 * Tools and middleware will be registered here as the app grows.
 */
async function createDesktopAgent(settings, options = {}) {
  const [{ createAgent }, model] = await Promise.all([
    import('langchain'),
    createChatModel(settings, options)
  ]);

  return createAgent({
    name: 'desktop_agent',
    model,
    tools: [],
    systemPrompt: options.systemPrompt ?? settings.systemPrompt
  });
}

module.exports = { createDesktopAgent };

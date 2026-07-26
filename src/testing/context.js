const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

function runWithTestContext(context, callback) {
  return storage.run(Object.freeze({ ...context, mode: 'test' }), callback);
}

function currentTestContext() {
  return storage.getStore() || null;
}

async function recordTestTrace(event, data = {}, level = 'info') {
  const context = currentTestContext();
  if (!context?.service || !context?.runId) return null;
  try {
    return await context.service.recordTrace(context.runId, { event, level, data });
  } catch {
    return null;
  }
}

module.exports = {
  currentTestContext,
  recordTestTrace,
  runWithTestContext
};

const crypto = require('node:crypto');

function textOf(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error || 'Unknown error');
  }
}

function classifyProblem(message, fallback = 'unknown') {
  const value = String(message || '').toLowerCase();
  if (/\b401\b|authentication|unauthorized|api key/.test(value)) return 'api_authentication';
  if (/\b403\b|forbidden|无权访问|权限不足/.test(value)) return 'api_permission';
  if (/\b429\b|rate.?limit|too many requests/.test(value)) return 'api_rate_limit';
  if (/\b5\d\d\b|gateway|cloudflare/.test(value)) return 'api_gateway';
  if (/timed?\s*out|timeout|超时/.test(value)) return 'timeout';
  if (/json|schema|structured|结构化/.test(value)) return 'structured_output';
  if (/controlnet|node_type|node|workflow|comfyui|comfy/.test(value)) return 'comfy_workflow';
  if (/checkpoint|model.*not found|模型不存在|模型能力/.test(value)) return 'model_capability';
  if (/vram|cuda|out of memory|显存|内存不足/.test(value)) return 'resource_limit';
  if (/file|path|directory|enoent|eacces|文件|目录|路径/.test(value)) return 'filesystem';
  if (/critic|批判|审查模型/.test(value)) return 'critic';
  if (/quality|threshold|score|相似度|风格|评分|阈值/.test(value)) return 'quality';
  return fallback;
}

function retryableFor(category) {
  return new Set([
    'api_rate_limit',
    'api_gateway',
    'timeout',
    'structured_output',
    'comfy_workflow',
    'resource_limit'
  ]).has(category);
}

function normalizedFingerprintText(message) {
  return String(message || '')
    .toLowerCase()
    .replace(/[a-f0-9]{8}-[a-f0-9-]{27,}/g, '<uuid>')
    .replace(/\b\d{6,}\b/g, '<number>')
    .replace(/\s+/g, ' ')
    .slice(0, 2_000);
}

function incidentRecord(input = {}) {
  const message = textOf(input.error || input.message || 'Unknown error').slice(0, 12_000);
  const category = input.category || classifyProblem(message, input.fallbackCategory);
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    category,
    stage: input.stage || 'unknown',
    agent: input.agent || '',
    taskId: input.taskId || '',
    code: input.code || input.error?.code || '',
    message: normalizedFingerprintText(message)
  })).digest('hex');
  return {
    incidentId: input.incidentId || `incident_${crypto.randomUUID()}`,
    fingerprint,
    timestamp: input.timestamp || new Date().toISOString(),
    category,
    stage: input.stage || 'unknown',
    agent: input.agent || null,
    taskId: input.taskId || null,
    attempt: Number.isFinite(Number(input.attempt)) ? Number(input.attempt) : null,
    code: input.code || input.error?.code || null,
    retryable: input.retryable === undefined ? retryableFor(category) : Boolean(input.retryable),
    severity: input.severity || 'error',
    message
  };
}

function resultIncidents(result) {
  if (!result) return [];
  const incidents = [];
  const groups = [
    ['character', result.characterAgent?.characters || []],
    ['scene', result.sceneAgent?.scenes || []],
    ['prop', result.propAgent?.props || []]
  ];
  for (const [agent, items] of groups) {
    for (const item of items) {
      const generations = [
        ...(item.generationHistory || []),
        ...(item.generation ? [item.generation] : [])
      ];
      for (const generation of generations) {
        if (generation?.status !== 'error') continue;
        incidents.push(incidentRecord({
          category: 'comfy_workflow',
          stage: 'generation',
          agent,
          taskId: item.entityId || item.sceneId || item.name,
          attempt: generation.attempt,
          error: generation.error
        }));
      }
    }
  }
  for (const failure of result.qualityReview?.failed || []) {
    incidents.push(incidentRecord({
      category: failure.rootCause === 'checkpoint_capability'
        ? 'model_capability'
        : failure.rootCause === 'comfy_workflow'
          ? 'comfy_workflow'
          : 'quality',
      stage: 'critic',
      agent: failure.category,
      taskId: failure.taskId,
      attempt: failure.attempts,
      code: 'QUALITY_THRESHOLD_NOT_MET',
      retryable: false,
      message: [
        `未达到质量阈值 ${failure.threshold || ''}`,
        ...(failure.issues || [])
      ].filter(Boolean).join('；')
    }));
  }
  return incidents;
}

function summarizeIncidents(records = []) {
  const grouped = new Map();
  for (const record of records) {
    const incident = incidentRecord(record);
    const existing = grouped.get(incident.fingerprint);
    if (existing) {
      existing.count += 1;
      existing.lastSeenAt = incident.timestamp;
      existing.attempts = [...new Set([...existing.attempts, incident.attempt].filter(Number.isFinite))];
      existing.incidentIds.push(incident.incidentId);
      continue;
    }
    grouped.set(incident.fingerprint, {
      fingerprint: incident.fingerprint,
      category: incident.category,
      stage: incident.stage,
      agent: incident.agent,
      taskId: incident.taskId,
      code: incident.code,
      retryable: incident.retryable,
      severity: incident.severity,
      message: incident.message,
      count: 1,
      firstSeenAt: incident.timestamp,
      lastSeenAt: incident.timestamp,
      attempts: Number.isFinite(incident.attempt) ? [incident.attempt] : [],
      incidentIds: [incident.incidentId]
    });
  }
  const problems = [...grouped.values()].sort((left, right) =>
    right.count - left.count || right.lastSeenAt.localeCompare(left.lastSeenAt)
  );
  const countBy = (field) => Object.fromEntries(
    [...new Set(problems.map((item) => item[field] || 'unknown'))]
      .map((value) => [
        value,
        problems.filter((item) => (item[field] || 'unknown') === value)
          .reduce((sum, item) => sum + item.count, 0)
      ])
      .sort((left, right) => right[1] - left[1])
  );
  return {
    generatedAt: new Date().toISOString(),
    totalIncidents: records.length,
    uniqueProblems: problems.length,
    retryableIncidents: records.filter((item) => incidentRecord(item).retryable).length,
    byCategory: countBy('category'),
    byStage: countBy('stage'),
    byAgent: countBy('agent'),
    topProblems: problems.slice(0, 20),
    problems
  };
}

module.exports = {
  classifyProblem,
  incidentRecord,
  resultIncidents,
  summarizeIncidents
};

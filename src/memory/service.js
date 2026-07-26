const path = require('node:path');
const { splitScreenplay } = require('../script/chunker');
const {
  hashCanonical,
  normalizeIdentity,
  normalizeUnicode,
  sha256,
  stableId
} = require('./hash');
const { evaluateResumePolicy } = require('./resume-policy');

const AGENT_MEMORY_NAMESPACES = Object.freeze({
  director: [
    'project', 'screenplay', 'style', 'character', 'scene', 'prop',
    'production', 'critic', 'decision', 'workflow'
  ],
  character: ['project', 'style', 'character', 'production', 'critic', 'workflow'],
  scene: ['project', 'style', 'scene', 'production', 'critic', 'workflow'],
  prop: ['project', 'style', 'prop', 'production', 'critic', 'workflow'],
  critic: ['project', 'style', 'character', 'scene', 'prop', 'production', 'critic']
});

function compactArray(values, limit = 20) {
  return Array.isArray(values)
    ? values.filter((value) => value !== null && value !== undefined && value !== '').slice(0, limit)
    : [];
}

function compactGeneration(item) {
  const generation = item?.generation;
  if (!generation) return null;
  return {
    status: generation.status,
    attempt: generation.attempt,
    toolId: generation.toolId,
    workflowProfile: generation.workflowProfile,
    parameters: generation.parameters,
    images: compactArray(generation.images, 12)
  };
}

function qualityForEntity(result, entityId, fallbackLabel) {
  const records = [
    ...(result.qualityReview?.passed || []),
    ...(result.qualityReview?.failed || [])
  ];
  return records.find((record) =>
    record.entityId === entityId || normalizeIdentity(record.label) === normalizeIdentity(fallbackLabel)
  ) || null;
}

function normalizedSearchTerms(query) {
  const value = normalizeIdentity(query);
  const terms = new Set(value.split(/[\s,，。！？、:：;；/\\|_-]+/).filter((item) => item.length >= 2));
  const cjk = value.replace(/[^\p{Script=Han}]/gu, '');
  for (let index = 0; index < cjk.length - 1; index += 1) {
    terms.add(cjk.slice(index, index + 2));
  }
  return [...terms].slice(0, 80);
}

function scoreSummary(record, terms) {
  if (!terms.length) return 1;
  const searchable = normalizeIdentity([
    record.title,
    ...(record.tags || []),
    JSON.stringify(record.summary || {})
  ].join(' '));
  return terms.reduce((score, term) => {
    if (!searchable.includes(term)) return score;
    const titleBonus = normalizeIdentity(record.title).includes(term) ? 5 : 0;
    const tagBonus = (record.tags || []).some((tag) => normalizeIdentity(tag).includes(term)) ? 3 : 0;
    return score + 1 + titleBonus + tagBonus;
  }, 0);
}

function isLikelyQuestion(text) {
  const value = String(text || '').trim();
  return /[?？]\s*$/.test(value)
    || /^(为什么|怎么|如何|什么|多少|是否|能否|可不可以|有没有|目前|现在进行到哪)/.test(value);
}

function classifyImportantChange(text) {
  const value = normalizeUnicode(text).trim();
  if (!value || value.length > 8_000 || isLikelyQuestion(value)) return null;
  const rules = [
    ['quality', /(阈值|分数|评分|合格|通过标准|批判模型)/],
    ['style', /(风格|写实|仿真人|动漫|色调|光影|镜头)/],
    ['workflow', /(工作流|节点|comfyui|checkpoint|模型|采样器|参数|cfg|seed|steps)/i],
    ['character', /(人物|角色|人脸|服装|发型|正面|侧面|背面|三视图)/],
    ['scene', /(场景|全景|空间|建筑|环境)/],
    ['prop', /(道具|材质|几何|物体|三视图)/],
    ['decision', /(暂停|恢复|固定|接入|人工接管|不要|禁止|只允许|确认|采用|否决)/]
  ];
  if (!/(改成|修改|调整|设置|要求|必须|不要|禁止|暂停|恢复|固定|接入|采用|否决|确认|只允许|优先)/.test(value)) {
    return null;
  }
  const matched = rules.find(([, pattern]) => pattern.test(value));
  return {
    category: matched?.[0] || 'decision',
    importance: /(必须|禁止|只允许|固定|确认|人工接管)/.test(value) ? 5 : 4,
    content: value.slice(0, 8_000)
  };
}

class MemoryService {
  constructor({ store, projectKey = 'default', projectName = '桌面多 Agent 漫剧项目' }) {
    this.store = store;
    this.project = store.ensureProject({ projectKey, name: projectName });
    store.recoverInterruptedRuns();
    store.expireShortTerm();
  }

  inspectScreenplay({ script, filePath }) {
    const contentHash = sha256(normalizeUnicode(script.text));
    const sourcePathHash = filePath
      ? sha256(path.resolve(filePath).toLocaleLowerCase('zh-CN'))
      : null;
    const exact = this.store.findRevisionByContent(this.project.project_id, contentHash);
    if (exact) {
      return { status: 'exact', exact, contentHash, sourcePathHash, candidates: [] };
    }
    const pathRevision = this.store.findRevisionBySourcePath(this.project.project_id, sourcePathHash);
    if (pathRevision) {
      return { status: 'path_revision', pathRevision, contentHash, sourcePathHash, candidates: [] };
    }
    const candidates = this.store.findScreenplaysByTitle(this.project.project_id, script.title);
    return {
      status: candidates.length ? 'ambiguous' : 'new',
      contentHash,
      sourcePathHash,
      candidates
    };
  }

  archiveScreenplay({ script, filePath, selectedRootId = null, forceNew = false }) {
    const inspection = this.inspectScreenplay({ script, filePath });
    if (inspection.status === 'ambiguous' && !selectedRootId && !forceNew) {
      const error = new Error('MEMORY_SCREENPLAY_RESOLUTION_REQUIRED');
      error.code = 'MEMORY_SCREENPLAY_RESOLUTION_REQUIRED';
      error.candidates = inspection.candidates;
      throw error;
    }
    return this.store.transaction(() => {
      let screenplay;
      let revision;
      let importKind;
      if (inspection.status === 'exact') {
        screenplay = this.store.getScreenplay(inspection.exact.script_root_id);
        revision = this.store.getRevision(inspection.exact.revision_id);
        importKind = 'existing_revision';
      } else {
        const pathRootId = inspection.status === 'path_revision'
          ? inspection.pathRevision.script_root_id
          : null;
        const resolvedRootId = forceNew ? null : selectedRootId || pathRootId;
        screenplay = resolvedRootId
          ? this.store.getScreenplay(resolvedRootId)
          : this.store.createScreenplay({
              projectId: this.project.project_id,
              title: script.title
            });
        if (!screenplay) throw new Error('MEMORY_SCREENPLAY_ROOT_NOT_FOUND');
        this.store.addAlias(screenplay.script_root_id, script.title);
        revision = this.store.createRevision({
          scriptRootId: screenplay.script_root_id,
          contentHash: inspection.contentHash,
          sourcePathHash: inspection.sourcePathHash,
          script
        });
        importKind = resolvedRootId ? 'new_revision' : 'new_screenplay';
      }
      const event = this.store.appendEvent({
        projectId: this.project.project_id,
        scriptRootId: screenplay.script_root_id,
        revisionId: revision.revision_id,
        namespace: 'screenplay',
        eventType: 'screenplay.imported',
        payload: {
          importKind,
          title: script.title,
          sourceName: script.name,
          extension: script.extension,
          contentHash: inspection.contentHash,
          revisionNumber: revision.revision_number,
          characters: script.characters,
          lines: script.lines,
          estimatedChunks: script.estimatedChunks
        }
      });
      this.store.writeSummary({
        projectId: this.project.project_id,
        scriptRootId: screenplay.script_root_id,
        revisionId: revision.revision_id,
        namespace: 'screenplay',
        category: 'script_revision',
        title: `${screenplay.canonical_title} · 剧本版本 ${revision.revision_number}`,
        sourceHashes: [inspection.contentHash, event.event_hash],
        tags: [screenplay.canonical_title, script.name, '剧本', `revision-${revision.revision_number}`],
        summary: {
          summary: `已归档《${screenplay.canonical_title}》第 ${revision.revision_number} 个剧本版本。`,
          facts: {
            sourceName: script.name,
            extension: script.extension,
            characterCount: script.characters,
            lineCount: script.lines,
            estimatedChunks: script.estimatedChunks,
            preview: script.preview
          },
          progress: ['剧本已读取并完成稳定身份归档'],
          decisions: [],
          blockers: [],
          nextActions: ['等待风格确认和总控分析'],
          evidence: [{ type: 'source_sha256', value: inspection.contentHash }]
        }
      });
      return {
        projectId: this.project.project_id,
        scriptRootId: screenplay.script_root_id,
        revisionId: revision.revision_id,
        revisionNumber: revision.revision_number,
        contentHash: inspection.contentHash,
        importKind
      };
    });
  }

  recordProjectState({ qualityThresholds, maxAttempts, settings }) {
    const persistedPolicy = {
      qualityThresholds,
      maxAttempts,
      generationMode: settings?.comfy?.generationMode || 'automatic',
      characterViewMode: settings?.characterStage3?.viewMode || 'front_side_v1'
    };
    return this.store.writeSummary({
      projectId: this.project.project_id,
      namespace: 'project',
      category: 'project_policy',
      title: '项目生产与 Agent 隔离规则',
      sourceHashes: [hashCanonical(persistedPolicy)],
      tags: ['项目', '多Agent', '质量标准', '隔离'],
      summary: {
        summary: '桌面多 Agent 漫剧资产生产项目采用总控分派、三个子 Agent 独立工作和批判模型质量闭环。',
        facts: {
          ...persistedPolicy
        },
        progress: [],
        decisions: [
          '人物、场景、道具 Agent 只共享冻结风格圣经。',
          '子 Agent 不得读取或调用其他类别的资产数据和工作流。',
          '连续三次未通过时转人工接管。'
        ],
        blockers: [],
        nextActions: [],
        evidence: []
      }
    });
  }

  recordProjectDocument({ title, content, tags = [] }) {
    const text = normalizeUnicode(content).trim().slice(0, 100_000);
    if (!text) return null;
    const sourceHash = sha256(text);
    return this.store.writeSummary({
      projectId: this.project.project_id,
      namespace: 'project',
      category: 'project_progress_document',
      title,
      sourceHashes: [sourceHash],
      tags: ['项目进度', ...tags],
      summary: {
        summary: `${title}已作为项目级进度资料归档。`,
        facts: { document: text },
        progress: ['项目进度资料已完成加密归档'],
        decisions: [],
        blockers: [],
        nextActions: [],
        evidence: [{ type: 'document_sha256', value: sourceHash }]
      }
    });
  }

  startRun({ script, requestId, runType, styleBrief = '', parentRunId = null }) {
    if (!script?.scriptRootId || !script?.revisionId) return null;
    return this.store.startRun({
      scriptRootId: script.scriptRootId,
      revisionId: script.revisionId,
      requestId,
      runType,
      styleBrief,
      parentRunId,
      metadata: {
        sourceName: script.name,
        title: script.title,
        conversationId: script.contextSessionId || '',
        lastCheckpoint: {
          stage: 'run_started',
          status: 'running',
          percent: 0,
          at: new Date().toISOString()
        }
      }
    });
  }

  assignStableIdentity({ script, result, runId }) {
    if (!script?.scriptRootId || !script?.revisionId) return result;
    const chunks = splitScreenplay(script.text);
    const chunkHashes = Object.fromEntries(
      chunks.map((chunk) => [chunk.index, sha256(normalizeUnicode(chunk.text))])
    );
    const attachRefs = (item) => {
      item.sourceRefs = compactArray(item.sourceRefs, 100).map((ref) => ({
        ...ref,
        revisionId: script.revisionId,
        chunkHash: chunkHashes[ref.chunkIndex] || ''
      }));
    };
    const categories = [
      ['character', result.characterAgent?.characters || [], (item) => item.name],
      ['scene', result.sceneAgent?.scenes || [], (item) => item.sceneId || item.heading],
      ['prop', result.propAgent?.props || [], (item) => item.name]
    ];
    for (const [category, items, identify] of categories) {
      for (const item of items) {
        const entity = this.store.upsertEntity({
          scriptRootId: script.scriptRootId,
          category,
          name: identify(item)
        });
        item.entityId = entity.entity_id;
        attachRefs(item);
      }
    }
    result.memory = {
      projectId: this.project.project_id,
      scriptRootId: script.scriptRootId,
      revisionId: script.revisionId,
      runId,
      contentHash: script.contentHash
    };
    if (result.analysisMemory?.chunks) {
      result.analysisMemory.chunks = result.analysisMemory.chunks.map((chunk) => ({
        ...chunk,
        revisionId: script.revisionId,
        chunkHash: chunkHashes[chunk.chunkIndex] || chunk.chunkHash || ''
      }));
    }
    return result;
  }

  recordRunResult({ script, runId, result, runType = 'analysis' }) {
    if (!script?.scriptRootId || !script?.revisionId || !runId) return null;
    const contentHash = script.contentHash || sha256(normalizeUnicode(script.text));
    return this.store.transaction(() => {
      this.store.finishRun(runId, {
        status: 'completed',
        result,
        metadata: {
          generationMode: result.generationMode,
          qualityStatus: result.qualityReview?.status || 'not_reviewed',
          completedTasks: result.comfyGeneration?.completed || 0,
          failedTasks: result.comfyGeneration?.failed || 0
        }
      });
      const completedEvent = this.store.appendEvent({
        projectId: this.project.project_id,
        scriptRootId: script.scriptRootId,
        revisionId: script.revisionId,
        runId,
        namespace: 'production',
        eventType: `${runType}.completed`,
        payload: result
      });
      const common = {
        projectId: this.project.project_id,
        scriptRootId: script.scriptRootId,
        revisionId: script.revisionId,
        runId
      };
      this.store.writeSummary({
        ...common,
        namespace: 'production',
        category: 'run_progress',
        title: `${script.title} · ${runType === 'generation' ? '生成任务' : '剧本分析'}完成`,
        sourceHashes: [contentHash, completedEvent.event_hash],
        tags: [script.title, '制作进度', runType, result.qualityReview?.status || '未评分'],
        summary: {
          summary: `《${script.title}》本次${runType === 'generation' ? '生成' : '分析'}运行已完成。`,
          facts: {
            generatedAt: result.generatedAt,
            styleBrief: result.styleBrief,
            chunkCount: result.metadata?.chunkCount,
            characterCount: result.characterAgent?.characters?.length || 0,
            sceneCount: result.sceneAgent?.scenes?.length || 0,
            propCount: result.propAgent?.props?.length || 0,
            comfyGeneration: result.comfyGeneration || null,
            qualityStatus: result.qualityReview?.status || 'not_reviewed'
          },
          progress: [
            '剧本信息已完成结构化分派',
            ...(result.comfyGeneration ? ['ComfyUI 生成结果已记录'] : []),
            ...(result.qualityReview ? ['批判模型结果已记录'] : [])
          ],
          decisions: [],
          blockers: compactArray(result.qualityReview?.failed, 20).map((item) => ({
            taskId: item.taskId,
            label: item.label,
            issues: item.issues
          })),
          nextActions: result.qualityReview?.failed?.length
            ? ['处理未通过资产或进行人工接管']
            : ['继续后续制作阶段'],
          evidence: [{ type: 'event_hash', value: completedEvent.event_hash }]
        }
      });
      if (result.styleBible) {
        this.store.writeSummary({
          ...common,
          namespace: 'style',
          category: 'style_bible',
          title: `${script.title} · 冻结风格圣经`,
          sourceHashes: [contentHash, hashCanonical(result.styleBible)],
          tags: [script.title, result.styleBible.styleName, result.styleBible.medium, '风格'],
          summary: {
            summary: `${result.styleBible.styleName}；媒介为 ${result.styleBible.medium}。`,
            facts: result.styleBible,
            progress: ['风格信息已冻结并作为三个子 Agent 唯一共享信息'],
            decisions: [result.styleBrief],
            blockers: [],
            nextActions: [],
            evidence: []
          }
        });
      }
      for (const chunk of result.analysisMemory?.chunks || []) {
        this.store.writeSummary({
          ...common,
          namespace: 'screenplay',
          category: `chunk_summary_${chunk.chunkIndex}`,
          title: `${script.title} · 切片 ${chunk.chunkIndex + 1}`,
          sourceHashes: [contentHash, chunk.chunkHash].filter(Boolean),
          tags: [script.title, '剧本切片', `chunk-${chunk.chunkIndex}`],
          summary: {
            summary: chunk.summary,
            facts: {
              characterFactCount: chunk.characterFactCount,
              sceneFactCount: chunk.sceneFactCount,
              propFactCount: chunk.propFactCount
            },
            progress: ['该切片已完成总控事实提取'],
            decisions: [],
            blockers: [],
            nextActions: [],
            evidence: [{
              type: 'chunk_sha256',
              value: chunk.chunkHash
            }]
          }
        });
      }
      const categoryPlans = [
        ['character', result.characterAgent?.characters || [], (item) => item.name, (item) => ({
          canonicalDescription: item.canonicalDescription,
          appearancePrompt: item.appearancePrompt,
          wardrobePrompt: item.wardrobePrompt,
          personalityPerformancePrompt: item.personalityPerformancePrompt,
          consistencyAnchors: item.consistencyAnchors,
          negativePrompt: item.negativePrompt,
          comfyPrompt: item.comfyPrompt,
          generationPlan: item.generationPlan,
          generation: compactGeneration(item)
        })],
        ['scene', result.sceneAgent?.scenes || [], (item) => item.sceneId, (item) => ({
          heading: item.heading,
          storyFunction: item.storyFunction,
          environmentPrompt: item.environmentPrompt,
          lightingPrompt: item.lightingPrompt,
          compositionPrompt: item.compositionPrompt,
          continuityAnchors: item.continuityAnchors,
          negativePrompt: item.negativePrompt,
          comfyPrompt: item.comfyPrompt,
          generationPlan: item.generationPlan,
          generation: compactGeneration(item)
        })],
        ['prop', result.propAgent?.props || [], (item) => item.name, (item) => ({
          significance: item.significance,
          designPrompt: item.designPrompt,
          materialAndCondition: item.materialAndCondition,
          usagePrompt: item.usagePrompt,
          continuityRules: item.continuityRules,
          geometryClass: item.geometryClass,
          negativePrompt: item.negativePrompt,
          comfyPrompt: item.comfyPrompt,
          generationPlan: item.generationPlan,
          generation: compactGeneration(item)
        })]
      ];
      for (const [namespace, items, identify, facts] of categoryPlans) {
        for (const item of items) {
          const quality = qualityForEntity(result, item.entityId, identify(item));
          const sourceHashes = [
            contentHash,
            ...compactArray(item.sourceRefs, 100).map((ref) => ref.chunkHash),
            quality ? hashCanonical(quality) : null
          ].filter(Boolean);
          this.store.writeSummary({
            ...common,
            entityId: item.entityId,
            namespace,
            category: `${namespace}_asset`,
            title: `${script.title} · ${identify(item)}`,
            sourceHashes,
            tags: [
              script.title,
              identify(item),
              namespace,
              quality?.status || item.generation?.status || 'planned'
            ],
            summary: {
              summary: `${identify(item)}的${namespace === 'character' ? '角色' : namespace === 'scene' ? '场景' : '道具'}提示词、参数和制作状态摘要。`,
              facts: facts(item),
              progress: [
                item.generation?.status === 'done' ? '图片生成完成' : '提示词与参数规划完成',
                ...(quality?.status === 'passed' ? ['批判模型已通过'] : []),
                ...(quality?.status === 'manual_takeover' ? ['三次未通过，等待人工接管'] : [])
              ],
              decisions: [],
              blockers: quality?.issues || [],
              nextActions: quality?.revisionInstructions || [],
              evidence: compactArray(item.sourceRefs, 100)
            }
          });
        }
      }
      if (result.qualityReview) {
        this.store.writeSummary({
          ...common,
          namespace: 'critic',
          category: 'quality_review',
          title: `${script.title} · 批判模型审查`,
          sourceHashes: [contentHash, hashCanonical(result.qualityReview)],
          tags: [script.title, '批判模型', '质量审查', String(result.qualityReview.threshold)],
          summary: {
            summary: `审查完成：${result.qualityReview.passed.length} 项通过，${result.qualityReview.failed.length} 项需要人工接管。`,
            facts: {
              threshold: result.qualityReview.threshold,
              thresholds: result.qualityReview.thresholds,
              maxAttempts: result.qualityReview.maxAttempts,
              rounds: result.qualityReview.rounds,
              status: result.qualityReview.status
            },
            progress: compactArray(result.qualityReview.passed, 100),
            decisions: [],
            blockers: compactArray(result.qualityReview.failed, 100),
            nextActions: compactArray(result.qualityReview.failed, 100)
              .flatMap((item) => item.revisionInstructions || []),
            evidence: []
          }
        });
      }
      return completedEvent;
    });
  }

  failRun({ runId, status = 'failed', error }) {
    if (!runId) return;
    this.store.finishRun(runId, {
      status,
      error: {
        name: error?.name || 'Error',
        message: String(error?.message || error || 'Unknown error').slice(0, 8_000)
      }
    });
  }

  recordProgress({ script, runId, progress }) {
    if (!script?.scriptRootId || !script?.revisionId || !runId || !progress?.stage) return null;
    const checkpoint = {
      stage: progress.stage,
      agent: progress.agent || null,
      status: progress.status || 'running',
      percent: Number(progress.percent || 0),
      message: String(progress.message || '').slice(0, 1_000),
      completed: progress.completed,
      total: progress.total,
      at: new Date().toISOString()
    };
    this.store.updateRunCheckpoint(runId, checkpoint);
    return this.store.appendEvent({
      projectId: this.project.project_id,
      scriptRootId: script.scriptRootId,
      revisionId: script.revisionId,
      runId,
      namespace: 'production',
      eventType: 'run.progress',
      payload: checkpoint
    });
  }

  listOperations(limit = 100) {
    return this.store.listOperations(this.project.project_id, { limit });
  }

  resumeDescriptor(runId) {
    const run = this.store.getRun(runId, { includeResult: true });
    if (!run) throw new Error('RUN_NOT_FOUND');
    if (run.status !== 'interrupted') throw new Error('RUN_NOT_INTERRUPTED');
    const revision = this.store.getRevision(run.revision_id, { includeContent: true });
    const screenplay = this.store.getScreenplay(run.script_root_id);
    if (!revision || !screenplay) throw new Error('RUN_SCREENPLAY_NOT_FOUND');
    const resumePolicy = evaluateResumePolicy({
      status: run.status,
      runType: run.run_type,
      lastCheckpoint: run.metadata?.lastCheckpoint || null
    });
    return {
      run,
      script: {
        name: revision.source_name,
        title: screenplay.canonical_title,
        extension: revision.extension,
        text: revision.text,
        preview: revision.preview,
        characters: revision.character_count,
        lines: revision.line_count,
        estimatedChunks: revision.estimated_chunks,
        scriptRootId: run.script_root_id,
        revisionId: run.revision_id,
        revisionNumber: revision.revision_number,
        contentHash: revision.content_sha256,
        contextSessionId: run.metadata?.conversationId || ''
      },
      canAutoResume: resumePolicy.canAutoResume,
      resumeMode: resumePolicy.resumeMode,
      resumeReason: resumePolicy.resumeReason
    };
  }

  rememberImportantChange({ script, sessionId, text }) {
    if (!script?.scriptRootId) return null;
    const mentionedTitle = String(text || '').match(/《([^》]{1,100})》/)?.[1];
    if (mentionedTitle && normalizeIdentity(mentionedTitle) !== normalizeIdentity(script.title)) return null;
    const change = classifyImportantChange(text);
    if (!change) return null;
    return this.store.addShortTerm({
      scriptRootId: script.scriptRootId,
      sessionId,
      category: change.category,
      importance: change.importance,
      content: change.content,
      ttlDays: 7
    });
  }

  memoryForAgent({ scriptRootId, agent = 'director', query = '', limit = 12, maxChars = 16_000 }) {
    if (!scriptRootId) return { text: '', records: [] };
    const namespaces = AGENT_MEMORY_NAMESPACES[agent] || [];
    const hashCandidate = String(query).match(/\b[a-f0-9]{8,64}\b/i)?.[0];
    const exact = hashCandidate
      ? this.store.findSummaryByHashPrefix(hashCandidate)
          .filter((item) => !item.script_root_id || item.script_root_id === scriptRootId)
      : [];
    const candidates = [
      ...exact,
      ...this.store.activeProjectSummaries(this.project.project_id, namespaces, 30),
      ...this.store.activeSummaries(scriptRootId, namespaces, 250)
    ];
    const unique = new Map(candidates.map((record) => [record.summary_hash, record]));
    const terms = normalizedSearchTerms(query);
    const ranked = [...unique.values()]
      .map((record) => ({ record, score: scoreSummary(record, terms) }))
      .filter(({ score }) => score > 0 || !terms.length)
      .sort((a, b) => b.score - a.score || b.record.created_at.localeCompare(a.record.created_at))
      .slice(0, Math.max(1, Math.min(30, limit)))
      .map(({ record }) => record);
    const shortTerm = agent === 'director'
      ? this.store.activeShortTerm(scriptRootId, 20)
      : [];
    const blocks = [];
    for (const record of ranked) {
      blocks.push([
        `[${record.namespace}/${record.category}] ${record.title}`,
        `hash=${record.summary_hash}`,
        `time=${record.created_at}`,
        JSON.stringify(record.summary)
      ].join('\n'));
    }
    if (shortTerm.length) {
      blocks.push([
        '[short_term/important_changes] 当前剧本近期重要改动',
        ...shortTerm.map((item) => `- ${item.content}`)
      ].join('\n'));
    }
    let text = blocks.join('\n\n');
    if (text.length > maxChars) text = text.slice(0, maxChars);
    return { text, records: ranked, shortTerm };
  }

  listScreenplays() {
    const stats = this.store.stats(this.project.project_id);
    delete stats.databasePath;
    return {
      project: this.project,
      stats,
      screenplays: this.store.listScreenplays(this.project.project_id)
    };
  }

  screenplayDetail(scriptRootId) {
    return this.store.screenplayDetail(scriptRootId);
  }

  latestCompletedResult(scriptRootId) {
    return this.store.latestRun(scriptRootId, { completedOnly: true });
  }
}

module.exports = {
  AGENT_MEMORY_NAMESPACES,
  MemoryService,
  classifyImportantChange
};

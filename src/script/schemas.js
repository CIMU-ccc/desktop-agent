const { z } = require('zod');

const sourceRefSchema = z.object({
  chunkIndex: z.number().int().nonnegative().describe('Zero-based screenplay chunk index'),
  quote: z.string().describe('Short supporting quote or faithful source note'),
  revisionId: z.string().optional().describe('Stable screenplay revision id added by the local memory layer'),
  chunkHash: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal('')).optional()
});

const styleOptionSchema = z.object({
  id: z.string().min(1).describe('Stable short identifier in English'),
  name: z.string().min(1).describe('Customer-facing Chinese style name'),
  description: z.string().min(1).describe('How the style fits this screenplay'),
  visualKeywords: z.array(z.string()).min(3).max(8)
});

const styleConsultationSchema = z.object({
  scriptUnderstanding: z.string().describe('One concise sentence about genre and emotional core'),
  question: z.string().describe('A direct question asking the customer to choose visual direction'),
  options: z.array(styleOptionSchema).min(3).max(5),
  recommendedId: z.string().describe('ID of the best default option'),
  customStyleHint: z.string().describe('Example showing how the customer can describe a custom style')
});

const characterFactSchema = z.object({
  name: z.string().min(1),
  aliases: z.array(z.string()),
  narrativeRole: z.string(),
  personalityFacts: z.array(z.string()),
  appearanceFacts: z.array(z.string()),
  wardrobeFacts: z.array(z.string()),
  performanceFacts: z.array(z.string()),
  relationships: z.array(z.string()),
  continuityChanges: z.array(z.string()),
  sourceRefs: z.array(sourceRefSchema).min(1)
});

const sceneFactSchema = z.object({
  sceneId: z.string().min(1),
  heading: z.string().min(1),
  location: z.string(),
  timeOfDay: z.string(),
  interiorExterior: z.string(),
  storyBeat: z.string(),
  atmosphereFacts: z.array(z.string()),
  environmentFacts: z.array(z.string()),
  lightingFacts: z.array(z.string()),
  actions: z.array(z.string()),
  charactersPresent: z.array(z.string()),
  sourceRefs: z.array(sourceRefSchema).min(1)
});

const propFactSchema = z.object({
  name: z.string().min(1),
  category: z.string(),
  appearanceFacts: z.array(z.string()),
  materialFacts: z.array(z.string()),
  ownersOrUsers: z.array(z.string()),
  functions: z.array(z.string()),
  symbolicMeaning: z.string(),
  relatedScenes: z.array(z.string()),
  importance: z.number().int().min(1).max(5),
  sourceRefs: z.array(sourceRefSchema).min(1)
});

const chunkExtractionSchema = z.object({
  chunkIndex: z.number().int().nonnegative(),
  summary: z.string(),
  characters: z.array(characterFactSchema),
  scenes: z.array(sceneFactSchema),
  props: z.array(propFactSchema)
});

const styleBibleSchema = z.object({
  styleName: z.string().min(1),
  medium: z.string().min(1).describe('Photorealistic cinema, illustration, animation, etc.'),
  eraAndCulture: z.string().min(1),
  colorPalette: z.array(z.string()).min(3).max(10),
  lightingRules: z.array(z.string()).min(2).max(8),
  lensAndComposition: z.array(z.string()).min(2).max(8),
  textureAndRendering: z.array(z.string()).min(2).max(8),
  continuityRules: z.array(z.string()).min(3).max(12),
  globalNegativePrompt: z.string().min(10)
});

const agentToolSchema = z.object({
  id: z.string().min(1),
  owner: z.enum(['character', 'scene', 'prop']),
  name: z.string().min(1),
  purpose: z.string().min(1),
  outputViews: z.array(z.string()),
  available: z.boolean(),
  requirements: z.array(z.string()),
  resources: z.record(z.string(), z.any()).optional(),
  unavailableReason: z.string().optional(),
  risk: z.string().optional(),
  stage: z.string().optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'blocked']).optional(),
  dispatchable: z.boolean().optional(),
  dependsOn: z.string().optional(),
  processingOrder: z.array(z.string()).optional(),
  photoshopScope: z.string().optional(),
  approvedAsset: z.string().optional(),
  approvedAssets: z.record(z.string(), z.any()).optional(),
  policy: z.union([z.string(), z.record(z.string(), z.any())]).optional(),
  isolation: z.record(z.string(), z.any()).optional(),
  approval: z.record(z.string(), z.any()).optional()
});

const characterHandoffSchema = z.object({
  styleBrief: z.string().min(1),
  styleBible: styleBibleSchema,
  scriptTitle: z.string().min(1),
  characters: z.array(characterFactSchema),
  exclusiveTools: z.array(agentToolSchema).optional()
});

const sceneHandoffSchema = z.object({
  styleBrief: z.string().min(1),
  styleBible: styleBibleSchema,
  scriptTitle: z.string().min(1),
  scenes: z.array(sceneFactSchema),
  exclusiveTools: z.array(agentToolSchema).optional()
});

const propHandoffSchema = z.object({
  styleBrief: z.string().min(1),
  styleBible: styleBibleSchema,
  scriptTitle: z.string().min(1),
  props: z.array(propFactSchema),
  exclusiveTools: z.array(agentToolSchema).optional()
});

const generationPlanSchema = z.object({
  checkpoint: z.string().min(1).describe('Exact checkpoint name discovered from ComfyUI'),
  width: z.number().int().min(512).max(1536).describe('Image width, preferably a multiple of 64'),
  height: z.number().int().min(512).max(1536).describe('Image height, preferably a multiple of 64'),
  steps: z.number().int().min(4).max(80),
  cfg: z.number().min(1).max(20),
  samplerName: z.string().min(1).describe('Exact sampler name discovered from ComfyUI'),
  scheduler: z.string().min(1).describe('Exact scheduler name discovered from ComfyUI'),
  seed: z.number().int().nonnegative()
});

const comfyPromptSchema = z.object({
  positivePrompt: z.string().min(20).describe('Model-native English prompt for one still image, not a screenplay summary'),
  negativePrompt: z.string().min(10).describe('Model-native English negative prompt including safety and category exclusions'),
  layoutPrompt: z.string().min(10).describe('English layout instructions specific to the required asset sheet'),
  consistencyPrompt: z.string().min(10).describe('English identity, design, material, and style anchors that must not change'),
  parameterRationale: z.string().describe('Concise Chinese explanation of model and parameter choices')
});

const generationResultSchema = z.object({
  status: z.enum(['done', 'error']),
  attempt: z.number().int().min(1).max(3).optional(),
  promptId: z.string().optional(),
  promptIds: z.array(z.string()).optional(),
  queueNumber: z.number().optional(),
  error: z.string().optional(),
  workflowProfile: z.string().optional(),
  toolId: z.string().optional(),
  workflowLane: z.enum(['character', 'scene', 'prop']).optional(),
  comfyNodeId: z.string().optional(),
  comfyNodeKind: z.enum(['local', 'lan', 'cloud']).optional(),
  consistencyMethod: z.string().optional(),
  referenceImage: z.string().optional(),
  sourceReferenceImage: z.string().optional(),
  parameters: generationPlanSchema.extend({ checkpointFamily: z.string() }),
  images: z.array(z.object({
    filename: z.string(),
    subfolder: z.string(),
    type: z.string(),
    view: z.enum(['hero', 'front', 'side', 'back', 'panorama']).optional(),
    workspaceAssetId: z.string().optional(),
    workspaceScope: z.enum(['test', 'project']).optional(),
    workspaceRunId: z.string().optional(),
    workspaceScriptRootId: z.string().optional(),
    workspaceRevisionId: z.string().optional(),
    workspaceRelativePath: z.string().optional(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    comfyNodeId: z.string().optional()
  }))
});

const criticItemScoreSchema = z.object({
  promptSimilarityScore: z.number().min(0).max(100),
  styleConsistencyScore: z.number().min(0).max(100).describe('How closely this category alone follows the frozen shared style bible'),
  visualEvidence: z.array(z.string()).max(8),
  mismatches: z.array(z.string()).max(8),
  revisionInstructions: z.array(z.string()).max(8),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']).optional(),
  workflowRecommendations: z.array(z.string()).max(8).optional(),
  confidence: z.number().min(0).max(100)
});

const criticStyleScoreSchema = z.object({
  styleConsistencyScore: z.number().min(0).max(100),
  sharedStyleEvidence: z.array(z.string()).max(8),
  styleConflicts: z.array(z.string()).max(8),
  sharedRevisionInstructions: z.array(z.string()).max(8),
  confidence: z.number().min(0).max(100)
});

const revisionTaskSchema = z.object({
  taskId: z.string().min(1),
  instructions: z.array(z.string()).min(1).max(10)
});

const revisionDispatchSchema = z.object({
  analysis: z.string(),
  sharedStyleCorrection: z.array(z.string()).max(10),
  characterTasks: z.array(revisionTaskSchema),
  sceneTasks: z.array(revisionTaskSchema),
  propTasks: z.array(revisionTaskSchema)
});

const qualityDeliverySchema = z.object({
  passedMessage: z.string(),
  failedMessage: z.string()
});

const qualityReviewRecordSchema = z.object({
  taskId: z.string(),
  entityId: z.string().optional(),
  category: z.enum(['character', 'scene', 'prop']),
  label: z.string(),
  attempts: z.number().int().min(1).max(3),
  promptSimilarityScore: z.number().min(0).max(100),
  styleConsistencyScore: z.number().min(0).max(100),
  confidence: z.number().min(0).max(100),
  issues: z.array(z.string()),
  revisionInstructions: z.array(z.string()),
  rootCause: z.enum(['specialist_prompt', 'comfy_workflow', 'checkpoint_capability', 'generation_parameters', 'mixed']).optional(),
  workflowRecommendations: z.array(z.string()).optional(),
  threshold: z.number().min(1).max(100).optional(),
  status: z.enum(['passed', 'manual_takeover'])
});

const testAssetCollectionSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.enum(['completed', 'completed_with_cleanup_warnings']),
    referencedImages: z.number().int().nonnegative(),
    uniqueAssets: z.number().int().nonnegative(),
    comfySourcesDeleted: z.number().int().nonnegative(),
    comfySourcesNotFound: z.number().int().nonnegative(),
    cleanupProblems: z.array(z.object({
      taskId: z.string(),
      category: z.enum(['character', 'scene', 'prop']),
      view: z.string().nullable(),
      assetId: z.string(),
      relativePath: z.string(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i),
      bytes: z.number().int().nonnegative(),
      sourceCleanup: z.object({
        status: z.string(),
        reason: z.string().optional(),
        sourcePath: z.string().optional()
      }).optional()
    }))
  }),
  z.object({
    status: z.literal('failed'),
    error: z.string()
  })
]);

const characterPromptSchema = z.object({
  agentSummary: z.string(),
  characters: z.array(
    z.object({
      entityId: z.string().optional().describe('Stable local memory entity id'),
      name: z.string().min(1),
      canonicalDescription: z.string(),
      appearancePrompt: z.string(),
      wardrobePrompt: z.string(),
      personalityPerformancePrompt: z.string(),
      consistencyAnchors: z.array(z.string()),
      negativePrompt: z.string(),
      referenceImage: z.string().optional().describe('Exact ComfyUI input image filename only when it clearly belongs to this character'),
      characterToolId: z.string().optional().describe('Exact available character-exclusive tool id assigned by the director or selected by the character Agent'),
      generationPlan: generationPlanSchema.optional(),
      comfyPrompt: comfyPromptSchema,
      generation: generationResultSchema.optional(),
      generationHistory: z.array(generationResultSchema).optional(),
      sourceRefs: z.array(sourceRefSchema)
    })
  )
});

const scenePromptSchema = z.object({
  agentSummary: z.string(),
  scenes: z.array(
    z.object({
      entityId: z.string().optional().describe('Stable local memory entity id'),
      sceneId: z.string().min(1),
      heading: z.string().min(1),
      storyFunction: z.string(),
      environmentPrompt: z.string(),
      lightingPrompt: z.string(),
      compositionPrompt: z.string(),
      continuityAnchors: z.array(z.string()),
      negativePrompt: z.string(),
      sceneToolId: z.string().optional().describe('Exact available scene-exclusive tool id selected for this scene'),
      generationPlan: generationPlanSchema.optional(),
      comfyPrompt: comfyPromptSchema,
      generation: generationResultSchema.optional(),
      generationHistory: z.array(generationResultSchema).optional(),
      sourceRefs: z.array(sourceRefSchema)
    })
  )
});

const propPromptSchema = z.object({
  agentSummary: z.string(),
  props: z.array(
    z.object({
      entityId: z.string().optional().describe('Stable local memory entity id'),
      name: z.string().min(1),
      significance: z.string(),
      designPrompt: z.string(),
      materialAndCondition: z.string(),
      usagePrompt: z.string(),
      continuityRules: z.array(z.string()),
      negativePrompt: z.string(),
      geometryClass: z.enum(['planar_round', 'box', 'cylindrical', 'irregular'])
        .optional()
        .describe('Required routing class. The approved planar-round template must never be used for another class.'),
      propToolId: z.string().optional().describe('Exact available prop-exclusive tool id selected for this prop'),
      generationPlan: generationPlanSchema.optional(),
      comfyPrompt: comfyPromptSchema,
      generation: generationResultSchema.optional(),
      generationHistory: z.array(generationResultSchema).optional(),
      sourceRefs: z.array(sourceRefSchema)
    })
  )
});

const screenplayResultSchema = z.object({
  version: z.literal(1),
  scriptTitle: z.string(),
  styleBrief: z.string(),
  styleBible: styleBibleSchema.optional(),
  agentToolManifest: z.object({
    character: z.array(agentToolSchema),
    scene: z.array(agentToolSchema).optional(),
    prop: z.array(agentToolSchema).optional()
  }).optional(),
  generationMode: z.enum(['automatic', 'manual']).optional(),
  generatedAt: z.string(),
  metadata: z.object({
    chunkCount: z.number().int().nonnegative(),
    characterFactCount: z.number().int().nonnegative(),
    sceneFactCount: z.number().int().nonnegative(),
    propFactCount: z.number().int().nonnegative()
  }),
  memory: z.object({
    projectId: z.string(),
    scriptRootId: z.string(),
    revisionId: z.string(),
    runId: z.string().nullable().optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/i)
  }).optional(),
  testMemory: z.object({
    mode: z.literal('test'),
    runId: z.string(),
    retentionHours: z.number().int().positive()
  }).optional(),
  analysisMemory: z.object({
    chunks: z.array(z.object({
      chunkIndex: z.number().int().nonnegative(),
      revisionId: z.string().optional(),
      chunkHash: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal('')).optional(),
      summary: z.string(),
      characterFactCount: z.number().int().nonnegative(),
      sceneFactCount: z.number().int().nonnegative(),
      propFactCount: z.number().int().nonnegative()
    }))
  }).optional(),
  characterAgent: characterPromptSchema,
  sceneAgent: scenePromptSchema,
  propAgent: propPromptSchema,
  comfyGeneration: z.object({
    enabled: z.boolean(),
    total: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    inventoryDiscoveredAt: z.string().nullable(),
    nodeIds: z.array(z.string()).optional()
  }).optional(),
  qualityReview: z.object({
    threshold: z.number().min(1).max(100),
    thresholds: z.object({
      character: z.number().min(1).max(100),
      scene: z.number().min(1).max(100),
      prop: z.number().min(1).max(100)
    }).optional(),
    maxAttempts: z.literal(3),
    scoreType: z.literal('vision_model_assessment'),
    status: z.enum(['completed', 'blocked']).optional(),
    blocker: z.string().optional(),
    passed: z.array(qualityReviewRecordSchema),
    failed: z.array(qualityReviewRecordSchema),
    rounds: z.number().int().min(1).max(3)
  }).optional(),
  directorDelivery: qualityDeliverySchema.optional(),
  projectAssetCollection: testAssetCollectionSchema.optional(),
  projectRun: z.object({
    scope: z.literal('project'),
    status: z.string(),
    runId: z.string(),
    rootPath: z.string(),
    resultPath: z.string(),
    manifestPath: z.string(),
    completedAt: z.string()
  }).optional(),
  testAssetCollection: testAssetCollectionSchema.optional(),
  testRun: z.object({
    mode: z.literal('test'),
    id: z.string(),
    status: z.string(),
    rootPath: z.string(),
    resultPath: z.string(),
    manifestPath: z.string(),
    errorSummaryPath: z.string(),
    completedAt: z.string(),
    expiresAt: z.string(),
    retentionHours: z.number().int().positive(),
    allDataReturned: z.boolean(),
    errorSummary: z.object({
      totalIncidents: z.number().int().nonnegative(),
      uniqueProblems: z.number().int().nonnegative(),
      byCategory: z.record(z.string(), z.number())
    })
  }).optional()
});

module.exports = {
  agentToolSchema,
  characterHandoffSchema,
  characterPromptSchema,
  chunkExtractionSchema,
  propHandoffSchema,
  propPromptSchema,
  sceneHandoffSchema,
  scenePromptSchema,
  screenplayResultSchema,
  styleBibleSchema,
  generationPlanSchema,
  comfyPromptSchema,
  criticItemScoreSchema,
  criticStyleScoreSchema,
  testAssetCollectionSchema,
  qualityDeliverySchema,
  revisionDispatchSchema,
  styleConsultationSchema
};

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { TestRunService } = require('../src/testing/run-service');
const {
  collectTestArtifacts,
  imageBelongsToTestRun
} = require('../src/testing/asset-collector');
const { summarizeIncidents } = require('../src/testing/error-summary');
const { testAssetCollectionSchema } = require('../src/script/schemas');
const { pathIsWithin } = require('../src/workspace');

function scriptFixture() {
  const text = '第一场\n角色甲走进空房间，拿起一枚旧怀表。';
  return {
    name: '隔离测试.fountain',
    title: '隔离测试',
    extension: '.fountain',
    size: Buffer.byteLength(text),
    characters: text.length,
    lines: 2,
    estimatedChunks: 1,
    preview: text,
    text
  };
}

function generatedResult({ category, filename, subfolder, view }) {
  const image = { filename, subfolder, type: 'output', view };
  const generation = {
    status: 'done',
    attempt: 1,
    parameters: {
      checkpoint: 'test.safetensors',
      checkpointFamily: 'SDXL',
      width: 512,
      height: 512,
      steps: 8,
      cfg: 4,
      samplerName: 'euler',
      scheduler: 'normal',
      seed: 1
    },
    images: [image]
  };
  return {
    version: 1,
    scriptTitle: '隔离测试',
    styleBrief: '仿真人电影风格',
    generatedAt: new Date().toISOString(),
    metadata: {
      chunkCount: 1,
      characterFactCount: category === 'character' ? 1 : 0,
      sceneFactCount: category === 'scene' ? 1 : 0,
      propFactCount: category === 'prop' ? 1 : 0
    },
    characterAgent: {
      agentSummary: 'character',
      characters: category === 'character'
        ? [{ entityId: 'character_1', name: '角色甲', generation }]
        : []
    },
    sceneAgent: {
      agentSummary: 'scene',
      scenes: category === 'scene'
        ? [{ entityId: 'scene_1', sceneId: 'S1', heading: '空房间', generation }]
        : []
    },
    propAgent: {
      agentSummary: 'prop',
      props: category === 'prop'
        ? [{ entityId: 'prop_1', name: '旧怀表', generation }]
        : []
    },
    comfyGeneration: {
      enabled: true,
      total: 1,
      completed: 1,
      failed: 0,
      inventoryDiscoveredAt: new Date().toISOString()
    }
  };
}

async function safeCleanup(root) {
  const resolved = path.resolve(root);
  const tempRoot = path.resolve(os.tmpdir());
  assert.ok(pathIsWithin(resolved, tempRoot), 'cleanup target escaped the OS temp directory');
  assert.match(path.basename(resolved), /^desktop-agent-test-/);
  await fs.rm(resolved, { recursive: true, force: true });
}

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-agent-test-'));
  try {
    const testScreenplaysRoot = path.join(root, 'workspace', 'tests', 'screenplays');
    const testRunsRoot = path.join(root, 'workspace', 'tests', 'runs');
    const formalMemoryRoot = path.join(root, 'workspace', 'memory');
    const comfyOutputRoot = path.join(root, 'comfy-output');
    await fs.mkdir(testScreenplaysRoot, { recursive: true });
    await fs.mkdir(formalMemoryRoot, { recursive: true });
    await fs.mkdir(comfyOutputRoot, { recursive: true });
    const memorySentinel = path.join(formalMemoryRoot, 'formal-memory-sentinel.json');
    await fs.writeFile(memorySentinel, '{"untouched":true}\n', 'utf8');
    const memoryBefore = await fs.readFile(memorySentinel, 'utf8');

    const sourcePath = path.join(testScreenplaysRoot, '隔离测试.fountain');
    const script = scriptFixture();
    await fs.writeFile(sourcePath, script.text, 'utf8');
    const outsideSource = path.join(root, 'outside.fountain');
    await fs.writeFile(outsideSource, script.text, 'utf8');

    const service = new TestRunService({
      testRunsRoot,
      testScreenplaysRoot,
      retentionHours: 72
    });
    await service.initialize();
    await assert.rejects(
      service.createSession({ script, sourcePath: outsideSource }),
      (error) => error.code === 'TEST_SCREENPLAY_OUTSIDE_ROOT'
    );

    const session = await service.createSession({ script, sourcePath });
    assert.ok(pathIsWithin(session.rootPath, testRunsRoot));
    assert.equal(pathIsWithin(session.rootPath, formalMemoryRoot), false);
    assert.equal(session.retentionHours, 72);
    assert.ok(Date.parse(session.expiresAt) - Date.now() > 71 * 3_600_000);

    const ownedSubfolder = `DesktopAgent/_staging/${session.runId}/character/character_1/try_1`;
    assert.equal(imageBelongsToTestRun({ subfolder: ownedSubfolder }, session.runId), true);
    assert.equal(imageBelongsToTestRun({ subfolder: 'DesktopAgent/other-run' }, session.runId), false);
    const ownedSource = path.join(comfyOutputRoot, ...ownedSubfolder.split('/'), 'front.png');
    const ownedBytes = Buffer.from('owned-comfy-image');
    await fs.mkdir(path.dirname(ownedSource), { recursive: true });
    await fs.writeFile(ownedSource, ownedBytes);
    const result = generatedResult({
      category: 'character',
      filename: 'front.png',
      subfolder: ownedSubfolder,
      view: 'front'
    });
    const collected = await collectTestArtifacts({
      service,
      runId: session.runId,
      result,
      fetchImageBytes: async () => ({ bytes: ownedBytes, contentType: 'image/png' }),
      comfySettings: {},
      outputRoots: [comfyOutputRoot]
    });
    assert.equal(collected.uniqueAssets, 1);
    assert.equal(collected.comfySourcesDeleted, 1);
    await assert.rejects(fs.access(ownedSource), (error) => error.code === 'ENOENT');
    const imageRef = result.characterAgent.characters[0].generation.images[0];
    assert.equal(imageRef.workspaceScope, 'test');
    assert.equal(imageRef.workspaceRunId, session.runId);
    assert.match(imageRef.workspaceAssetId, /^test_asset_/);
    const localAsset = await service.readAsset(session.runId, imageRef.workspaceAssetId);
    assert.deepEqual(localAsset.bytes, ownedBytes);

    const mismatchSubfolder = `DesktopAgent/_staging/${session.runId}/prop/prop_1/try_1`;
    const mismatchSource = path.join(comfyOutputRoot, ...mismatchSubfolder.split('/'), 'side.png');
    await fs.mkdir(path.dirname(mismatchSource), { recursive: true });
    await fs.writeFile(mismatchSource, Buffer.from('original-comfy-bytes'));
    const mismatchResult = generatedResult({
      category: 'prop',
      filename: 'side.png',
      subfolder: mismatchSubfolder,
      view: 'side'
    });
    const mismatchCollection = await collectTestArtifacts({
      service,
      runId: session.runId,
      result: mismatchResult,
      fetchImageBytes: async () => ({
        bytes: Buffer.from('different-downloaded-bytes'),
        contentType: 'image/png'
      }),
      comfySettings: {},
      outputRoots: [comfyOutputRoot]
    });
    assert.equal(mismatchCollection.cleanupProblems.length, 1);
    assert.equal(mismatchCollection.cleanupProblems[0].sourceCleanup.status, 'hash_mismatch');
    assert.deepEqual(await fs.readFile(mismatchSource), Buffer.from('original-comfy-bytes'));

    const duplicateSummary = summarizeIncidents([
      { stage: 'generation', agent: 'prop', taskId: 'prop_1', message: 'ComfyUI timeout after 120000 ms' },
      { stage: 'generation', agent: 'prop', taskId: 'prop_1', message: 'ComfyUI timeout after 120000 ms' }
    ]);
    assert.equal(duplicateSummary.totalIncidents, 2);
    assert.equal(duplicateSummary.uniqueProblems, 1);
    assert.equal(duplicateSummary.byCategory.timeout, 2);
    await service.recordError(session.runId, {
      stage: 'generation',
      agent: 'prop',
      taskId: 'prop_1',
      message: 'ComfyUI timeout after 120000 ms'
    });
    await service.recordError(session.runId, {
      stage: 'generation',
      agent: 'prop',
      taskId: 'prop_1',
      message: 'ComfyUI timeout after 120000 ms'
    });

    result.testAssetCollection = {
      status: collected.cleanupProblems.length ? 'completed_with_cleanup_warnings' : 'completed',
      referencedImages: collected.referencedImages,
      uniqueAssets: collected.uniqueAssets,
      comfySourcesDeleted: collected.comfySourcesDeleted,
      comfySourcesNotFound: collected.comfySourcesNotFound,
      cleanupProblems: collected.cleanupProblems
    };
    assert.equal(testAssetCollectionSchema.safeParse(result.testAssetCollection).success, true);
    const finalized = await service.finalize(session.runId, {
      status: 'completed',
      result,
      requestId: crypto.randomUUID()
    });
    assert.equal(finalized.testRun.allDataReturned, true);
    assert.equal(finalized.testRun.errorSummary.totalIncidents, 2);
    assert.equal(finalized.testRun.errorSummary.uniqueProblems, 1);

    const checksumsPath = path.join(session.rootPath, 'checksums.sha256');
    const checksums = await fs.readFile(checksumsPath, 'utf8');
    const checksumRecords = checksums.trim().split(/\r?\n/).map((line) => {
      const match = /^([a-f0-9]{64}) \*(.+)$/i.exec(line);
      assert.ok(match, `invalid checksum line: ${line}`);
      return { sha256: match[1], relativePath: match[2] };
    });
    assert.ok(checksumRecords.length >= 10);
    for (const record of checksumRecords) {
      const actual = crypto.createHash('sha256')
        .update(await fs.readFile(path.join(session.rootPath, ...record.relativePath.split('/'))))
        .digest('hex');
      assert.equal(actual, record.sha256, `stale checksum for ${record.relativePath}`);
    }
    const manifest = JSON.parse(await fs.readFile(path.join(session.rootPath, 'manifest.json'), 'utf8'));
    assert.equal(manifest.runId, session.runId);
    assert.equal(Object.keys(manifest.assets).length, 2);

    const memoryAfter = await fs.readFile(memorySentinel, 'utf8');
    assert.equal(memoryAfter, memoryBefore, 'test run modified formal memory data');
    assert.deepEqual(await fs.readdir(formalMemoryRoot), ['formal-memory-sentinel.json']);

    const expired = await service.createSession({ script, sourcePath });
    await service.updateRun(expired.runId, {
      status: 'completed',
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    });
    const cleanup = await service.cleanupExpired(Date.now());
    assert.ok(cleanup.removed.includes(expired.runId));
    await assert.rejects(fs.access(expired.rootPath), (error) => error.code === 'ENOENT');
    assert.equal(await service.getRun(session.runId).then(Boolean), true);

    console.log('TEST_RUN_SMOKE_OK', JSON.stringify({
      runId: session.runId,
      rootPath: session.rootPath,
      assets: collected.uniqueAssets + mismatchCollection.uniqueAssets,
      hashMismatchProtected: true,
      uniqueProblems: finalized.testRun.errorSummary.uniqueProblems,
      expiredRunsRemoved: cleanup.removed.length,
      formalMemoryUntouched: true
    }));
  } finally {
    await safeCleanup(root);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

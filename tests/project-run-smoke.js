const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ProjectRunService } = require('../src/projects/run-service');
const {
  collectWorkspaceArtifacts,
  imageBelongsToWorkspaceRun
} = require('../src/testing/asset-collector');
const { pathIsWithin } = require('../src/workspace');

async function safeCleanup(root) {
  const resolved = path.resolve(root);
  assert.ok(pathIsWithin(resolved, path.resolve(os.tmpdir())));
  assert.match(path.basename(resolved), /^desktop-agent-project-/);
  await fs.rm(resolved, { recursive: true, force: true });
}

async function run() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-agent-project-'));
  try {
    const projectsRoot = path.join(root, 'workspace', 'projects');
    const testsRoot = path.join(root, 'workspace', 'tests');
    const comfyOutputRoot = path.join(root, 'comfy-output');
    await fs.mkdir(projectsRoot, { recursive: true });
    await fs.mkdir(testsRoot, { recursive: true });
    await fs.mkdir(comfyOutputRoot, { recursive: true });

    const text = '第一场\n角色甲拿起旧怀表。';
    const sourcePath = path.join(root, '正式剧本.fountain');
    await fs.writeFile(sourcePath, text, 'utf8');
    const script = {
      scriptRootId: 'script_project_smoke',
      revisionId: 'revision_project_smoke',
      contentHash: crypto.createHash('sha256').update(text).digest('hex'),
      name: '正式剧本.fountain',
      title: '正式剧本',
      extension: '.fountain',
      text
    };
    const service = new ProjectRunService({ projectsRoot });
    await service.initialize();
    const archived = await service.archiveScreenplay({ script, sourcePath });
    assert.ok(pathIsWithin(archived.projectRoot, projectsRoot));
    assert.equal(pathIsWithin(archived.projectRoot, testsRoot), false);
    assert.equal(await fs.readFile(archived.sourceCopy, 'utf8'), text);

    Object.assign(script, archived);
    const runId = 'run_project_smoke';
    const projectRun = await service.beginRun({
      script,
      runId,
      requestId: 'request_project_smoke',
      runType: 'analysis',
      styleBrief: '仿真人电影风格'
    });
    const subfolder = `DesktopAgent/_staging/project/${runId}/prop/prop_1/try_1`;
    assert.equal(imageBelongsToWorkspaceRun({ subfolder }, runId, 'project'), true);
    assert.equal(imageBelongsToWorkspaceRun({ subfolder }, runId, 'test'), false);
    const sourceImage = path.join(comfyOutputRoot, ...subfolder.split('/'), 'front.png');
    const imageBytes = Buffer.from('project-owned-image');
    await fs.mkdir(path.dirname(sourceImage), { recursive: true });
    await fs.writeFile(sourceImage, imageBytes);

    const result = {
      version: 1,
      scriptTitle: script.title,
      styleBrief: '仿真人电影风格',
      generatedAt: new Date().toISOString(),
      metadata: {
        chunkCount: 1,
        characterFactCount: 0,
        sceneFactCount: 0,
        propFactCount: 1
      },
      characterAgent: { agentSummary: 'none', characters: [] },
      sceneAgent: { agentSummary: 'none', scenes: [] },
      propAgent: {
        agentSummary: 'done',
        props: [{
          entityId: 'prop_1',
          name: '旧怀表',
          generation: {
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
            images: [{ filename: 'front.png', subfolder, type: 'output', view: 'front' }]
          }
        }]
      },
      comfyGeneration: {
        enabled: true,
        total: 1,
        completed: 1,
        failed: 0,
        inventoryDiscoveredAt: new Date().toISOString()
      }
    };
    const collection = await collectWorkspaceArtifacts({
      service,
      runId,
      result,
      fetchImageBytes: async () => ({ bytes: imageBytes, contentType: 'image/png' }),
      comfySettings: {},
      outputRoots: [comfyOutputRoot],
      scope: 'project',
      workspaceIdentity: {
        workspaceScriptRootId: projectRun.workspaceScriptId,
        workspaceRevisionId: projectRun.workspaceRevisionId
      }
    });
    assert.equal(collection.uniqueAssets, 1);
    assert.equal(collection.comfySourcesDeleted, 1);
    await assert.rejects(fs.access(sourceImage), (error) => error.code === 'ENOENT');

    const imageRef = result.propAgent.props[0].generation.images[0];
    assert.equal(imageRef.workspaceScope, 'project');
    assert.equal(imageRef.workspaceScriptRootId, projectRun.workspaceScriptId);
    assert.equal(imageRef.workspaceRevisionId, projectRun.workspaceRevisionId);
    const restored = await service.readAsset({
      workspaceScriptId: imageRef.workspaceScriptRootId,
      workspaceRevisionId: imageRef.workspaceRevisionId,
      runId: imageRef.workspaceRunId,
      assetId: imageRef.workspaceAssetId
    });
    assert.deepEqual(restored.bytes, imageBytes);

    result.projectAssetCollection = {
      status: 'completed',
      referencedImages: collection.referencedImages,
      uniqueAssets: collection.uniqueAssets,
      comfySourcesDeleted: collection.comfySourcesDeleted,
      comfySourcesNotFound: collection.comfySourcesNotFound,
      cleanupProblems: collection.cleanupProblems
    };
    const finalized = await service.finalize(runId, { status: 'completed', result });
    assert.equal(finalized.result.projectRun.scope, 'project');
    assert.equal(finalized.result.projectRun.rootPath, projectRun.rootPath);
    assert.ok(pathIsWithin(finalized.result.projectRun.rootPath, projectsRoot));
    assert.deepEqual(await fs.readdir(testsRoot), []);

    const checksums = await fs.readFile(
      path.join(projectRun.rootPath, 'checksums.sha256'),
      'utf8'
    );
    for (const line of checksums.trim().split(/\r?\n/)) {
      const match = /^([a-f0-9]{64}) \*(.+)$/i.exec(line);
      assert.ok(match);
      const actual = crypto.createHash('sha256')
        .update(await fs.readFile(path.join(projectRun.rootPath, ...match[2].split('/'))))
        .digest('hex');
      assert.equal(actual, match[1]);
    }
    console.log('PROJECT_RUN_SMOKE_OK', {
      projectRoot: archived.projectRoot,
      runRoot: projectRun.rootPath,
      assets: collection.uniqueAssets,
      comfyTemporaryFilesDeleted: collection.comfySourcesDeleted,
      testsDirectoryUntouched: true
    });
  } finally {
    await safeCleanup(root);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

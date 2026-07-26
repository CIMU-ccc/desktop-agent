const fs = require('node:fs/promises');
const path = require('node:path');
const { sha256 } = require('../memory/hash');
const { pathIsWithin, safeSegment } = require('../workspace');

const DEFAULT_COMFY_OUTPUT_ROOTS = Object.freeze([
  process.env.DESKTOP_AGENT_COMFY_OUTPUT_DIR,
  'E:\\ComfyUI\\output',
  'E:\\ComfyUI-App\\resources\\ComfyUI\\output'
].filter(Boolean).map((item) => path.resolve(item)));

function generationRecords(item) {
  return [
    ...(item.generationHistory || []),
    ...(item.generation ? [item.generation] : [])
  ].filter(Boolean);
}

function allGeneratedImages(result) {
  const groups = [
    ['character', result.characterAgent?.characters || [], (item) => item.name],
    ['scene', result.sceneAgent?.scenes || [], (item) => item.sceneId || item.heading],
    ['prop', result.propAgent?.props || [], (item) => item.name]
  ];
  return groups.flatMap(([category, items, label]) =>
    items.flatMap((item, itemIndex) =>
      generationRecords(item).flatMap((generation, generationIndex) =>
        (generation.images || [])
          .filter((image) => !image.workspaceAssetId)
          .map((image, imageIndex) => ({
          category,
          item,
          itemIndex,
          label: label(item),
          generation,
          generationIndex,
          image,
          imageIndex
        }))
      )
    )
  );
}

function extensionFor(contentType, filename) {
  const existing = path.extname(String(filename || '')).toLowerCase();
  if (/^\.(png|jpe?g|webp)$/i.test(existing)) return existing === '.jpeg' ? '.jpg' : existing;
  if (/jpe?g/i.test(contentType)) return '.jpg';
  if (/webp/i.test(contentType)) return '.webp';
  return '.png';
}

function expectedStagingPrefix(runId, scope = 'test') {
  return scope === 'project'
    ? `DesktopAgent/_staging/project/${runId}/`
    : `DesktopAgent/_staging/${runId}/`;
}

function normalizedSubfolder(image) {
  return String(image?.subfolder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function imageBelongsToWorkspaceRun(image, runId, scope = 'test') {
  const subfolder = normalizedSubfolder(image);
  return `${subfolder}/`.startsWith(expectedStagingPrefix(runId, scope));
}

function imageBelongsToTestRun(image, runId) {
  return imageBelongsToWorkspaceRun(image, runId, 'test');
}

async function removeEmptyParents(filePath, stopRoot) {
  let current = path.dirname(filePath);
  const stop = path.resolve(stopRoot);
  while (pathIsWithin(current, stop) && path.resolve(current) !== stop) {
    try {
      await fs.rmdir(current);
    } catch (error) {
      if (['ENOTEMPTY', 'ENOENT'].includes(error.code)) break;
      throw error;
    }
    current = path.dirname(current);
  }
  try {
    await fs.rmdir(stop);
  } catch (error) {
    if (!['ENOTEMPTY', 'ENOENT'].includes(error.code)) throw error;
  }
}

async function cleanupComfySource({ image, runId, scope = 'test', expectedSha256, outputRoots }) {
  if (!imageBelongsToWorkspaceRun(image, runId, scope)) {
    return { status: 'rejected', reason: `image is outside the owned ${scope} staging prefix` };
  }
  const subfolder = normalizedSubfolder(image);
  for (const outputRoot of outputRoots) {
    const stagingRoot = scope === 'project'
      ? path.resolve(outputRoot, 'DesktopAgent', '_staging', 'project', runId)
      : path.resolve(outputRoot, 'DesktopAgent', '_staging', runId);
    const sourcePath = path.resolve(outputRoot, ...subfolder.split('/'), String(image.filename || ''));
    if (!pathIsWithin(sourcePath, stagingRoot)) continue;
    try {
      const stat = await fs.lstat(sourcePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 30 * 1024 * 1024) {
        return { status: 'rejected', reason: 'source is not a safe regular image file', sourcePath };
      }
      const bytes = await fs.readFile(sourcePath);
      if (sha256(bytes) !== expectedSha256) {
        return { status: 'hash_mismatch', sourcePath };
      }
      await fs.unlink(sourcePath);
      await removeEmptyParents(sourcePath, stagingRoot);
      return { status: 'deleted', sourcePath };
    } catch (error) {
      if (error.code !== 'ENOENT') return { status: 'failed', sourcePath, reason: error.message };
    }
  }
  return { status: 'not_found' };
}

async function collectWorkspaceArtifacts({
  service,
  runId,
  result,
  fetchImageBytes,
  comfySettings,
  resolveComfySettings,
  signal,
  outputRoots = DEFAULT_COMFY_OUTPUT_ROOTS,
  scope = 'test',
  workspaceIdentity = {}
}) {
  const entries = allGeneratedImages(result);
  const collected = [];
  const deduplicated = new Map();
  for (const entry of entries) {
    if (signal?.aborted) {
      throw Object.assign(new Error('测试资产收取已停止。'), { name: 'AbortError' });
    }
    const sourceKey = [
      entry.image.comfyNodeId || entry.generation.comfyNodeId || 'default',
      entry.image.type || 'output',
      normalizedSubfolder(entry.image),
      entry.image.filename
    ].join('/');
    let asset = deduplicated.get(sourceKey);
    if (!asset) {
      const sourceSettings = typeof resolveComfySettings === 'function'
        ? resolveComfySettings(entry.image, entry.generation)
        : comfySettings;
      const fetched = await fetchImageBytes(sourceSettings, entry.image, signal);
      const extension = extensionFor(fetched.contentType, entry.image.filename);
      const entitySegment = safeSegment(entry.item.entityId || entry.label || `item_${entry.itemIndex + 1}`);
      const attempt = Number(entry.generation.attempt || entry.generationIndex + 1);
      const view = safeSegment(entry.image.view || `image_${entry.imageIndex + 1}`);
      const relativePath = [
        'assets',
        entry.category,
        entitySegment,
        `attempt_${String(attempt).padStart(2, '0')}`,
        `${view}${extension}`
      ].join('/');
      asset = await service.registerArtifact(runId, {
        relativePath,
        bytes: fetched.bytes,
        contentType: fetched.contentType,
        category: entry.category,
        entityId: entry.item.entityId || null,
        attempt,
        view: entry.image.view || null,
        source: {
          promptId: entry.generation.promptId || null,
          promptIds: entry.generation.promptIds || [],
          filename: entry.image.filename,
          subfolder: entry.image.subfolder || '',
          type: entry.image.type || 'output',
          comfyNodeId: entry.image.comfyNodeId || entry.generation.comfyNodeId || null
        }
      });
      const remoteNode = sourceSettings?.kind && sourceSettings.kind !== 'local';
      asset.sourceCleanup = remoteNode
        ? {
            status: 'remote_retained',
            reason: '标准ComfyUI API不提供安全删除接口；远程源文件等待节点侧保留策略清理。'
          }
        : await cleanupComfySource({
            image: entry.image,
            runId,
            scope,
            expectedSha256: asset.sha256,
            outputRoots
          });
      deduplicated.set(sourceKey, asset);
    }
    entry.image.workspaceAssetId = asset.assetId;
    entry.image.workspaceScope = scope;
    entry.image.workspaceRunId = runId;
    entry.image.workspaceRelativePath = asset.relativePath;
    entry.image.sha256 = asset.sha256;
    Object.assign(entry.image, workspaceIdentity);
    collected.push({
      taskId: entry.item.entityId || entry.label,
      category: entry.category,
      view: entry.image.view || null,
      assetId: asset.assetId,
      relativePath: asset.relativePath,
      sha256: asset.sha256,
      bytes: asset.bytes,
      sourceCleanup: asset.sourceCleanup
    });
  }
  const uniqueCollected = [...new Map(collected.map((item) => [item.assetId, item])).values()];
  const summary = {
    runId,
    generatedAt: new Date().toISOString(),
    referencedImages: entries.length,
    uniqueAssets: deduplicated.size,
    comfySourcesDeleted: uniqueCollected.filter((item) => item.sourceCleanup?.status === 'deleted').length,
    comfySourcesNotFound: uniqueCollected.filter((item) => item.sourceCleanup?.status === 'not_found').length,
    cleanupProblems: uniqueCollected.filter((item) =>
      !['deleted', 'not_found'].includes(item.sourceCleanup?.status)
    ),
    assets: collected
  };
  await service.recordJson(runId, 'assets/collection-summary.json', summary, 'asset_collection_summary');
  return summary;
}

function collectTestArtifacts(options) {
  return collectWorkspaceArtifacts({ ...options, scope: 'test' });
}

module.exports = {
  DEFAULT_COMFY_OUTPUT_ROOTS,
  allGeneratedImages,
  collectWorkspaceArtifacts,
  collectTestArtifacts,
  imageBelongsToTestRun,
  imageBelongsToWorkspaceRun
};

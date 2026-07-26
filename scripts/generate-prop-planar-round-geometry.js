'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, nativeImage } = require('electron');
const {
  buildPlanarRoundProp,
  exportObj,
  renderPlanarRoundViews
} = require('../src/geometry/prop-planar-round');
const { logEvent } = require('../src/system-log');

const ROOT = path.resolve(__dirname, '..');
const REVISION = 'v3';
const ASSET_ROOT = path.join(ROOT, 'assets', 'prop-geometry', `planar-round-${REVISION}`);
const COMFY_INPUT = 'E:\\ComfyUI\\input';
const TEXTURE_ROOT = path.join(ROOT, 'assets', 'external', 'ambientcg', 'Metal009');
const PASSES = Object.freeze([
  ['beauty', 'beauty'],
  ['beauty_transparent', 'beautyTransparent'],
  ['depth', 'depth'],
  ['normal', 'normal'],
  ['canny', 'canny'],
  ['mask', 'mask']
]);

function pngFromBitmap(buffer, width, height) {
  return nativeImage.createFromBitmap(buffer, { width, height }).toPNG();
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function joinHorizontal(buffers, width, height) {
  const outputWidth = width * buffers.length;
  const output = Buffer.alloc(outputWidth * height * 4);
  for (let imageIndex = 0; imageIndex < buffers.length; imageIndex += 1) {
    const source = buffers[imageIndex];
    for (let y = 0; y < height; y += 1) {
      const sourceStart = y * width * 4;
      const destinationStart = (y * outputWidth + imageIndex * width) * 4;
      source.copy(output, destinationStart, sourceStart, sourceStart + width * 4);
    }
  }
  return { buffer: output, width: outputWidth, height };
}

function loadTexture(fileName) {
  const image = nativeImage.createFromPath(path.join(TEXTURE_ROOT, fileName));
  if (image.isEmpty()) throw new Error(`Cannot load PBR texture: ${fileName}`);
  const size = image.getSize();
  return {
    width: size.width,
    height: size.height,
    data: image.toBitmap()
  };
}

async function main() {
  app.setPath('userData', path.join(process.env.APPDATA || ROOT, 'desktop-agent'));
  await app.whenReady();
  await fs.mkdir(ASSET_ROOT, { recursive: true });
  await fs.mkdir(COMFY_INPUT, { recursive: true });

  const model = buildPlanarRoundProp();
  const textureFiles = {
    color: 'Metal009_1K-JPG_Color.jpg',
    roughness: 'Metal009_1K-JPG_Roughness.jpg',
    normal: 'Metal009_1K-JPG_NormalGL.jpg'
  };
  const textureMaps = Object.fromEntries(
    Object.entries(textureFiles).map(([key, fileName]) => [key, loadTexture(fileName)])
  );
  const views = renderPlanarRoundViews(model, { textureMaps });
  const generated = {};
  const comfyInputs = {};

  for (const [view, rendered] of Object.entries(views)) {
    generated[view] = {};
    comfyInputs[view] = {};
    for (const [filePass, property] of PASSES) {
      const png = pngFromBitmap(rendered[property], rendered.width, rendered.height);
      const fileName = `prop_planar_round_3d_${REVISION}_${view}_${filePass}.png`;
      const assetPath = path.join(ASSET_ROOT, fileName);
      const comfyPath = path.join(COMFY_INPUT, fileName);
      await fs.writeFile(assetPath, png);
      await fs.writeFile(comfyPath, png);
      generated[view][filePass] = {
        path: assetPath,
        bytes: png.length,
        sha256: sha256(png)
      };
      comfyInputs[view][filePass] = fileName;
    }
  }

  for (const [passName, property] of PASSES) {
    const board = joinHorizontal(
      ['front', 'side', 'back'].map((view) => views[view][property]),
      views.front.width,
      views.front.height
    );
    const png = pngFromBitmap(board.buffer, board.width, board.height);
    await fs.writeFile(path.join(ASSET_ROOT, `prop_planar_round_3d_${REVISION}_board_${passName}.png`), png);
  }

  const obj = exportObj(model.mesh, `prop_planar_round_3d_${REVISION}`);
  const objPath = path.join(ASSET_ROOT, `prop_planar_round_3d_${REVISION}.obj`);
  await fs.writeFile(objPath, obj, 'utf8');

  const manifest = {
    version: 3,
    generatedAt: new Date().toISOString(),
    owner: 'prop',
    policy: 'prop_only_no_cross_agent_access',
    status: 'geometry_calibrating',
    dispatchable: false,
    geometryClass: 'planar_round',
    renderer: 'desktop-agent-parameterized-software-rasterizer',
    materialRevision: 'ambientcg_metal009_pbr_brass_tint_v3',
    externalTexture: {
      source: 'ambientCG Metal009',
      license: 'CC0 1.0',
      sourcePage: 'https://ambientcg.com/view?id=Metal009',
      files: textureFiles
    },
    parameters: model.parameters,
    bounds: model.bounds,
    mesh: {
      vertices: model.mesh.vertices.length,
      faces: model.mesh.faces.length,
      objPath,
      objSha256: sha256(Buffer.from(obj))
    },
    views: Object.fromEntries(
      Object.entries(views).map(([view, rendered]) => [
        view,
        {
          metrics: rendered.metrics,
          passes: generated[view],
          comfyInputs: comfyInputs[view]
        }
      ])
    )
  };
  const manifestPath = path.join(ASSET_ROOT, 'manifest.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  logEvent('prop.geometry.planar_round.generated', {
    manifestPath,
    owner: manifest.owner,
    policy: manifest.policy,
    status: manifest.status,
    dispatchable: manifest.dispatchable,
    geometryClass: manifest.geometryClass,
    mesh: manifest.mesh,
    views: Object.fromEntries(
      Object.entries(manifest.views).map(([view, value]) => [view, value.metrics])
    )
  });
  console.log('PROP_PLANAR_ROUND_GEOMETRY_GENERATED', JSON.stringify({
    manifestPath,
    objPath,
    assetRoot: ASSET_ROOT,
    comfyInput: COMFY_INPUT,
    mesh: manifest.mesh,
    viewMetrics: Object.fromEntries(
      Object.entries(manifest.views).map(([view, value]) => [view, value.metrics])
    )
  }, null, 2));
  app.quit();
}

main().catch((error) => {
  logEvent('prop.geometry.planar_round.failed', { error }, 'error');
  console.error('PROP_PLANAR_ROUND_GEOMETRY_FAILED', error);
  app.exit(1);
});

'use strict';

const assert = require('node:assert/strict');
const {
  buildPlanarRoundProp,
  exportObj,
  renderPlanarRoundView
} = require('../src/geometry/prop-planar-round');

function occupiedBounds(mask, width, height) {
  let minimumX = width;
  let maximumX = -1;
  let minimumY = height;
  let maximumY = -1;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue;
      minimumX = Math.min(minimumX, x);
      maximumX = Math.max(maximumX, x);
      minimumY = Math.min(minimumY, y);
      maximumY = Math.max(maximumY, y);
      count += 1;
    }
  }
  return {
    minimumX,
    maximumX,
    minimumY,
    maximumY,
    width: maximumX - minimumX + 1,
    height: maximumY - minimumY + 1,
    count
  };
}

const model = buildPlanarRoundProp({
  imageWidth: 256,
  imageHeight: 256
});
assert.ok(model.mesh.vertices.length > 4_000);
assert.ok(model.mesh.faces.length > 8_000);
assert.equal(model.mesh.vertices.length, model.mesh.normals.length);
assert.equal(model.parameters.caseRadius, 1);

const front = renderPlanarRoundView(model, 'front', { imageWidth: 256, imageHeight: 256 });
const side = renderPlanarRoundView(model, 'side', { imageWidth: 256, imageHeight: 256 });
const back = renderPlanarRoundView(model, 'back', { imageWidth: 256, imageHeight: 256 });
for (const rendered of [front, side, back]) {
  assert.equal(rendered.beauty.length, 256 * 256 * 4);
  assert.equal(rendered.depth.length, 256 * 256 * 4);
  assert.equal(rendered.normal.length, 256 * 256 * 4);
  assert.equal(rendered.canny.length, 256 * 256 * 4);
  assert.equal(rendered.mask.length, 256 * 256 * 4);
  assert.ok(rendered.metrics.occupiedPixels > 2_000);
  assert.ok(rendered.metrics.depthMaximum > rendered.metrics.depthMinimum);
}

const frontBounds = occupiedBounds(
  Uint8Array.from({ length: 256 * 256 }, (_, index) => front.mask[index * 4 + 2]),
  256,
  256
);
const sideBounds = occupiedBounds(
  Uint8Array.from({ length: 256 * 256 }, (_, index) => side.mask[index * 4 + 2]),
  256,
  256
);
assert.ok(frontBounds.width > sideBounds.width * 1.7, 'side view must expose true case thickness');
assert.ok(Math.abs(frontBounds.height - sideBounds.height) <= 3, 'orthographic views must keep equal height');

const obj = exportObj(model.mesh);
assert.match(obj, /^# Desktop Agent prop-only parameterized geometry/m);
assert.match(obj, /^usemtl body$/m);
assert.match(obj, /^usemtl bow$/m);
assert.match(obj, /^f \d+\/\/\d+ \d+\/\/\d+ \d+\/\/\d+$/m);

console.log('PROP_PLANAR_ROUND_GEOMETRY_SMOKE_OK', {
  vertices: model.mesh.vertices.length,
  faces: model.mesh.faces.length,
  frontBounds,
  sideBounds
});

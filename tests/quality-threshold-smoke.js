const assert = require('node:assert/strict');
const {
  normalizeQualityThresholds,
  thresholdForCategory
} = require('../src/agent/quality-loop');

assert.deepEqual(
  normalizeQualityThresholds({ character: 90, scene: 72, prop: 1 }),
  { character: 90, scene: 72, prop: 1 }
);
assert.deepEqual(
  normalizeQualityThresholds({ character: 101, scene: 0, prop: 85.4 }),
  { character: 100, scene: 1, prop: 85 }
);
assert.equal(thresholdForCategory('character', { character: 88 }), 88);
assert.equal(thresholdForCategory('scene', { scene: 43 }), 43);
assert.equal(thresholdForCategory('prop', { prop: 100 }), 100);

console.log('quality-threshold-smoke: ok');

const assert = require('node:assert/strict');
const {
  classifyNodeAddress,
  normalizeComfyTopology,
  publicGpuNode,
  resolveAgentNode
} = require('../src/comfy/node-router');

const local = classifyNodeAddress('http://127.0.0.1:8188');
assert.equal(local.addressKind, 'local');
const lan = classifyNodeAddress('http://192.168.1.20:8188');
assert.equal(lan.addressKind, 'lan');
const cloud = classifyNodeAddress('https://gpu.example.com');
assert.equal(cloud.addressKind, 'cloud');
assert.equal(cloud.secureTransport, true);

assert.throws(() => normalizeComfyTopology({
  nodes: [{ id: 'bad-cloud', name: 'Bad', kind: 'cloud', baseUrl: 'http://gpu.example.com' }]
}), /HTTPS/);
assert.throws(
  () => classifyNodeAddress('https://user:password@gpu.example.com'),
  /不能内嵌用户名或密码/
);

const topology = normalizeComfyTopology({
  enabled: true,
  nodes: [
    {
      id: 'local',
      name: '本机',
      kind: 'local',
      baseUrl: 'http://127.0.0.1:8188',
      enabled: true,
      apiKey: ''
    },
    {
      id: 'studio',
      name: '工作室电脑',
      kind: 'lan',
      baseUrl: 'http://192.168.1.20:8188',
      enabled: true,
      apiKey: 'private-token'
    },
    {
      id: 'cloud',
      name: '云端 GPU',
      kind: 'cloud',
      baseUrl: 'https://gpu.example.com',
      enabled: true,
      allowCloudAssets: false
    }
  ],
  agentNodeBindings: {
    character: 'local',
    scene: 'studio',
    prop: 'cloud'
  }
});

assert.equal(resolveAgentNode(topology, 'character').kind, 'local');
assert.equal(resolveAgentNode(topology, 'scene').kind, 'lan');
assert.throws(() => resolveAgentNode(topology, 'prop'), (error) =>
  error.code === 'CLOUD_ASSET_CONSENT_REQUIRED'
);
const publicNode = publicGpuNode(topology.nodes.find((node) => node.id === 'studio'));
assert.equal(publicNode.hasApiKey, true);
assert.equal('apiKey' in publicNode, false);
assert.equal(JSON.stringify(publicNode).includes('private-token'), false);

const approvedCloud = normalizeComfyTopology({
  ...topology,
  nodes: topology.nodes.map((node) => node.id === 'cloud'
    ? { ...node, allowCloudAssets: true }
    : node)
}, topology);
assert.equal(resolveAgentNode(approvedCloud, 'prop').kind, 'cloud');

console.log('gpu-node-router-smoke: ok');

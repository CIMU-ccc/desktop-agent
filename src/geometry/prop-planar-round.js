'use strict';

const DEFAULT_PARAMETERS = Object.freeze({
  caseRadius: 1,
  caseHalfDepth: 0.26,
  crownRadius: 0.19,
  crownHeight: 0.18,
  bowMajorRadius: 0.29,
  bowMinorRadius: 0.052,
  imageWidth: 640,
  imageHeight: 640,
  verticalFill: 0.82
});

const MATERIALS = Object.freeze({
  body: Object.freeze({ color: [0.52, 0.36, 0.16], roughness: 0.48, metalness: 0.92 }),
  rim: Object.freeze({ color: [0.63, 0.43, 0.17], roughness: 0.36, metalness: 0.96 }),
  crown: Object.freeze({ color: [0.57, 0.37, 0.13], roughness: 0.42, metalness: 0.94 }),
  bow: Object.freeze({ color: [0.50, 0.31, 0.10], roughness: 0.44, metalness: 0.95 })
});

const VIEW_DEFINITIONS = Object.freeze({
  front: Object.freeze({
    eye: [0, 0, 5],
    forward: [0, 0, -1],
    up: [0, 1, 0]
  }),
  side: Object.freeze({
    eye: [5, 0, 0],
    forward: [-1, 0, 0],
    up: [0, 1, 0]
  }),
  back: Object.freeze({
    eye: [0, 0, -5],
    forward: [0, 0, 1],
    up: [0, 1, 0]
  })
});

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function subtract(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function multiply(value, scalar) {
  return [value[0] * scalar, value[1] * scalar, value[2] * scalar];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ];
}

function length(value) {
  return Math.sqrt(dot(value, value));
}

function normalize(value, fallback = [0, 0, 1]) {
  const magnitude = length(value);
  if (magnitude < 1e-9) return [...fallback];
  return multiply(value, 1 / magnitude);
}

function clamp(value, minimum = 0, maximum = 1) {
  return Math.max(minimum, Math.min(maximum, value));
}

function smoothstep(edge0, edge1, value) {
  const normalized = clamp((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return normalized * normalized * (3 - 2 * normalized);
}

function createMesh() {
  return {
    vertices: [],
    faces: [],
    normals: []
  };
}

function addVertex(mesh, position) {
  mesh.vertices.push(position);
  return mesh.vertices.length - 1;
}

function addFace(mesh, a, b, c, material) {
  mesh.faces.push({ a, b, c, material });
}

function addLathe(mesh, profile, segments, material) {
  const rings = profile.map(([radius, z]) => {
    const indices = [];
    for (let segment = 0; segment < segments; segment += 1) {
      const angle = (segment / segments) * Math.PI * 2;
      indices.push(addVertex(mesh, [
        Math.cos(angle) * radius,
        Math.sin(angle) * radius,
        z
      ]));
    }
    return indices;
  });

  for (let ring = 0; ring < rings.length - 1; ring += 1) {
    for (let segment = 0; segment < segments; segment += 1) {
      const next = (segment + 1) % segments;
      const a = rings[ring][segment];
      const b = rings[ring + 1][segment];
      const c = rings[ring + 1][next];
      const d = rings[ring][next];
      addFace(mesh, a, b, c, material);
      addFace(mesh, a, c, d, material);
    }
  }
}

function cylinderBasis(axis) {
  const direction = normalize(axis);
  const helper = Math.abs(direction[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = normalize(cross(direction, helper));
  const v = normalize(cross(direction, u));
  return { direction, u, v };
}

function addCylinder(mesh, start, end, radius, segments, material) {
  const axis = subtract(end, start);
  const { u, v } = cylinderBasis(axis);
  const startRing = [];
  const endRing = [];

  for (let segment = 0; segment < segments; segment += 1) {
    const angle = (segment / segments) * Math.PI * 2;
    const radial = add(
      multiply(u, Math.cos(angle) * radius),
      multiply(v, Math.sin(angle) * radius)
    );
    startRing.push(addVertex(mesh, add(start, radial)));
    endRing.push(addVertex(mesh, add(end, radial)));
  }

  const startCenter = addVertex(mesh, start);
  const endCenter = addVertex(mesh, end);
  for (let segment = 0; segment < segments; segment += 1) {
    const next = (segment + 1) % segments;
    addFace(mesh, startRing[segment], endRing[segment], endRing[next], material);
    addFace(mesh, startRing[segment], endRing[next], startRing[next], material);
    addFace(mesh, startCenter, startRing[next], startRing[segment], material);
    addFace(mesh, endCenter, endRing[segment], endRing[next], material);
  }
}

function addTorus(mesh, center, majorRadius, minorRadius, majorSegments, minorSegments, material) {
  const rings = [];
  for (let major = 0; major < majorSegments; major += 1) {
    const majorAngle = (major / majorSegments) * Math.PI * 2;
    const majorCos = Math.cos(majorAngle);
    const majorSin = Math.sin(majorAngle);
    const ring = [];
    for (let minor = 0; minor < minorSegments; minor += 1) {
      const minorAngle = (minor / minorSegments) * Math.PI * 2;
      const radial = majorRadius + minorRadius * Math.cos(minorAngle);
      ring.push(addVertex(mesh, [
        center[0] + radial * majorCos,
        center[1] + radial * majorSin,
        center[2] + minorRadius * Math.sin(minorAngle)
      ]));
    }
    rings.push(ring);
  }

  for (let major = 0; major < majorSegments; major += 1) {
    const nextMajor = (major + 1) % majorSegments;
    for (let minor = 0; minor < minorSegments; minor += 1) {
      const nextMinor = (minor + 1) % minorSegments;
      const a = rings[major][minor];
      const b = rings[nextMajor][minor];
      const c = rings[nextMajor][nextMinor];
      const d = rings[major][nextMinor];
      addFace(mesh, a, b, c, material);
      addFace(mesh, a, c, d, material);
    }
  }
}

function finalizeNormals(mesh) {
  const accumulated = mesh.vertices.map(() => [0, 0, 0]);
  for (const face of mesh.faces) {
    const a = mesh.vertices[face.a];
    const b = mesh.vertices[face.b];
    const c = mesh.vertices[face.c];
    const normal = cross(subtract(b, a), subtract(c, a));
    accumulated[face.a] = add(accumulated[face.a], normal);
    accumulated[face.b] = add(accumulated[face.b], normal);
    accumulated[face.c] = add(accumulated[face.c], normal);
  }
  mesh.normals = accumulated.map((normal) => normalize(normal));
  return mesh;
}

function buildPlanarRoundProp(parameters = {}) {
  const options = { ...DEFAULT_PARAMETERS, ...parameters };
  const mesh = createMesh();
  const radius = options.caseRadius;
  const depth = options.caseHalfDepth;
  const bodyProfile = [
    [0, depth * 1.02],
    [radius * 0.67, depth * 1.02],
    [radius * 0.79, depth * 0.94],
    [radius * 0.90, depth * 0.72],
    [radius * 0.98, depth * 0.35],
    [radius, depth * 0.08],
    [radius, -depth * 0.08],
    [radius * 0.98, -depth * 0.35],
    [radius * 0.90, -depth * 0.72],
    [radius * 0.79, -depth * 0.94],
    [radius * 0.67, -depth * 1.02],
    [0, -depth * 1.02]
  ];
  addLathe(mesh, bodyProfile, 128, 'body');

  addTorus(mesh, [0, 0, depth * 0.79], radius * 0.88, radius * 0.036, 112, 14, 'rim');
  addTorus(mesh, [0, 0, -depth * 0.79], radius * 0.88, radius * 0.036, 112, 14, 'rim');

  const connectorBottom = radius * 0.91;
  const crownBottom = radius * 1.04;
  const crownTop = crownBottom + options.crownHeight;
  addCylinder(mesh, [0, connectorBottom, 0], [0, crownBottom + 0.02, 0], radius * 0.072, 48, 'crown');
  addCylinder(
    mesh,
    [0, crownBottom, 0],
    [0, crownTop, 0],
    options.crownRadius,
    64,
    'crown'
  );

  const bowCenterY = crownTop + options.bowMajorRadius + options.bowMinorRadius * 0.52;
  addTorus(
    mesh,
    [0, bowCenterY, 0],
    options.bowMajorRadius,
    options.bowMinorRadius,
    96,
    18,
    'bow'
  );

  return {
    mesh: finalizeNormals(mesh),
    parameters: options,
    bounds: meshBounds(mesh)
  };
}

function meshBounds(mesh) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const vertex of mesh.vertices) {
    for (let axis = 0; axis < 3; axis += 1) {
      minimum[axis] = Math.min(minimum[axis], vertex[axis]);
      maximum[axis] = Math.max(maximum[axis], vertex[axis]);
    }
  }
  return { minimum, maximum };
}

function cameraForView(view) {
  const definition = VIEW_DEFINITIONS[view];
  if (!definition) throw new Error(`Unsupported prop view: ${view}`);
  const forward = normalize(definition.forward);
  const up = normalize(definition.up);
  const right = normalize(cross(forward, up));
  return {
    eye: definition.eye,
    forward,
    right,
    up,
    outward: multiply(forward, -1)
  };
}

function transformVertex(position, normal, camera) {
  const relative = subtract(position, camera.eye);
  return {
    camera: [
      dot(relative, camera.right),
      dot(relative, camera.up),
      dot(relative, camera.forward)
    ],
    normal: normalize([
      dot(normal, camera.right),
      dot(normal, camera.up),
      dot(normal, camera.outward)
    ])
  };
}

function projectMesh(mesh, camera, width, height, verticalFill) {
  const transformed = mesh.vertices.map((position, index) => (
    transformVertex(position, mesh.normals[index], camera)
  ));
  let minimumY = Infinity;
  let maximumY = -Infinity;
  for (const vertex of transformed) {
    minimumY = Math.min(minimumY, vertex.camera[1]);
    maximumY = Math.max(maximumY, vertex.camera[1]);
  }
  const verticalRange = Math.max(1e-6, maximumY - minimumY);
  const scale = (height * verticalFill) / verticalRange;
  const centerY = (minimumY + maximumY) / 2;
  const projected = transformed.map((vertex) => ({
    x: width / 2 + vertex.camera[0] * scale,
    y: height / 2 - (vertex.camera[1] - centerY) * scale,
    z: vertex.camera[2],
    normal: vertex.normal
  }));
  return { projected, scale, centerY };
}

function rasterize(mesh, view, options) {
  const width = options.imageWidth;
  const height = options.imageHeight;
  const camera = cameraForView(view);
  const { projected, scale, centerY } = projectMesh(
    mesh,
    camera,
    width,
    height,
    options.verticalFill
  );
  const pixels = width * height;
  const depth = new Float32Array(pixels);
  depth.fill(Infinity);
  const normalX = new Float32Array(pixels);
  const normalY = new Float32Array(pixels);
  const normalZ = new Float32Array(pixels);
  const material = new Array(pixels).fill('');
  const worldX = new Float32Array(pixels);
  const worldY = new Float32Array(pixels);
  const worldZ = new Float32Array(pixels);
  const mask = new Uint8Array(pixels);

  for (const face of mesh.faces) {
    const a = projected[face.a];
    const b = projected[face.b];
    const c = projected[face.c];
    const denominator = ((b.y - c.y) * (a.x - c.x)) + ((c.x - b.x) * (a.y - c.y));
    if (Math.abs(denominator) < 1e-8) continue;

    const minimumX = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x)));
    const maximumX = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
    const minimumY = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)));
    const maximumY = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
    const worldA = mesh.vertices[face.a];
    const worldB = mesh.vertices[face.b];
    const worldC = mesh.vertices[face.c];

    for (let y = minimumY; y <= maximumY; y += 1) {
      for (let x = minimumX; x <= maximumX; x += 1) {
        const sampleX = x + 0.5;
        const sampleY = y + 0.5;
        const weightA = (((b.y - c.y) * (sampleX - c.x)) + ((c.x - b.x) * (sampleY - c.y))) / denominator;
        const weightB = (((c.y - a.y) * (sampleX - c.x)) + ((a.x - c.x) * (sampleY - c.y))) / denominator;
        const weightC = 1 - weightA - weightB;
        if (weightA < -1e-5 || weightB < -1e-5 || weightC < -1e-5) continue;

        const pixelDepth = weightA * a.z + weightB * b.z + weightC * c.z;
        const index = y * width + x;
        if (pixelDepth >= depth[index]) continue;

        depth[index] = pixelDepth;
        const interpolatedNormal = normalize([
          weightA * a.normal[0] + weightB * b.normal[0] + weightC * c.normal[0],
          weightA * a.normal[1] + weightB * b.normal[1] + weightC * c.normal[1],
          weightA * a.normal[2] + weightB * b.normal[2] + weightC * c.normal[2]
        ]);
        normalX[index] = interpolatedNormal[0];
        normalY[index] = interpolatedNormal[1];
        normalZ[index] = interpolatedNormal[2];
        worldX[index] = weightA * worldA[0] + weightB * worldB[0] + weightC * worldC[0];
        worldY[index] = weightA * worldA[1] + weightB * worldB[1] + weightC * worldC[1];
        worldZ[index] = weightA * worldA[2] + weightB * worldB[2] + weightC * worldC[2];
        material[index] = face.material;
        mask[index] = 255;
      }
    }
  }

  return {
    width,
    height,
    view,
    camera,
    scale,
    centerY,
    depth,
    normalX,
    normalY,
    normalZ,
    worldX,
    worldY,
    worldZ,
    material,
    mask
  };
}

function writeBgra(buffer, index, red, green, blue, alpha = 255) {
  const offset = index * 4;
  buffer[offset] = Math.round(clamp(blue, 0, 255));
  buffer[offset + 1] = Math.round(clamp(green, 0, 255));
  buffer[offset + 2] = Math.round(clamp(red, 0, 255));
  buffer[offset + 3] = Math.round(clamp(alpha, 0, 255));
}

function sampleTexture(texture, u, v) {
  if (!texture?.data || !texture.width || !texture.height) return [0.5, 0.5, 0.5];
  const wrappedU = ((u % 1) + 1) % 1;
  const wrappedV = ((v % 1) + 1) % 1;
  const x = Math.min(texture.width - 1, Math.floor(wrappedU * texture.width));
  const y = Math.min(texture.height - 1, Math.floor(wrappedV * texture.height));
  const offset = (y * texture.width + x) * 4;
  return [
    texture.data[offset + 2] / 255,
    texture.data[offset + 1] / 255,
    texture.data[offset] / 255
  ];
}

function hashNoise(x, y, z) {
  const value = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return value - Math.floor(value);
}

function valueNoise2d(x, y, salt, cellSize) {
  const scaledX = x / cellSize;
  const scaledY = y / cellSize;
  const cellX = Math.floor(scaledX);
  const cellY = Math.floor(scaledY);
  const localX = scaledX - cellX;
  const localY = scaledY - cellY;
  const blendX = smoothstep(0, 1, localX);
  const blendY = smoothstep(0, 1, localY);
  const top = hashNoise(cellX, cellY, salt) * (1 - blendX)
    + hashNoise(cellX + 1, cellY, salt) * blendX;
  const bottom = hashNoise(cellX, cellY + 1, salt) * (1 - blendX)
    + hashNoise(cellX + 1, cellY + 1, salt) * blendX;
  return top * (1 - blendY) + bottom * blendY;
}

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeScratchMap(raster) {
  const { width, height } = raster;
  const scratches = new Float32Array(width * height);
  let minimumX = width;
  let maximumX = -1;
  let minimumY = height;
  let maximumY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!raster.mask[index] || raster.material[index] !== 'body') continue;
      minimumX = Math.min(minimumX, x);
      maximumX = Math.max(maximumX, x);
      minimumY = Math.min(minimumY, y);
      maximumY = Math.max(maximumY, y);
    }
  }
  if (maximumX < minimumX || maximumY < minimumY) return scratches;

  const random = createRandom(
    raster.view === 'front' ? 2026071902 : raster.view === 'side' ? 2026071903 : 2026071904
  );
  const scratchCount = raster.view === 'side' ? 12 : 28;
  for (let scratch = 0; scratch < scratchCount; scratch += 1) {
    const startX = minimumX + random() * (maximumX - minimumX);
    const startY = minimumY + random() * (maximumY - minimumY);
    const angle = -1.1 + random() * 2.2;
    const scratchLength = 4 + random() * (raster.view === 'side' ? 14 : 24);
    const intensity = 0.018 + random() * 0.035;
    const steps = Math.max(2, Math.ceil(scratchLength * 1.5));
    for (let step = 0; step <= steps; step += 1) {
      const distance = scratchLength * (step / steps);
      const x = Math.round(startX + Math.cos(angle) * distance);
      const y = Math.round(startY + Math.sin(angle) * distance);
      if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1) continue;
      const index = y * width + x;
      if (!raster.mask[index] || raster.material[index] !== 'body') continue;
      scratches[index] = Math.max(scratches[index], intensity);
      const highlightIndex = (y + 1) * width + x;
      if (raster.mask[highlightIndex] && raster.material[highlightIndex] === 'body') {
        scratches[highlightIndex] = Math.min(scratches[highlightIndex], -intensity * 0.35);
      }
    }
  }
  return scratches;
}

function boxBlur(values, width, height, radius) {
  const horizontal = new Float32Array(values.length);
  const output = new Float32Array(values.length);
  for (let y = 0; y < height; y += 1) {
    let sum = 0;
    for (let x = -radius; x <= radius; x += 1) {
      const sourceX = Math.max(0, Math.min(width - 1, x));
      sum += values[y * width + sourceX];
    }
    for (let x = 0; x < width; x += 1) {
      horizontal[y * width + x] = sum / (radius * 2 + 1);
      const removeX = Math.max(0, Math.min(width - 1, x - radius));
      const addX = Math.max(0, Math.min(width - 1, x + radius + 1));
      sum += values[y * width + addX] - values[y * width + removeX];
    }
  }
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let y = -radius; y <= radius; y += 1) {
      const sourceY = Math.max(0, Math.min(height - 1, y));
      sum += horizontal[sourceY * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      output[y * width + x] = sum / (radius * 2 + 1);
      const removeY = Math.max(0, Math.min(height - 1, y - radius));
      const addY = Math.max(0, Math.min(height - 1, y + radius + 1));
      sum += horizontal[addY * width + x] - horizontal[removeY * width + x];
    }
  }
  return output;
}

function makeBeauty(raster, transparent = false, textureMaps = null) {
  const { width, height } = raster;
  const output = Buffer.alloc(width * height * 4);
  const shadowSource = Float32Array.from(raster.mask, (value) => value / 255);
  const shadow = boxBlur(shadowSource, width, height, 13);
  const scratches = makeScratchMap(raster);
  const key = normalize([-0.48, 0.62, 0.62]);
  const fill = normalize([0.58, 0.15, 0.80]);
  const viewVector = [0, 0, 1];

  for (let y = 0; y < height; y += 1) {
    const vertical = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (!raster.mask[index]) {
        const shiftedX = Math.max(0, Math.min(width - 1, x - 11));
        const shiftedY = Math.max(0, Math.min(height - 1, y - 15));
        const shadowAmount = shadow[shiftedY * width + shiftedX] * 0.27;
        const base = 151 + vertical * 9;
        const grain = (hashNoise(x, y, 17) - 0.5) * 1.6;
        writeBgra(
          output,
          index,
          base + 6 + grain - shadowAmount * 44,
          base + 2 + grain - shadowAmount * 42,
          base + grain - shadowAmount * 39,
          transparent ? 0 : 255
        );
        continue;
      }

      const definition = MATERIALS[raster.material[index]] || MATERIALS.body;
      const textureScale = raster.view === 'side' ? 2.15 : 1.65;
      const textureU = (x / width) * textureScale + (raster.view === 'back' ? 0.31 : 0.07);
      const textureV = (y / height) * textureScale + (raster.view === 'side' ? 0.19 : 0.03);
      const colorTexture = sampleTexture(textureMaps?.color, textureU, textureV);
      const roughnessTexture = sampleTexture(textureMaps?.roughness, textureU, textureV);
      const normalTexture = sampleTexture(textureMaps?.normal, textureU, textureV);
      const colorLuminance = (
        colorTexture[0] * 0.2126
        + colorTexture[1] * 0.7152
        + colorTexture[2] * 0.0722
      );
      const roughnessLuminance = (
        roughnessTexture[0] * 0.2126
        + roughnessTexture[1] * 0.7152
        + roughnessTexture[2] * 0.0722
      );
      let normal = normalize([
        raster.normalX[index],
        raster.normalY[index],
        raster.normalZ[index]
      ]);
      if (textureMaps?.normal) {
        const tangentNormal = [
          normalTexture[0] * 2 - 1,
          -(normalTexture[1] * 2 - 1),
          normalTexture[2] * 2 - 1
        ];
        normal = normalize([
          normal[0] + tangentNormal[0] * 0.16,
          normal[1] + tangentNormal[1] * 0.16,
          normal[2] * (0.90 + tangentNormal[2] * 0.10)
        ]);
      }
      const keyLight = Math.max(0, dot(normal, key));
      const fillLight = Math.max(0, dot(normal, fill));
      const halfVector = normalize(add(key, viewVector));
      const effectiveRoughness = clamp(
        definition.roughness * 0.58 + roughnessLuminance * 0.42,
        0.18,
        0.82
      );
      const specular = Math.pow(
        Math.max(0, dot(normal, halfVector)),
        24 + effectiveRoughness * 42
      );
      const grazing = Math.pow(1 - Math.max(0, normal[2]), 2.2);
      const worldTextureU = raster.worldX[index] + raster.worldZ[index] * 0.71;
      const worldTextureV = raster.worldY[index] - raster.worldZ[index] * 0.37;
      const coarsePatina = valueNoise2d(worldTextureU, worldTextureV, 71, 0.34);
      const mediumPatina = valueNoise2d(worldTextureU, worldTextureV, 89, 0.13);
      const fineNoise = hashNoise(
        Math.floor((raster.worldX[index] + 2) * 96),
        Math.floor((raster.worldY[index] + 2) * 96),
        Math.floor((raster.worldZ[index] + 2) * 96)
      ) - 0.5;
      const patinaField = coarsePatina * 0.58 + mediumPatina * 0.42 + fineNoise * 0.035;
      const oxidation = smoothstep(0.66, 0.86, patinaField);
      const illumination = 0.28 + keyLight * 0.62 + fillLight * 0.19;
      const warmSpecular = specular * (0.58 + definition.metalness * 0.30);
      const edgeLift = grazing * 0.18;
      const scratch = scratches[index];
      const textureBrightness = clamp(0.82 + colorLuminance * 0.34, 0.84, 1.16);
      const red = (
        definition.color[0] * textureBrightness * illumination * (1 - oxidation * 0.13)
        + warmSpecular * 1.00
        + edgeLift * 0.76
        + fineNoise * 0.018
        - scratch
      ) * 255;
      const green = (
        definition.color[1] * textureBrightness * illumination * (1 - oxidation * 0.18)
        + warmSpecular * 0.75
        + edgeLift * 0.58
        + fineNoise * 0.013
        - scratch * 0.82
      ) * 255;
      const blue = (
        definition.color[2] * textureBrightness * illumination * (1 - oxidation * 0.24)
        + warmSpecular * 0.38
        + edgeLift * 0.29
        + fineNoise * 0.008
        - scratch * 0.54
      ) * 255;
      writeBgra(output, index, red, green, blue, 255);
    }
  }
  return output;
}

function makeDepth(raster) {
  const output = Buffer.alloc(raster.width * raster.height * 4);
  let minimum = Infinity;
  let maximum = -Infinity;
  for (let index = 0; index < raster.depth.length; index += 1) {
    if (!raster.mask[index]) continue;
    minimum = Math.min(minimum, raster.depth[index]);
    maximum = Math.max(maximum, raster.depth[index]);
  }
  const range = Math.max(1e-6, maximum - minimum);
  for (let index = 0; index < raster.depth.length; index += 1) {
    if (!raster.mask[index]) {
      writeBgra(output, index, 0, 0, 0, 255);
      continue;
    }
    const normalized = 1 - ((raster.depth[index] - minimum) / range);
    const value = 28 + normalized * 227;
    writeBgra(output, index, value, value, value, 255);
  }
  return { buffer: output, minimum, maximum };
}

function makeNormal(raster) {
  const output = Buffer.alloc(raster.width * raster.height * 4);
  for (let index = 0; index < raster.depth.length; index += 1) {
    if (!raster.mask[index]) {
      writeBgra(output, index, 128, 128, 255, 255);
      continue;
    }
    writeBgra(
      output,
      index,
      (raster.normalX[index] * 0.5 + 0.5) * 255,
      (1 - (raster.normalY[index] * 0.5 + 0.5)) * 255,
      (raster.normalZ[index] * 0.5 + 0.5) * 255,
      255
    );
  }
  return output;
}

function makeMask(raster) {
  const output = Buffer.alloc(raster.width * raster.height * 4);
  for (let index = 0; index < raster.mask.length; index += 1) {
    const value = raster.mask[index];
    writeBgra(output, index, value, value, value, 255);
  }
  return output;
}

function makeCanny(raster) {
  const { width, height } = raster;
  const edges = new Uint8Array(width * height);
  const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      if (!raster.mask[index]) continue;
      let boundary = false;
      let normalJump = 0;
      let depthJump = 0;
      for (const [offsetX, offsetY] of offsets) {
        const neighbor = (y + offsetY) * width + (x + offsetX);
        if (!raster.mask[neighbor]) {
          boundary = true;
          break;
        }
        normalJump = Math.max(
          normalJump,
          Math.abs(raster.normalX[index] - raster.normalX[neighbor])
          + Math.abs(raster.normalY[index] - raster.normalY[neighbor])
          + Math.abs(raster.normalZ[index] - raster.normalZ[neighbor])
        );
        depthJump = Math.max(depthJump, Math.abs(raster.depth[index] - raster.depth[neighbor]));
      }
      if (boundary || normalJump > 0.24 || depthJump > 0.045) edges[index] = 255;
    }
  }

  const dilated = new Uint8Array(edges.length);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x;
      let value = edges[index];
      if (!value) {
        for (let offsetY = -1; offsetY <= 1 && !value; offsetY += 1) {
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            if (edges[(y + offsetY) * width + (x + offsetX)]) {
              value = 255;
              break;
            }
          }
        }
      }
      dilated[index] = value;
    }
  }

  const output = Buffer.alloc(width * height * 4);
  for (let index = 0; index < dilated.length; index += 1) {
    writeBgra(output, index, dilated[index], dilated[index], dilated[index], 255);
  }
  return output;
}

function renderPlanarRoundView(model, view, parameters = {}) {
  const options = { ...DEFAULT_PARAMETERS, ...model.parameters, ...parameters };
  const raster = rasterize(model.mesh, view, options);
  const depth = makeDepth(raster);
  return {
    view,
    width: raster.width,
    height: raster.height,
    beauty: makeBeauty(raster, false, parameters.textureMaps),
    beautyTransparent: makeBeauty(raster, true, parameters.textureMaps),
    depth: depth.buffer,
    normal: makeNormal(raster),
    canny: makeCanny(raster),
    mask: makeMask(raster),
    metrics: {
      occupiedPixels: raster.mask.reduce((sum, value) => sum + (value ? 1 : 0), 0),
      depthMinimum: depth.minimum,
      depthMaximum: depth.maximum,
      scale: raster.scale
    }
  };
}

function renderPlanarRoundViews(model, parameters = {}) {
  return Object.fromEntries(
    Object.keys(VIEW_DEFINITIONS).map((view) => [
      view,
      renderPlanarRoundView(model, view, parameters)
    ])
  );
}

function exportObj(mesh, objectName = 'prop_planar_round_v1') {
  const lines = [
    '# Desktop Agent prop-only parameterized geometry',
    `o ${objectName}`
  ];
  for (const vertex of mesh.vertices) {
    lines.push(`v ${vertex[0].toFixed(7)} ${vertex[1].toFixed(7)} ${vertex[2].toFixed(7)}`);
  }
  for (const normal of mesh.normals) {
    lines.push(`vn ${normal[0].toFixed(7)} ${normal[1].toFixed(7)} ${normal[2].toFixed(7)}`);
  }
  let currentMaterial = '';
  for (const face of mesh.faces) {
    if (face.material !== currentMaterial) {
      currentMaterial = face.material;
      lines.push(`usemtl ${currentMaterial}`);
    }
    const a = face.a + 1;
    const b = face.b + 1;
    const c = face.c + 1;
    lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }
  return `${lines.join('\n')}\n`;
}

module.exports = {
  DEFAULT_PARAMETERS,
  MATERIALS,
  VIEW_DEFINITIONS,
  buildPlanarRoundProp,
  exportObj,
  meshBounds,
  renderPlanarRoundView,
  renderPlanarRoundViews
};

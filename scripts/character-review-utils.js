const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { nativeImage, safeStorage } = require('electron');
const { CHARACTER_STAGE_THRESHOLD, STAGE_METRICS } = require('../src/agent/character-stage-quality');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function readPngAsset(filePath, label) {
  const resolved = path.resolve(filePath);
  if (path.extname(resolved).toLowerCase() !== '.png') {
    throw new Error(`${label} must be a PNG file: ${resolved}`);
  }
  const bytes = await fs.readFile(resolved);
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error(`${label} does not contain a valid PNG signature: ${resolved}`);
  }
  const image = nativeImage.createFromPath(resolved);
  if (image.isEmpty()) throw new Error(`${label} cannot be decoded by Electron: ${resolved}`);
  return {
    path: resolved,
    bytes,
    image,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex')
  };
}

async function loadCriticSettings(userDataPath) {
  const settingsPath = path.join(userDataPath, 'settings.json');
  const saved = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
  const criticProfileId = saved.agentBindings?.critic;
  const profile = saved.apiProfiles?.find((item) => item.id === criticProfileId);
  if (!profile) throw new Error('No critic API profile is bound in settings.');
  if (!profile.encryptedApiKey) throw new Error('The bound critic profile has no encrypted API key.');
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Electron safeStorage is unavailable; refusing to read the critic API key insecurely.');
  }
  return {
    ...profile,
    // Character quality gates are deterministic audits, not creative calls.
    temperature: 0,
    apiKey: safeStorage.decryptString(Buffer.from(profile.encryptedApiKey, 'base64'))
  };
}

function scanRgba(image) {
  const size = image.getSize();
  const bitmap = image.toBitmap();
  const checker = Buffer.alloc(bitmap.length);
  const alphaMask = Buffer.alloc(bitmap.length);
  let alphaMin = 255;
  let alphaMax = 0;
  let transparentPixels = 0;
  let semiTransparentPixels = 0;
  let opaquePixels = 0;
  let minX = size.width;
  let minY = size.height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < size.height; y += 1) {
    for (let x = 0; x < size.width; x += 1) {
      const offset = (y * size.width + x) * 4;
      const alpha = bitmap[offset + 3];
      alphaMin = Math.min(alphaMin, alpha);
      alphaMax = Math.max(alphaMax, alpha);
      if (alpha === 0) transparentPixels += 1;
      else {
        if (alpha === 255) opaquePixels += 1;
        else semiTransparentPixels += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }

      const checkerValue = ((Math.floor(x / 24) + Math.floor(y / 24)) % 2) === 0 ? 224 : 176;
      const factor = alpha / 255;
      checker[offset] = Math.round(bitmap[offset] * factor + checkerValue * (1 - factor));
      checker[offset + 1] = Math.round(bitmap[offset + 1] * factor + checkerValue * (1 - factor));
      checker[offset + 2] = Math.round(bitmap[offset + 2] * factor + checkerValue * (1 - factor));
      checker[offset + 3] = 255;
      alphaMask[offset] = alpha;
      alphaMask[offset + 1] = alpha;
      alphaMask[offset + 2] = alpha;
      alphaMask[offset + 3] = 255;
    }
  }

  const totalPixels = size.width * size.height;
  const foregroundBoundingBox = maxX >= 0 ? [minX, minY, maxX, maxY] : [];
  const touchesCanvasEdge = foregroundBoundingBox.length === 4 && (
    minX === 0 || minY === 0 || maxX === size.width - 1 || maxY === size.height - 1
  );
  return {
    checkerboard: nativeImage.createFromBitmap(checker, size),
    alphaMask: nativeImage.createFromBitmap(alphaMask, size),
    verification: {
      width: size.width,
      height: size.height,
      alphaMin,
      alphaMax,
      fullyTransparentRatio: transparentPixels / totalPixels,
      semiTransparentRatio: semiTransparentPixels / totalPixels,
      fullyOpaqueRatio: opaquePixels / totalPixels,
      foregroundRatio: (opaquePixels + semiTransparentPixels) / totalPixels,
      foregroundBoundingBox,
      touchesCanvasEdge,
      verifiedBy: 'runtime_local_rgba_pixel_scan_before_critic_submission'
    }
  };
}

function transparencyMetric(verification) {
  const hasRealAlpha = verification.alphaMin === 0
    && verification.alphaMax === 255
    && verification.fullyTransparentRatio >= 0.2
    && verification.foregroundRatio >= 0.02
    && verification.foregroundBoundingBox.length === 4
    && !verification.touchesCanvasEdge;
  let score = 0;
  if (hasRealAlpha) {
    score = verification.semiTransparentRatio <= 0.03
      ? 93
      : verification.semiTransparentRatio <= 0.08 ? 88 : 84;
  }
  return {
    key: 'transparent_background_quality',
    score,
    evidence: [
      `本地RGBA扫描：alpha=${verification.alphaMin}-${verification.alphaMax}`,
      `全透明=${verification.fullyTransparentRatio.toFixed(6)}，半透明=${verification.semiTransparentRatio.toFixed(6)}`,
      `前景框=${JSON.stringify(verification.foregroundBoundingBox)}，触边=${verification.touchesCanvasEdge}`
    ]
  };
}

function horizontalStrip(images, height, separatorWidth = 4) {
  if (!images.length) throw new Error('At least one image is required for an evidence strip.');
  const resized = images.map((image) => image.resize({ height, quality: 'best' }));
  const sizes = resized.map((image) => image.getSize());
  const width = sizes.reduce((sum, size) => sum + size.width, 0) + separatorWidth * (images.length - 1);
  const output = Buffer.alloc(width * height * 4, 255);
  let xOffset = 0;
  resized.forEach((image, index) => {
    const size = sizes[index];
    const bitmap = image.toBitmap();
    for (let y = 0; y < height; y += 1) {
      bitmap.copy(
        output,
        (y * width + xOffset) * 4,
        y * size.width * 4,
        (y + 1) * size.width * 4
      );
    }
    xOffset += size.width + (index < resized.length - 1 ? separatorWidth : 0);
  });
  return nativeImage.createFromBitmap(output, { width, height });
}

function cropToForeground(image, verification, padding = 16) {
  const size = image.getSize();
  const box = verification?.foregroundBoundingBox;
  if (!Array.isArray(box) || box.length !== 4) {
    throw new Error('A verified foreground bounding box is required for normalized comparison evidence.');
  }
  const x = Math.max(0, box[0] - padding);
  const y = Math.max(0, box[1] - padding);
  const right = Math.min(size.width - 1, box[2] + padding);
  const bottom = Math.min(size.height - 1, box[3] + padding);
  return image.crop({ x, y, width: right - x + 1, height: bottom - y + 1 });
}

function cropHeadAndCollar(image, verification, subjectFraction = 0.27) {
  const size = image.getSize();
  const box = verification?.foregroundBoundingBox;
  if (!Array.isArray(box) || box.length !== 4) {
    throw new Error('A verified foreground bounding box is required for head-detail evidence.');
  }
  const subjectHeight = box[3] - box[1] + 1;
  const side = Math.max(64, Math.round(subjectHeight * subjectFraction));
  const centerX = Math.round((box[0] + box[2]) / 2);
  const x = Math.max(0, Math.min(size.width - side, centerX - Math.round(side / 2)));
  const y = Math.max(0, Math.min(size.height - side, box[1] - Math.round(subjectHeight * 0.02)));
  return image.crop({ x, y, width: Math.min(side, size.width), height: Math.min(side, size.height) });
}

function measureOuterCoatHem(image, verification) {
  const size = image.getSize();
  const bitmap = image.toBitmap();
  const box = verification?.foregroundBoundingBox;
  if (!Array.isArray(box) || box.length !== 4) {
    throw new Error('A verified foreground bounding box is required for coat-hem measurement.');
  }
  const subjectHeight = box[3] - box[1] + 1;
  const spans = new Array(size.height).fill(0);
  for (let y = box[1]; y <= box[3]; y += 1) {
    let minX = size.width;
    let maxX = -1;
    for (let x = box[0]; x <= box[2]; x += 1) {
      const alpha = bitmap[(y * size.width + x) * 4 + 3];
      if (alpha >= 128) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
    }
    spans[y] = maxX >= minX ? maxX - minX + 1 : 0;
  }
  const average = (start, end) => {
    let total = 0;
    let count = 0;
    for (let y = Math.max(box[1], start); y <= Math.min(box[3], end); y += 1) {
      if (spans[y] > 0) {
        total += spans[y];
        count += 1;
      }
    }
    return count ? total / count : 0;
  };
  const searchStart = Math.round(box[1] + subjectHeight * 0.5);
  const searchEnd = Math.round(box[1] + subjectHeight * 0.76);
  let best = { y: searchStart, score: Number.NEGATIVE_INFINITY, before: 0, after: 0 };
  for (let y = searchStart; y <= searchEnd; y += 1) {
    const before = average(y - 9, y - 3);
    const after = average(y + 3, y + 9);
    const score = before - after;
    if (score > best.score) best = { y, score, before, after };
  }
  return {
    y: best.y,
    normalizedY: (best.y - box[1]) / Math.max(1, box[3] - box[1]),
    spanDropPixels: best.score,
    spanBefore: best.before,
    spanAfter: best.after,
    method: 'alpha_outer_silhouette_max_span_drop_between_0.50_and_0.76_subject_height'
  };
}

function verticalStack(images, separatorHeight = 4) {
  if (!images.length) throw new Error('At least one image row is required.');
  const sizes = images.map((image) => image.getSize());
  const width = Math.max(...sizes.map((size) => size.width));
  const height = sizes.reduce((sum, size) => sum + size.height, 0)
    + separatorHeight * (images.length - 1);
  const output = Buffer.alloc(width * height * 4, 255);
  let yOffset = 0;
  images.forEach((image, index) => {
    const size = sizes[index];
    const bitmap = image.toBitmap();
    const xOffset = Math.floor((width - size.width) / 2);
    for (let y = 0; y < size.height; y += 1) {
      bitmap.copy(
        output,
        ((yOffset + y) * width + xOffset) * 4,
        y * size.width * 4,
        (y + 1) * size.width * 4
      );
    }
    yOffset += size.height + (index < images.length - 1 ? separatorHeight : 0);
  });
  return nativeImage.createFromBitmap(output, { width, height });
}

function imageDataUrl(image, maxWidth = 900, jpegQuality = 86) {
  const current = image.getSize();
  const transport = current.width > maxWidth
    ? image.resize({ width: maxWidth, quality: 'best' })
    : image;
  return `data:image/jpeg;base64,${transport.toJPEG(jpegQuality).toString('base64')}`;
}

function gateAccepted(result, expectedStage) {
  const required = STAGE_METRICS[expectedStage] || [];
  const requiredDeclared = new Set(Array.isArray(result?.requiredMetrics) ? result.requiredMetrics : []);
  const byKey = new Map((Array.isArray(result?.metrics) ? result.metrics : []).map((metric) => [metric.key, metric]));
  return result?.stage === expectedStage
    && result?.passed === true
    && Number(result?.threshold) >= CHARACTER_STAGE_THRESHOLD
    && Number(result?.stageScore) >= CHARACTER_STAGE_THRESHOLD
    && Array.isArray(result?.missingMetrics)
    && result.missingMetrics.length === 0
    && Array.isArray(result?.hardFailures)
    && result.hardFailures.length === 0
    && required.every((key) => requiredDeclared.has(key))
    && required.every((key) => Number(byKey.get(key)?.score) >= CHARACTER_STAGE_THRESHOLD);
}

module.exports = {
  cropHeadAndCollar,
  cropToForeground,
  gateAccepted,
  horizontalStrip,
  imageDataUrl,
  loadCriticSettings,
  measureOuterCoatHem,
  readPngAsset,
  scanRgba,
  transparencyMetric,
  verticalStack
};

const { app, nativeImage } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function scan(filePath) {
  const resolved = path.resolve(filePath);
  const bytes = fs.readFileSync(resolved);
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Input is not a PNG file.');
  const image = nativeImage.createFromPath(resolved);
  if (image.isEmpty()) throw new Error('Electron could not decode the PNG.');
  const size = image.getSize();
  const bitmap = image.toBitmap();
  let alphaMin = 255;
  let alphaMax = 0;
  let transparent = 0;
  let semi = 0;
  let foreground = 0;
  let minX = size.width;
  let minY = size.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < size.height; y += 1) {
    for (let x = 0; x < size.width; x += 1) {
      const alpha = bitmap[(y * size.width + x) * 4 + 3];
      alphaMin = Math.min(alphaMin, alpha);
      alphaMax = Math.max(alphaMax, alpha);
      if (alpha === 0) transparent += 1;
      else {
        foreground += 1;
        if (alpha < 255) semi += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const total = size.width * size.height;
  const box = maxX >= 0 ? [minX, minY, maxX, maxY] : [];
  return {
    path: resolved,
    verification: {
      assetSha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      width: size.width,
      height: size.height,
      alphaMin,
      alphaMax,
      fullyTransparentRatio: transparent / total,
      semiTransparentRatio: semi / total,
      foregroundRatio: foreground / total,
      foregroundBoundingBox: box,
      touchesCanvasEdge: box.length === 4 && (
        minX === 0 || minY === 0 || maxX === size.width - 1 || maxY === size.height - 1
      ),
      verifiedBy: 'electron_nativeimage_local_rgba_pixel_scan'
    }
  };
}

app.whenReady().then(() => {
  if (!process.argv[2]) throw new Error('Usage: electron scripts/check-character-stage3-alpha.js PNG_PATH');
  process.stdout.write(`${JSON.stringify(scan(process.argv[2]))}\n`);
  app.quit();
}).catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  app.exit(1);
});

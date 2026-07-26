const DEFAULT_CHUNK_SIZE = 14_000;

const SCENE_HEADING = /^(?:INT\.?|EXT\.?|INT\.?\/EXT\.?|I\/E\.?|内景|外景|内外景|场景|第.{1,12}场|【场景)[\s：:.-]/i;

function normalizeScript(text) {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

function splitOversizedBlock(block, maxChars) {
  if (block.length <= maxChars) return [block];
  const paragraphs = block.split(/\n{2,}/);
  const parts = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) parts.push(current);
      for (let offset = 0; offset < paragraph.length; offset += maxChars) {
        parts.push(paragraph.slice(offset, offset + maxChars));
      }
      current = '';
      continue;
    }
    if (current && current.length + paragraph.length + 2 > maxChars) {
      parts.push(current);
      current = paragraph;
    } else {
      current = current ? `${current}\n\n${paragraph}` : paragraph;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function sceneBlocks(text) {
  const lines = normalizeScript(text).split('\n');
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (SCENE_HEADING.test(line.trim()) && current.length) {
      blocks.push(current.join('\n').trim());
      current = [];
    }
    current.push(line);
  }
  if (current.length) blocks.push(current.join('\n').trim());
  return blocks.filter(Boolean);
}

function splitScreenplay(text, maxChars = DEFAULT_CHUNK_SIZE) {
  const blocks = sceneBlocks(text).flatMap((block) => splitOversizedBlock(block, maxChars));
  const chunks = [];
  let current = '';
  for (const block of blocks) {
    if (current && current.length + block.length + 2 > maxChars) {
      chunks.push(current);
      current = block;
    } else {
      current = current ? `${current}\n\n${block}` : block;
    }
  }
  if (current) chunks.push(current);
  return chunks.map((chunk, index) => ({ index, text: chunk, characters: chunk.length }));
}

function estimateChunkCount(text, maxChars = DEFAULT_CHUNK_SIZE) {
  return splitScreenplay(text, maxChars).length;
}

module.exports = { DEFAULT_CHUNK_SIZE, estimateChunkCount, normalizeScript, splitScreenplay };


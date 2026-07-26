const fs = require('node:fs/promises');
const path = require('node:path');
const mammoth = require('mammoth');
const { estimateChunkCount, normalizeScript } = require('./chunker');

const MAX_FILE_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_CHARACTERS = 600_000;
const ALLOWED_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.fountain', '.fdx', '.docx']);

function decodeXml(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function fdxToText(xml) {
  return decodeXml(
    xml
      .replace(/<Paragraph[^>]*Type="Scene Heading"[^>]*>/gi, '\n\n')
      .replace(/<Paragraph[^>]*>/gi, '\n')
      .replace(/<\/Paragraph>/gi, '\n')
      .replace(/<Text[^>]*>/gi, '')
      .replace(/<\/Text>/gi, '')
      .replace(/<[^>]+>/g, '')
  );
}

async function extractText(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new Error('暂不支持该格式。请选择 TXT、Markdown、Fountain、FDX 或 DOCX 剧本。');
  }

  const stats = await fs.stat(filePath);
  if (!stats.isFile()) throw new Error('所选路径不是文件。');
  if (stats.size > MAX_FILE_BYTES) throw new Error('剧本文件超过 12 MB，请先拆分后再导入。');

  let text;
  if (extension === '.docx') {
    const result = await mammoth.extractRawText({ path: filePath });
    text = result.value;
  } else {
    const raw = await fs.readFile(filePath, 'utf8');
    text = extension === '.fdx' ? fdxToText(raw) : raw;
  }

  text = normalizeScript(text);
  if (!text) throw new Error('没有从文件中读取到有效文本。');
  if (text.length > MAX_TEXT_CHARACTERS) {
    throw new Error('剧本文本超过 60 万字符，请先拆分后再导入，以控制模型调用成本。');
  }

  return { text, size: stats.size, extension };
}

async function readScriptFile(filePath) {
  const extracted = await extractText(filePath);
  const lines = extracted.text.split('\n').length;
  return {
    ...extracted,
    name: path.basename(filePath),
    title: path.basename(filePath, path.extname(filePath)),
    characters: extracted.text.length,
    lines,
    estimatedChunks: estimateChunkCount(extracted.text),
    preview: extracted.text.slice(0, 1200)
  };
}

module.exports = { ALLOWED_EXTENSIONS, readScriptFile };


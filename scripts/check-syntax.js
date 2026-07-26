'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const roots = ['src', 'scripts'];
const files = [];

function collectJavaScriptFiles(relativePath) {
  const absolutePath = path.join(projectRoot, relativePath);
  if (!fs.existsSync(absolutePath)) return;

  for (const entry of fs.readdirSync(absolutePath, { withFileTypes: true })) {
    const childRelativePath = path.join(relativePath, entry.name);
    if (entry.isDirectory()) {
      collectJavaScriptFiles(childRelativePath);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(childRelativePath);
    }
  }
}

for (const root of roots) {
  collectJavaScriptFiles(root);
}

files.sort();

for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], {
    cwd: projectRoot,
    encoding: 'utf8'
  });

  if (result.status !== 0) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    process.exit(result.status || 1);
  }
}

console.log(`Syntax check passed: ${files.length} JavaScript files.`);

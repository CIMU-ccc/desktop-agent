const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIST_ROOT = path.join(ROOT, 'dist-local');
const PACKAGE_NAME = '剧本Agent-win-x64';
const TARGET_ROOT = path.join(DIST_ROOT, PACKAGE_NAME);
const APP_ROOT = path.join(TARGET_ROOT, 'resources', 'app');
const ELECTRON_ROOT = path.join(ROOT, 'node_modules', 'electron', 'dist');
const APP_DIRECTORIES = Object.freeze(['src', 'backend', 'docs', 'scripts']);
const APP_DOCUMENTS = Object.freeze([
  'README.md',
  'SECURITY.md',
  'LICENSE',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'SUPPORT.md'
]);
const FORBIDDEN_PACKAGE_ROOT_ENTRIES = Object.freeze([
  'workspace',
  'logs',
  'tests',
  'workflows',
  'assets',
  'backups',
  '.git',
  '.env'
]);
const SECRET_PATTERNS = Object.freeze([
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi,
  /\b(?:api[_-]?key|access[_-]?token|secret)\s*[:=]\s*["'][^"'\r\n]{12,}["']/gi
]);

function within(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function sha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(await fs.readFile(filePath));
  return hash.digest('hex');
}

async function copyDirectory(source, destination, { filter } = {}) {
  await fs.cp(source, destination, {
    recursive: true,
    force: true,
    filter: (sourcePath) => filter ? filter(sourcePath, source) : true
  });
}

async function collectFiles(root) {
  const files = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const candidate = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await collectFiles(candidate));
    else if (entry.isFile()) files.push(candidate);
  }
  return files;
}

async function assertApplicationSourcesContainNoSecrets() {
  const candidates = [
    ...APP_DIRECTORIES.map((name) => path.join(ROOT, name)),
    ...APP_DOCUMENTS.map((name) => path.join(ROOT, name)),
    path.join(ROOT, 'package.json')
  ];
  const textExtensions = new Set([
    '.js', '.cjs', '.mjs', '.json', '.html', '.css', '.md', '.txt', '.py', '.toml', '.yaml', '.yml'
  ]);
  for (const candidate of candidates) {
    const stat = await fs.stat(candidate).catch(() => null);
    if (!stat) continue;
    const files = stat.isDirectory() ? await collectFiles(candidate) : [candidate];
    for (const file of files) {
      if (!textExtensions.has(path.extname(file).toLowerCase())) continue;
      const content = await fs.readFile(file, 'utf8');
      for (const pattern of SECRET_PATTERNS) {
        pattern.lastIndex = 0;
        if (pattern.test(content)) {
          throw new Error(`LOCAL_PACKAGE_SECRET_PATTERN_DETECTED: ${path.relative(ROOT, file)}`);
        }
      }
    }
  }
}

async function assertPackageBoundary() {
  const appEntries = new Set(await fs.readdir(APP_ROOT));
  for (const forbidden of FORBIDDEN_PACKAGE_ROOT_ENTRIES) {
    if (appEntries.has(forbidden)) {
      throw new Error(`LOCAL_PACKAGE_FORBIDDEN_ENTRY: resources/app/${forbidden}`);
    }
  }
  const targetEntries = new Set(await fs.readdir(TARGET_ROOT));
  if (targetEntries.has('workspace')) {
    throw new Error('LOCAL_PACKAGE_FORBIDDEN_ENTRY: workspace');
  }
}

async function main() {
  if (!within(TARGET_ROOT, DIST_ROOT)) throw new Error('LOCAL_PACKAGE_TARGET_INVALID');
  const electron = await fs.stat(ELECTRON_ROOT).catch(() => null);
  if (!electron?.isDirectory()) throw new Error('ELECTRON_RUNTIME_NOT_FOUND');
  await assertApplicationSourcesContainNoSecrets();
  await fs.mkdir(DIST_ROOT, { recursive: true });
  await fs.rm(TARGET_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  await copyDirectory(ELECTRON_ROOT, TARGET_ROOT);
  await fs.rm(path.join(TARGET_ROOT, 'resources', 'default_app.asar'), { force: true });
  await fs.mkdir(APP_ROOT, { recursive: true });

  for (const name of APP_DIRECTORIES) {
    await copyDirectory(path.join(ROOT, name), path.join(APP_ROOT, name), {
      filter: (sourcePath) => {
        const segments = path.relative(ROOT, sourcePath).split(path.sep);
        return !segments.includes('__pycache__') && !sourcePath.endsWith('.pyc');
      }
    });
  }
  for (const name of APP_DOCUMENTS) {
    const source = path.join(ROOT, name);
    if (await fs.stat(source).then((stat) => stat.isFile()).catch(() => false)) {
      await fs.copyFile(source, path.join(APP_ROOT, name));
    }
  }

  const packageJson = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  delete packageJson.devDependencies;
  packageJson.scripts = {};
  await fs.writeFile(
    path.join(APP_ROOT, 'package.json'),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    'utf8'
  );

  await copyDirectory(path.join(ROOT, 'node_modules'), path.join(APP_ROOT, 'node_modules'), {
    filter: (sourcePath, sourceRoot) => {
      const relative = path.relative(sourceRoot, sourcePath);
      const top = relative.split(path.sep)[0];
      return !['electron', '.bin', '.cache'].includes(top);
    }
  });

  const originalExecutable = path.join(TARGET_ROOT, 'electron.exe');
  const packagedExecutable = path.join(TARGET_ROOT, '剧本Agent.exe');
  await fs.rename(originalExecutable, packagedExecutable);
  await fs.writeFile(path.join(TARGET_ROOT, '本地安装说明.txt'), [
    '剧本Agent 本地版',
    '',
    '1. 将整个文件夹放在有写入权限的位置，例如 E:\\剧本Agent。',
    '2. 双击“剧本Agent.exe”启动。',
    '3. 软件生成数据保存在程序目录旁的 workspace 文件夹。',
    '4. 不要只移动 exe；必须保留整个文件夹结构。',
    '5. 当前版本不包含商城更新器，也不会创建开机启动项。',
    ''
  ].join('\r\n'), 'utf8');

  const executable = await fs.stat(packagedExecutable);
  const appMain = await fs.stat(path.join(APP_ROOT, 'src', 'main.js'));
  if (!executable.isFile() || executable.size < 10_000_000 || !appMain.isFile()) {
    throw new Error('LOCAL_PACKAGE_VERIFICATION_FAILED');
  }
  await assertPackageBoundary();
  const applicationFiles = await collectFiles(APP_ROOT);
  const manifest = {
    schemaVersion: 1,
    product: packageJson.productName,
    version: packageJson.version,
    platform: 'win32',
    arch: 'x64',
    distribution: 'local-folder',
    builtAt: new Date().toISOString(),
    application: {
      fileCount: applicationFiles.length,
      includedRoots: [...APP_DIRECTORIES, 'node_modules'],
      includedDocuments: [...APP_DOCUMENTS],
      excludedDevelopmentData: [...FORBIDDEN_PACKAGE_ROOT_ENTRIES]
    },
    runtime: {
      electron: 'bundled',
      python: 'system-or-configured',
      pythonRequirements: 'resources/app/backend/requirements.txt',
      networkInstallPerformedByPackage: false,
      gpuWorkers: ['local', 'lan', 'https-cloud'],
      cloudAssetTransferRequiresExplicitConsent: true
    },
    safety: {
      registryWrites: false,
      startupRegistration: false,
      systemService: false,
      marketplaceUpdater: false,
      bundledUserWorkspace: false,
      workspaceBesideExecutable: true,
      unsignedInstallerExecutable: false,
      applicationSecretScanPassed: true
    },
    checksums: {
      executableSha256: await sha256(packagedExecutable),
      mainSha256: await sha256(path.join(APP_ROOT, 'src', 'main.js'))
    }
  };
  await fs.writeFile(
    path.join(TARGET_ROOT, 'package-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8'
  );
  console.log(JSON.stringify({
    ok: true,
    target: TARGET_ROOT,
    executable: packagedExecutable,
    workspace: path.join(TARGET_ROOT, 'workspace')
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

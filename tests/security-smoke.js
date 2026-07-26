const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(fullPath) : [fullPath];
  }).filter((file) => /\.(js|html)$/.test(file));
}

const sourceRoot = path.join(__dirname, '..', 'src');
const files = sourceFiles(sourceRoot);
const approvedPhotoshopRunner = path.join(sourceRoot, 'comfy', 'photoshop-runner.js');
const approvedFastApiManager = path.join(sourceRoot, 'backend', 'fastapi-manager.js');
const scopedExecutionExceptions = new Set(['child process', 'process execution']);
const forbidden = [
  ['child process', /child_process/],
  ['process execution', /\b(?:exec|execFile|spawn|fork)\s*\(/],
  ['PowerShell execution', /powershell(?:\.exe)?/i],
  ['CMD execution', /cmd\.exe/i],
  ['registry modification', /\breg(?:\.exe)?\s+add\b/i],
  ['scheduled task', /schtasks/i],
  ['login startup registration', /setLoginItemSettings/],
  ['runtime download', /downloadURL|autoUpdater|net\.request/],
  ['external program launch', /shell\.openExternal/]
];

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8');
  for (const [label, pattern] of forbidden) {
    if ([approvedPhotoshopRunner, approvedFastApiManager].includes(file) && scopedExecutionExceptions.has(label)) continue;
    const inspectedSource = label === 'process execution'
      ? source.replace(/\bthis\.db\.exec\s*\(/g, 'SQLITE_EXECUTE(')
      : source;
    assert.equal(pattern.test(inspectedSource), false, `${label} found in ${file}`);
  }
}

const photoshopRunnerSource = fs.readFileSync(approvedPhotoshopRunner, 'utf8');
assert.match(photoshopRunnerSource, /basename\(photoshopExecutable\)\.toLowerCase\(\) !== 'photoshop\.exe'/);
assert.match(photoshopRunnerSource, /'tasklist\.exe'/);
assert.match(photoshopRunnerSource, /'IMAGENAME eq Photoshop\.exe'/);
assert.doesNotMatch(photoshopRunnerSource, /\bshell\s*:\s*true/);
assert.doesNotMatch(photoshopRunnerSource, /taskkill|Stop-Process|TerminateProcess/i);
assert.doesNotMatch(photoshopRunnerSource, /powershell(?:\.exe)?|cmd\.exe/i);

const fastApiManagerSource = fs.readFileSync(approvedFastApiManager, 'utf8');
assert.match(fastApiManagerSource, /\['python\.exe', 'python'\]\.includes\(base\)/);
assert.match(fastApiManagerSource, /'-u', '-m', 'backend\.app'/);
assert.match(fastApiManagerSource, /windowsHide:\s*true/);
assert.match(fastApiManagerSource, /shell:\s*false/);
assert.doesNotMatch(fastApiManagerSource, /powershell(?:\.exe)?|cmd\.exe|taskkill|shell:\s*true/i);

const mainSource = fs.readFileSync(path.join(sourceRoot, 'main.js'), 'utf8');
assert.match(mainSource, /contextIsolation:\s*true/);
assert.match(mainSource, /nodeIntegration:\s*false/);
assert.match(mainSource, /sandbox:\s*true/);

const stage3IpcSource = fs.readFileSync(path.join(sourceRoot, 'agent', 'character-stage3-ipc.js'), 'utf8');
assert.match(stage3IpcSource, /requireStrictRequest\(request, \['taskId', 'confirmed', 'confirmationPhrase'\]\)/);
assert.match(stage3IpcSource, /input\.confirmationPhrase !== EXECUTION_CONFIRMATION_PHRASE/);
const stage3DialogueSource = fs.readFileSync(path.join(sourceRoot, 'agent', 'character-stage3-dialogue.js'), 'utf8');
assert.match(stage3DialogueSource, /text === CONFIRM_EXECUTION_PHRASE/);
const preloadSource = fs.readFileSync(path.join(sourceRoot, 'preload.js'), 'utf8');
const stage3Bridge = preloadSource.slice(preloadSource.indexOf('character: {'), preloadSource.indexOf('chat: {'));
assert.doesNotMatch(stage3Bridge, /workflow|scriptPath|filePath|command/i);
const memoryCryptoSource = fs.readFileSync(path.join(sourceRoot, 'memory', 'crypto.js'), 'utf8');
assert.match(memoryCryptoSource, /aes-256-gcm/);
assert.match(memoryCryptoSource, /safeStorage\.encryptString/);
assert.doesNotMatch(memoryCryptoSource, /writeFile\([^,]+,\s*key\b/);

console.log('SECURITY_BEHAVIOR_TEST_OK', {
  scannedFiles: files.length,
  shellExecution: false,
  privilegeEscalation: false,
  startupRegistration: false,
  runtimeDownload: false,
  rendererSandbox: true
});

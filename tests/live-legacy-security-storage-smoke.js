const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { app, safeStorage } = require('electron');

const projectRoot = path.resolve(__dirname, '..');
const legacyUserData = path.join(process.env.APPDATA || app.getPath('appData'), 'desktop-agent');
app.setPath('userData', legacyUserData);

async function run() {
  await app.whenReady();
  assert.equal(safeStorage.isEncryptionAvailable(), true, 'safeStorage is unavailable');

  const settings = JSON.parse(await fs.readFile(
    path.join(projectRoot, 'workspace', 'settings', 'settings.json'),
    'utf8'
  ));
  const profiles = settings.apiProfiles || [];
  assert.ok(profiles.length > 0, 'no API profiles were found');
  const profileResults = profiles.map((profile) => {
    assert.ok(profile.encryptedApiKey, `${profile.id || 'unknown'} has no encrypted API key`);
    const decrypted = safeStorage.decryptString(Buffer.from(profile.encryptedApiKey, 'base64'));
    assert.ok(decrypted.length >= 8, `${profile.id || 'unknown'} decrypted to an invalid value`);
    return { id: profile.id, ready: true };
  });

  const memoryKeyFile = JSON.parse(await fs.readFile(
    path.join(projectRoot, 'workspace', 'memory', 'memory-key.json'),
    'utf8'
  ));
  const memoryKey = safeStorage.decryptString(Buffer.from(memoryKeyFile.encryptedKey, 'base64'));
  assert.ok(Buffer.from(memoryKey, 'base64').length >= 32, 'memory key is invalid');

  console.log('LEGACY_SECURITY_STORAGE_OK', {
    userDataDirectory: legacyUserData,
    apiProfiles: profileResults,
    memoryKeyReady: true
  });
  app.quit();
}

run().catch((error) => {
  console.error('LEGACY_SECURITY_STORAGE_FAILED', error.message);
  app.exit(1);
});

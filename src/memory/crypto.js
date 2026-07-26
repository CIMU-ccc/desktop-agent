const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const KEY_BYTES = 32;
const KEY_FILE_VERSION = 1;

class MemoryCipher {
  constructor(key) {
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
      throw new Error('MEMORY_CIPHER_KEY_INVALID');
    }
    this.key = Buffer.from(key);
  }

  encrypt(value) {
    if (value === undefined) return null;
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      'enc',
      'v1',
      iv.toString('base64'),
      tag.toString('base64'),
      ciphertext.toString('base64')
    ].join(':');
  }

  decrypt(value, fallback = null) {
    if (!value) return fallback;
    const parts = String(value).split(':');
    if (parts.length !== 5 || parts[0] !== 'enc' || parts[1] !== 'v1') {
      throw new Error('MEMORY_CIPHER_PAYLOAD_INVALID');
    }
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(parts[2], 'base64')
    );
    decipher.setAuthTag(Buffer.from(parts[3], 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(parts[4], 'base64')),
      decipher.final()
    ]);
    return JSON.parse(plaintext.toString('utf8'));
  }
}

async function createPersistentMemoryCipher({ keyPath, safeStorage }) {
  if (!safeStorage?.isEncryptionAvailable?.()) {
    throw new Error('MEMORY_SAFE_STORAGE_UNAVAILABLE');
  }
  let key;
  try {
    const saved = JSON.parse(await fs.readFile(keyPath, 'utf8'));
    if (saved.version !== KEY_FILE_VERSION || !saved.encryptedKey) {
      throw new Error('MEMORY_KEY_FILE_INVALID');
    }
    const decoded = safeStorage.decryptString(Buffer.from(saved.encryptedKey, 'base64'));
    key = Buffer.from(decoded, 'base64');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    key = crypto.randomBytes(KEY_BYTES);
    const persisted = {
      version: KEY_FILE_VERSION,
      encryptedKey: safeStorage.encryptString(key.toString('base64')).toString('base64')
    };
    await fs.mkdir(path.dirname(keyPath), { recursive: true });
    const temporaryPath = `${keyPath}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(persisted, null, 2), {
      encoding: 'utf8',
      mode: 0o600
    });
    await fs.rename(temporaryPath, keyPath);
  }
  return new MemoryCipher(key);
}

module.exports = { MemoryCipher, createPersistentMemoryCipher };

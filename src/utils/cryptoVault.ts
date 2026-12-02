/**
 * Browser Web Crypto AES-GCM vault for encrypting user-supplied LLM API keys.
 * Uses a portable account-UID passphrase when signed in (so keys sync across devices)
 * and falls back cleanly to per-device localStorage salt for Guest/legacy vaults.
 */

const SESSION_SALT_STORAGE_KEY = 'nou_ai_device_salt_v1';

function getOrCreateDeviceSalt(): string {
  if (typeof window === 'undefined') return 'nou-ai-fallback-salt';
  let salt = window.localStorage.getItem(SESSION_SALT_STORAGE_KEY);
  if (!salt) {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    salt = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    window.localStorage.setItem(SESSION_SALT_STORAGE_KEY, salt);
  }
  return salt;
}

function buildVaultPassphrase(userPin?: string, accountUid?: string): string {
  const cleanAccount = accountUid && accountUid !== 'guest' ? `nou-ai-acct-v2:${accountUid}` : '';
  const baseSecret = cleanAccount || getOrCreateDeviceSalt();
  if (userPin && userPin.trim().length > 0) {
    return `${userPin}:${baseSecret}`;
  }
  return baseSecret;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(passphrase: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const encoder = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes as unknown as BufferSource,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptApiKey(
  rawApiKey: string,
  userPin?: string,
  accountUid?: string
): Promise<{ encryptedKey: string; iv: string; salt: string }> {
  const secret = buildVaultPassphrase(userPin, accountUid);
  const saltBytes = new Uint8Array(16);
  const ivBytes = new Uint8Array(12);
  window.crypto.getRandomValues(saltBytes);
  window.crypto.getRandomValues(ivBytes);

  const aesKey = await deriveAesKey(secret, saltBytes);
  const encoded = new TextEncoder().encode(rawApiKey);
  const cipherBuffer = await window.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes as unknown as BufferSource },
    aesKey,
    encoded
  );

  return {
    encryptedKey: toBase64(new Uint8Array(cipherBuffer)),
    iv: toBase64(ivBytes),
    salt: toBase64(saltBytes),
  };
}

async function decryptWithPassphrase(
  payload: { encryptedKey: string; iv: string; salt: string },
  passphrase: string
): Promise<string> {
  const saltBytes = fromBase64(payload.salt);
  const ivBytes = fromBase64(payload.iv);
  const cipherBytes = fromBase64(payload.encryptedKey);

  const aesKey = await deriveAesKey(passphrase, saltBytes);
  const plainBuffer = await window.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBytes as unknown as BufferSource },
    aesKey,
    cipherBytes as unknown as BufferSource
  );

  return new TextDecoder().decode(plainBuffer);
}

export async function decryptApiKey(
  payload: { encryptedKey: string; iv: string; salt: string },
  userPin?: string,
  accountUid?: string
): Promise<string> {
  const primaryPassphrase = buildVaultPassphrase(userPin, accountUid);
  try {
    return await decryptWithPassphrase(payload, primaryPassphrase);
  } catch (err) {
    // Backwards compatibility: if an existing key was encrypted with device-local salt before cloud sync
    if (accountUid && accountUid !== 'guest') {
      const legacyPassphrase = buildVaultPassphrase(userPin);
      if (legacyPassphrase !== primaryPassphrase) {
        return await decryptWithPassphrase(payload, legacyPassphrase);
      }
    }
    throw err;
  }
}

export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 10) return '••••••••';
  return `${key.slice(0, 5)}••••••${key.slice(-4)}`;
}

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export interface EncryptedKeyringEnvelope {
  v: number;
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
  updatedAt: number;
}

function getKeyringFilePath(baseDir: string, uid: string): string {
  const uidHash = crypto.createHash('sha256').update(uid).digest('hex');
  return path.join(baseDir, `${uidHash}.json`);
}

function deriveServerAesKey(secret: string, salt: Buffer): Buffer {
  return crypto.scryptSync(secret, salt, 32);
}

export function encryptKeyringPayload(
  payload: unknown,
  uid: string,
  secret: string
): EncryptedKeyringEnvelope {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveServerAesKey(secret, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(uid, 'utf8'));

  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    v: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
    updatedAt: Date.now(),
  };
}

export function decryptKeyringPayload<T>(
  envelope: EncryptedKeyringEnvelope,
  uid: string,
  secret: string
): T {
  const salt = Buffer.from(envelope.salt, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');

  const key = deriveServerAesKey(secret, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(uid, 'utf8'));
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

export function saveEncryptedKeyringToDisk(
  baseDir: string,
  uid: string,
  secret: string,
  payload: unknown
): number {
  fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  const targetPath = getKeyringFilePath(baseDir, uid);
  const tmpPath = `${targetPath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  const envelope = encryptKeyringPayload(payload, uid, secret);
  fs.writeFileSync(tmpPath, JSON.stringify(envelope), { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
  return envelope.updatedAt;
}

export function loadEncryptedKeyringFromDisk<T>(
  baseDir: string,
  uid: string,
  secret: string
): { payload: T; updatedAt: number } | null {
  const targetPath = getKeyringFilePath(baseDir, uid);
  if (!fs.existsSync(targetPath)) {
    return null;
  }
  const raw = fs.readFileSync(targetPath, 'utf8');
  const envelope = JSON.parse(raw) as EncryptedKeyringEnvelope;
  if (!envelope?.ciphertext || !envelope?.iv || !envelope?.salt || !envelope?.tag) {
    return null;
  }
  const payload = decryptKeyringPayload<T>(envelope, uid, secret);
  return { payload, updatedAt: envelope.updatedAt || 0 };
}

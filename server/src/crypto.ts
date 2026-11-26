import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { config } from './config.js';
export const b64url = (b: Buffer) => b.toString('base64url');
export const randomToken = (n = 32) => b64url(randomBytes(n));
export const s256 = (verifier: string) => b64url(createHash('sha256').update(verifier).digest());
export const hashApiKey = (key: string) => createHash('sha256').update(key, 'utf8').digest('hex');
export function encrypt(plain: string): string {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', config.encKey, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
export function decrypt(blob: string): string {
  const b = Buffer.from(blob, 'base64'), d = createDecipheriv('aes-256-gcm', config.encKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

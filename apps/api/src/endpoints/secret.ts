import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { InternalServerErrorException } from '@nestjs/common';

function encryptionKey(): Buffer {
  const key = Buffer.from(process.env.SECRET_ENCRYPTION_KEY ?? '', 'base64');
  if (key.length !== 32) {
    throw new InternalServerErrorException('SECRET_ENCRYPTION_KEY must encode 32 bytes');
  }
  return key;
}

export const generateSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

export function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64')).join('.');
}

export function decryptSecret(encrypted: string): string {
  const parts = encrypted.split('.');
  if (parts.length !== 3) {
    throw new InternalServerErrorException('Invalid encrypted endpoint secret format');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new InternalServerErrorException('Invalid encrypted endpoint secret parameters');
  }
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

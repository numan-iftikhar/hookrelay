import { BadRequestException } from '@nestjs/common';
import { createCipheriv, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';

const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const)
  blocked.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const)
  blocked.addSubnet(ip, bits, 'ipv6');

export async function assertPublicUrl(raw: unknown) {
  try {
    const url = new URL(String(raw));
    if (url.protocol !== 'https:') throw new Error();
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = await lookup(host, { all: true });
    if (addresses.some((a) => blocked.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) throw new Error();
    return url.href;
  } catch {
    throw new BadRequestException('url must be a public https URL');
  }
}

export function encrypt(text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(process.env.ENCRYPTION_KEY!, 'hex'), iv);
  const data = Buffer.concat([cipher.update(text), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
}

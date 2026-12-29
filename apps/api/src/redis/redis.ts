import { once } from 'node:events';
import { Redis, type RedisOptions } from 'ioredis';

export const DELIVERIES_QUEUE = 'deliveries';

export function createRedisConnection(overrides: RedisOptions = {}): Redis {
  const options: RedisOptions = {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    ...overrides,
  };
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) return new Redis(redisUrl, options);
  const host = process.env.REDIS_HOST ?? 'redis';
  return new Redis({
    host,
    port: Number(process.env.REDIS_PORT ?? 6379),
    tls: process.env.REDIS_TLS === 'true' ? { servername: host, rejectUnauthorized: true } : undefined,
    ...options,
  });
}

export async function closeRedisConnection(connection: Redis): Promise<void> {
  if (connection.status === 'end') return;
  const ended = once(connection, 'end').catch(() => {});
  if (connection.status === 'ready') {
    await connection.quit().catch(() => {});
  }
  connection.disconnect();
  await ended;
}

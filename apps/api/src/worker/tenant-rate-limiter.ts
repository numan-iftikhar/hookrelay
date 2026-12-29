import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { closeRedisConnection, createRedisConnection } from '../redis/redis.js';

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

const FIXED_WINDOW_LUA = `
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local current = redis.call('INCR', key)
if current == 1 then
  redis.call('PEXPIRE', key, windowMs)
end
local pttl = redis.call('PTTL', key)
if pttl < 0 then
  pttl = windowMs
  redis.call('PEXPIRE', key, windowMs)
end
if current <= limit then
  return {1, 0}
end
return {0, pttl}
`;

@Injectable()
export class TenantRateLimiter implements OnApplicationShutdown {
  private readonly redis = createRedisConnection({
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });

  async onApplicationShutdown() {
    await closeRedisConnection(this.redis);
  }

  async consume(
    tenantId: string,
    scope: 'delivery' | 'ingest' = 'delivery',
    overrides?: { limit?: number; windowMs?: number },
  ): Promise<RateLimitResult> {
    const limit =
      overrides?.limit ??
      (scope === 'delivery'
        ? Number(process.env.TENANT_DELIVERY_RATE_LIMIT ?? 20)
        : Number(process.env.TENANT_INGEST_RATE_LIMIT ?? 100));
    const windowMs =
      overrides?.windowMs ??
      (scope === 'delivery'
        ? Number(process.env.TENANT_DELIVERY_WINDOW_MS ?? 1000)
        : Number(process.env.TENANT_INGEST_WINDOW_MS ?? 1000));

    if (limit <= 0 || windowMs <= 0) {
      return { allowed: true, retryAfterMs: 0 };
    }

    try {
      const key = `hookrelay:ratelimit:${scope}:${tenantId}`;
      const result = (await this.redis.eval(
        FIXED_WINDOW_LUA,
        1,
        key,
        String(limit),
        String(windowMs),
      )) as [number, number];
      return {
        allowed: Number(result[0]) === 1,
        retryAfterMs: Math.max(0, Number(result[1])),
      };
    } catch {
      // Fail open on transient Redis error so rate-limiter outages don't block traffic.
      return { allowed: true, retryAfterMs: 0 };
    }
  }
}

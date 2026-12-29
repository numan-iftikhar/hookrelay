import {
  Controller,
  Get,
  Header,
  Headers,
  OnApplicationShutdown,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '../db/index.js';
import { closeRedisConnection, createRedisConnection } from '../redis/redis.js';
import { MetricsService } from './metrics.service.js';

@Controller()
export class HealthController implements OnApplicationShutdown {
  private readonly redis = createRedisConnection({ lazyConnect: true });

  constructor(private readonly metrics: MetricsService) {}

  async onApplicationShutdown() {
    await closeRedisConnection(this.redis);
  }

  @Get('health/live')
  live() {
    return { status: 'ok' };
  }

  @Get('health/ready')
  async ready() {
    const checks: Record<string, string> = {};
    let healthy = true;

    try {
      await db.execute(sql`SELECT 1`);
      checks.postgres = 'ok';
    } catch {
      checks.postgres = 'error';
      healthy = false;
    }

    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      const pong = await this.redis.ping();
      checks.redis = pong === 'PONG' ? 'ok' : 'error';
      if (checks.redis !== 'ok') healthy = false;
    } catch {
      checks.redis = 'error';
      healthy = false;
    }

    if (!healthy) {
      throw new ServiceUnavailableException({ status: 'degraded', checks });
    }
    return { status: 'ok', checks };
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  async metricsEndpoint(@Headers('authorization') authHeader?: string) {
    const expected = process.env.METRICS_TOKEN;
    if (expected) {
      const provided = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
      const a = Buffer.from(provided);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new UnauthorizedException();
      }
    }
    return this.metrics.render();
  }
}

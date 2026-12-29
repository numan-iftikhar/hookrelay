import {
  Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import { eq, inArray } from 'drizzle-orm';
import { hasDatabaseConfiguration } from '../db/connection.js';
import { db } from '../db/index.js';
import { outbox } from '../db/schema.js';
import { MetricsService } from '../observability/metrics.service.js';
import { closeRedisConnection, createRedisConnection, DELIVERIES_QUEUE } from '../redis/redis.js';

const BATCH = 100;
const IDLE_MS = 500;

@Injectable()
export class OutboxRelayService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxRelayService.name);
  private readonly connection = createRedisConnection();
  private readonly queue = new Queue(DELIVERIES_QUEUE, {
    connection: this.connection,
  });
  private lastRedisErrorAt = 0;
  private running = true;
  private loop?: Promise<void>;

  constructor(private readonly metrics: MetricsService) {
    this.queue.on('error', (err) => {
      const now = Date.now();
      if (now - this.lastRedisErrorAt >= 10_000) {
        this.lastRedisErrorAt = now;
        this.logger.error(err.message);
      }
    });
  }

  onApplicationBootstrap() {
    this.loop = this.run();
  }

  async onApplicationShutdown() {
    this.running = false;
    await this.loop;
    await this.queue.close();
    await closeRedisConnection(this.connection);
  }

  private async run() {
    let warnedNoDatabase = false;
    while (this.running) {
      let count = 0;
      try {
        if (!hasDatabaseConfiguration()) {
          if (!warnedNoDatabase) {
            this.logger.warn('Relay idle: database is not configured');
            warnedNoDatabase = true;
          }
        } else {
          count = await this.relayBatch();
        }
      } catch (err) {
        this.logger.error(`Relay failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (count < BATCH && this.running) {
        await new Promise<void>((resolve) => setTimeout(resolve, IDLE_MS));
      }
    }
  }

  private relayBatch() {
    return db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: outbox.id, deliveryId: outbox.deliveryId })
        .from(outbox)
        .where(eq(outbox.status, 'pending'))
        .limit(BATCH)
        .for('update', { skipLocked: true });
      if (rows.length === 0) return 0;

      // Use outbox.id as jobId so retries of the same outbox row dedupe in Redis,
      // while replays and sweeper re-queues (new outbox rows) are never suppressed by old job IDs.
      await this.queue.addBulk(rows.map(({ id, deliveryId }) => ({
        name: 'deliver',
        data: { deliveryId },
        opts: { jobId: id, removeOnComplete: 1000 },
      })));

      await tx.update(outbox)
        .set({ status: 'sent' })
        .where(inArray(outbox.id, rows.map(({ id }) => id)));
      this.metrics.inc('hookrelay_outbox_relayed_total', {}, rows.length);
      return rows.length;
    });
  }
}

import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { hasDatabaseConfiguration } from '../db/connection.js';
import { db } from '../db/index.js';
import { outbox } from '../db/schema.js';
import { MetricsService } from '../observability/metrics.service.js';

const DEFAULT_SWEEP_INTERVAL_MS = 10_000;
const DEFAULT_STUCK_PENDING_MS = 60_000;
const DEFAULT_SWEEP_BATCH = 50;

@Injectable()
export class DeliverySweeperService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeliverySweeperService.name);
  private running = true;
  private loop?: Promise<void>;
  private sleepTimer?: NodeJS.Timeout;
  private wakeSleep?: () => void;

  constructor(private readonly metrics: MetricsService) {}

  onApplicationBootstrap() {
    if (process.env.RUN_SWEEPER === 'false') {
      this.logger.log('Delivery sweeper disabled (RUN_SWEEPER=false)');
      return;
    }
    this.loop = this.run();
  }

  async onApplicationShutdown() {
    this.running = false;
    if (this.sleepTimer) clearTimeout(this.sleepTimer);
    this.wakeSleep?.();
    await this.loop;
  }

  private async run() {
    const intervalMs = Math.max(1_000, Number(process.env.SWEEP_INTERVAL_MS ?? DEFAULT_SWEEP_INTERVAL_MS));
    while (this.running) {
      try {
        if (hasDatabaseConfiguration()) {
          const swept = await this.sweepOnce();
          if (swept > 0) {
            this.logger.log({ msg: 'sweeper_requeued_deliveries', count: swept });
          }
        }
      } catch (err) {
        this.logger.error(`Sweeper failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!this.running) break;
      await new Promise<void>((resolve) => {
        this.wakeSleep = resolve;
        this.sleepTimer = setTimeout(resolve, intervalMs);
      });
    }
  }

  /**
   * Re-queues stuck `pending` deliveries and overdue `failed` deliveries (e.g., after Redis data
   * loss or a worker crash) by inserting fresh `outbox` rows. Because the outbox relay uses
   * `outbox.id` as the BullMQ `jobId`, old completed/failed job IDs never suppress the new job.
   */
  async sweepOnce(options: { stuckPendingMs?: number; batchSize?: number } = {}): Promise<number> {
    const stuckPendingMs = options.stuckPendingMs ?? Number(process.env.STUCK_PENDING_MS ?? DEFAULT_STUCK_PENDING_MS);
    const batchSize = options.batchSize ?? DEFAULT_SWEEP_BATCH;
    const pendingCutoff = new Date(Date.now() - stuckPendingMs);
    const overdueCutoff = new Date(Date.now() - 5_000);

    return db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        SELECT d.id
        FROM deliveries d
        WHERE (
          (d.status = 'pending' AND d.created_at < ${pendingCutoff})
          OR (d.status = 'failed' AND d.next_attempt_at IS NOT NULL AND d.next_attempt_at <= ${overdueCutoff})
        )
        AND NOT EXISTS (
          SELECT 1 FROM outbox o
          WHERE o.delivery_id = d.id
            AND (
              o.status = 'pending'
              OR (d.status = 'pending' AND o.created_at >= ${pendingCutoff})
              OR (d.status = 'failed' AND o.created_at >= d.next_attempt_at)
            )
        )
        ORDER BY d.created_at ASC
        LIMIT ${batchSize}
        FOR UPDATE OF d SKIP LOCKED
      `);

      const rows = result.rows as Array<{ id: string }>;
      if (rows.length === 0) return 0;

      await tx.insert(outbox).values(rows.map((row) => ({ deliveryId: row.id })));
      this.metrics.inc('hookrelay_sweeper_requeued_total', {}, rows.length);
      return rows.length;
    });
  }
}

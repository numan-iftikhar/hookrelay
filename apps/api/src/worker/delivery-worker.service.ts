import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { DelayedError, type Job, Queue, Worker } from 'bullmq';
import { count, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { deliveries, deliveryAttempts, endpoints, events } from '../db/schema.js';
import { decryptSecret } from '../endpoints/secret.js';
import { MetricsService } from '../observability/metrics.service.js';
import {
  createTraceContext,
  formatTraceparent,
  runWithContext,
} from '../observability/request-context.js';
import { closeRedisConnection, createRedisConnection, DELIVERIES_QUEUE } from '../redis/redis.js';
import { DEFAULT_TIMEOUT_MS, sendWebhookHttp } from './http-client.js';
import { computeBackoffMs, getMaxAttempts } from './retry.js';
import {
  DELIVERY_ID_HEADER,
  EVENT_ID_HEADER,
  formatSignatureHeader,
  SIGNATURE_HEADER,
  signWebhookPayload,
  TIMESTAMP_HEADER,
} from './signing.js';
import { TenantRateLimiter } from './tenant-rate-limiter.js';

export interface DeliveryJobData {
  deliveryId: string;
}

export interface ProcessDeliveryOptions {
  allowPrivateTargets?: boolean;
  timeoutMs?: number;
  maxAttempts?: number;
}

export type ProcessDeliveryOutcome =
  | { status: 'delivered'; responseCode: number }
  | { status: 'retrying'; attempt: number; nextAttemptAt: Date; responseCode: number | null; error: string | null }
  | { status: 'dead'; attempt: number; responseCode: number | null; error: string | null }
  | { status: 'skipped'; reason: string }
  | { status: 'rate_limited'; retryAfterMs: number };

@Injectable()
export class DeliveryWorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(DeliveryWorkerService.name);
  private readonly workerConnection = createRedisConnection({
    enableOfflineQueue: true,
    maxRetriesPerRequest: null,
  });
  private readonly queueConnection = createRedisConnection();
  private readonly retryQueue = new Queue<DeliveryJobData>(DELIVERIES_QUEUE, {
    connection: this.queueConnection,
  });
  private worker?: Worker<DeliveryJobData>;
  private lastRedisErrorAt = 0;

  constructor(
    private readonly rateLimiter: TenantRateLimiter,
    private readonly metrics: MetricsService,
  ) {
    this.retryQueue.on('error', (err) => this.logRedisError(err));
  }

  private logRedisError(err: unknown) {
    const now = Date.now();
    if (now - this.lastRedisErrorAt >= 10_000) {
      this.lastRedisErrorAt = now;
      this.logger.error(err instanceof Error ? err.message : String(err));
    }
  }

  onApplicationBootstrap() {
    if (process.env.RUN_WORKER === 'false') {
      this.logger.log('Delivery worker disabled (RUN_WORKER=false)');
      return;
    }
    const concurrency = Math.max(1, Number(process.env.WORKER_CONCURRENCY ?? 10));
    this.worker = new Worker<DeliveryJobData>(
      DELIVERIES_QUEUE,
      (job, token) => this.handleJob(job, token),
      {
        connection: this.workerConnection,
        concurrency,
        lockDuration: 30_000,
      },
    );
    this.worker.on('error', (err) => this.logRedisError(err));
    this.worker.on('failed', (job, err) => {
      this.logger.error({
        msg: 'worker_job_failed',
        jobId: job?.id,
        deliveryId: job?.data?.deliveryId,
        error: err.message,
      });
    });
  }

  async onApplicationShutdown() {
    if (this.worker) await this.worker.close();
    await this.retryQueue.close();
    await closeRedisConnection(this.workerConnection);
    await closeRedisConnection(this.queueConnection);
  }

  private async handleJob(job: Job<DeliveryJobData>, token?: string): Promise<void> {
    const deliveryId = job.data?.deliveryId;
    if (!deliveryId) return;

    const outcome = await this.processDelivery(deliveryId);
    if (outcome.status === 'rate_limited') {
      const delayMs = Math.max(100, outcome.retryAfterMs);
      if (token) {
        await job.moveToDelayed(Date.now() + delayMs, token);
        throw new DelayedError();
      }
      await this.retryQueue.add(
        'deliver',
        { deliveryId },
        {
          jobId: `${deliveryId}:rl:${Date.now()}`,
          delay: delayMs,
          removeOnComplete: 1000,
        },
      );
    }
  }

  async processDelivery(
    deliveryId: string,
    options: ProcessDeliveryOptions = {},
  ): Promise<ProcessDeliveryOutcome> {
    const [row] = await db
      .select({
        deliveryId: deliveries.id,
        deliveryStatus: deliveries.status,
        eventId: events.id,
        tenantId: events.tenantId,
        eventType: events.type,
        eventPayload: events.payload,
        endpointId: endpoints.id,
        endpointUrl: endpoints.url,
        endpointSecret: endpoints.secret,
        endpointEnabled: endpoints.enabled,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(eq(deliveries.id, deliveryId));

    if (!row) return { status: 'skipped', reason: 'delivery_not_found' };
    if (row.deliveryStatus === 'delivered' || row.deliveryStatus === 'dead') {
      return { status: 'skipped', reason: `already_${row.deliveryStatus}` };
    }

    const traceCtx = createTraceContext();
    traceCtx.tenantId = row.tenantId;

    return runWithContext(traceCtx, async () => {
      if (!row.endpointEnabled) {
        await db.transaction(async (tx) => {
          await tx.insert(deliveryAttempts).values({
            deliveryId: row.deliveryId,
            responseCode: null,
            error: 'endpoint disabled',
            durationMs: 0,
          });
          await tx
            .update(deliveries)
            .set({ status: 'dead', nextAttemptAt: null })
            .where(eq(deliveries.id, row.deliveryId));
        });
        this.metrics.inc('hookrelay_deliveries_total', { outcome: 'skipped_disabled' });
        this.logger.log({
          msg: 'delivery_skipped_disabled',
          deliveryId: row.deliveryId,
          eventId: row.eventId,
          endpointId: row.endpointId,
          tenantId: row.tenantId,
        });
        return { status: 'skipped', reason: 'endpoint_disabled' };
      }

      const rateLimit = await this.rateLimiter.consume(row.tenantId, 'delivery');
      if (!rateLimit.allowed) {
        this.metrics.inc('hookrelay_deliveries_rate_limited_total');
        return { status: 'rate_limited', retryAfterMs: rateLimit.retryAfterMs };
      }

      const body = JSON.stringify({
        id: row.eventId,
        type: row.eventType,
        payload: row.eventPayload,
      });

      const timestamp = Math.floor(Date.now() / 1000);
      const start = performance.now();
      let responseCode: number | null = null;
      let errorMessage: string | null = null;
      let succeeded = false;

      try {
        const plainSecret = decryptSecret(row.endpointSecret);
        const signature = signWebhookPayload(plainSecret, timestamp, body);
        const result = await sendWebhookHttp({
          url: row.endpointUrl,
          body,
          timeoutMs: options.timeoutMs ?? Number(process.env.DELIVERY_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
          allowPrivateTargets: options.allowPrivateTargets,
          headers: {
            'content-type': 'application/json',
            [EVENT_ID_HEADER]: row.eventId,
            [DELIVERY_ID_HEADER]: row.deliveryId,
            [TIMESTAMP_HEADER]: String(timestamp),
            [SIGNATURE_HEADER]: formatSignatureHeader(timestamp, signature),
            traceparent: formatTraceparent(traceCtx),
          },
        });
        responseCode = result.statusCode;
        if (result.statusCode >= 200 && result.statusCode < 300) {
          succeeded = true;
        } else {
          errorMessage = `HTTP ${result.statusCode}`;
        }
      } catch (err) {
        errorMessage = err instanceof Error ? err.message : String(err);
      }

      const durationMs = Math.max(0, Math.round(performance.now() - start));
      this.metrics.observeDeliveryLatency(durationMs);

      const maxAttempts = options.maxAttempts ?? getMaxAttempts();

      if (succeeded && responseCode !== null) {
        await db.transaction(async (tx) => {
          await tx.insert(deliveryAttempts).values({
            deliveryId: row.deliveryId,
            responseCode,
            error: null,
            durationMs,
          });
          await tx
            .update(deliveries)
            .set({ status: 'delivered', nextAttemptAt: null })
            .where(eq(deliveries.id, row.deliveryId));
        });
        this.metrics.inc('hookrelay_deliveries_total', { outcome: 'delivered' });
        this.logger.log({
          msg: 'delivery_succeeded',
          deliveryId: row.deliveryId,
          eventId: row.eventId,
          endpointId: row.endpointId,
          tenantId: row.tenantId,
          responseCode,
          durationMs,
        });
        return { status: 'delivered', responseCode };
      }

      const failureResult = await db.transaction(async (tx) => {
        await tx.insert(deliveryAttempts).values({
          deliveryId: row.deliveryId,
          responseCode,
          error: errorMessage,
          durationMs,
        });
        const [attemptRow] = await tx
          .select({ total: count() })
          .from(deliveryAttempts)
          .where(eq(deliveryAttempts.deliveryId, row.deliveryId));
        const attempts = Number(attemptRow?.total ?? 1);

        if (attempts >= maxAttempts) {
          await tx
            .update(deliveries)
            .set({ status: 'dead', nextAttemptAt: null })
            .where(eq(deliveries.id, row.deliveryId));
          return { dead: true as const, attempts, delayMs: 0, nextAttemptAt: null };
        }

        const delayMs = computeBackoffMs(attempts);
        const nextAttemptAt = new Date(Date.now() + delayMs);
        await tx
          .update(deliveries)
          .set({ status: 'failed', nextAttemptAt })
          .where(eq(deliveries.id, row.deliveryId));
        return { dead: false as const, attempts, delayMs, nextAttemptAt };
      });

      if (failureResult.dead) {
        this.metrics.inc('hookrelay_deliveries_total', { outcome: 'dead' });
        this.logger.warn({
          msg: 'delivery_dead_lettered',
          deliveryId: row.deliveryId,
          eventId: row.eventId,
          endpointId: row.endpointId,
          tenantId: row.tenantId,
          attempts: failureResult.attempts,
          responseCode,
          error: errorMessage,
          durationMs,
        });
        return {
          status: 'dead',
          attempt: failureResult.attempts,
          responseCode,
          error: errorMessage,
        };
      }

      // Schedule delayed retry in BullMQ; if Redis is unavailable, the sweeper re-queues it
      // once next_attempt_at passes.
      try {
        await this.retryQueue.add(
          'deliver',
          { deliveryId: row.deliveryId },
          {
            jobId: `${row.deliveryId}-retry-${failureResult.attempts}-${Date.now()}`,
            delay: failureResult.delayMs,
            removeOnComplete: 1000,
          },
        );
      } catch (err) {
        this.logRedisError(err);
      }

      this.metrics.inc('hookrelay_deliveries_total', { outcome: 'failed' });
      this.logger.warn({
        msg: 'delivery_failed_scheduled_retry',
        deliveryId: row.deliveryId,
        eventId: row.eventId,
        endpointId: row.endpointId,
        tenantId: row.tenantId,
        attempts: failureResult.attempts,
        nextAttemptAt: failureResult.nextAttemptAt.toISOString(),
        responseCode,
        error: errorMessage,
        durationMs,
      });
      return {
        status: 'retrying',
        attempt: failureResult.attempts,
        nextAttemptAt: failureResult.nextAttemptAt,
        responseCode,
        error: errorMessage,
      };
    });
  }
}

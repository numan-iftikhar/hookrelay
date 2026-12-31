import { Injectable } from '@nestjs/common';
import { count, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { outbox } from '../db/schema.js';

const LATENCY_BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];

interface Histogram {
  buckets: number[];
  sum: number;
  count: number;
}

function newHistogram(): Histogram {
  return { buckets: LATENCY_BUCKETS_MS.map(() => 0), sum: 0, count: 0 };
}

function observe(hist: Histogram, valueMs: number) {
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
    if (valueMs <= LATENCY_BUCKETS_MS[i]) hist.buckets[i] += 1;
  }
  hist.sum += valueMs;
  hist.count += 1;
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

@Injectable()
export class MetricsService {
  private readonly counters = new Map<string, number>();
  private readonly httpLatency = newHistogram();
  private readonly deliveryLatency = newHistogram();

  inc(name: string, labels: Record<string, string> = {}, delta = 1): void {
    const key = this.labelKey(name, labels);
    this.counters.set(key, (this.counters.get(key) ?? 0) + delta);
  }

  observeHttpLatency(durationMs: number): void {
    observe(this.httpLatency, durationMs);
  }

  observeDeliveryLatency(durationMs: number): void {
    observe(this.deliveryLatency, durationMs);
  }

  private labelKey(name: string, labels: Record<string, string>): string {
    const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
    if (entries.length === 0) return name;
    const formatted = entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',');
    return `${name}{${formatted}}`;
  }

  private renderHistogram(name: string, help: string, hist: Histogram): string[] {
    const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`];
    for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
      lines.push(`${name}_bucket{le="${LATENCY_BUCKETS_MS[i]}"} ${hist.buckets[i]}`);
    }
    lines.push(`${name}_bucket{le="+Inf"} ${hist.count}`);
    lines.push(`${name}_sum ${hist.sum}`);
    lines.push(`${name}_count ${hist.count}`);
    return lines;
  }

  async render(): Promise<string> {
    const lines: string[] = [];

    const grouped = new Map<string, string[]>();
    for (const [key, value] of this.counters.entries()) {
      const metricName = key.includes('{') ? key.slice(0, key.indexOf('{')) : key;
      const list = grouped.get(metricName) ?? [];
      list.push(`${key} ${value}`);
      grouped.set(metricName, list);
    }

    for (const [name, entries] of grouped.entries()) {
      lines.push(`# TYPE ${name} counter`);
      lines.push(...entries.sort());
    }

    lines.push(
      ...this.renderHistogram(
        'hookrelay_http_request_duration_ms',
        'HTTP request duration in milliseconds',
        this.httpLatency,
      ),
    );
    lines.push(
      ...this.renderHistogram(
        'hookrelay_delivery_duration_ms',
        'Webhook delivery attempt duration in milliseconds',
        this.deliveryLatency,
      ),
    );

    try {
      const [row] = await db
        .select({ total: count() })
        .from(outbox)
        .where(eq(outbox.status, 'pending'));
      lines.push('# HELP hookrelay_outbox_pending Pending outbox rows awaiting relay');
      lines.push('# TYPE hookrelay_outbox_pending gauge');
      lines.push(`hookrelay_outbox_pending ${Number(row?.total ?? 0)}`);
    } catch {
      // Omit DB gauge if Postgres is temporarily unreachable.
    }

    return `${lines.join('\n')}\n`;
  }
}

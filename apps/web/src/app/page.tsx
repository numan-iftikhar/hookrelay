'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import {
  apiJson,
  type DeliveryItem,
  type EndpointItem,
  type EventItem,
  formatTimestamp,
  statusBadgeClass,
} from '@/lib/types';

export default function OverviewPage() {
  const [endpoints, setEndpoints] = useState<EndpointItem[]>([]);
  const [events, setEvents] = useState<EventItem[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiJson<EndpointItem[]>('/api/proxy/endpoints'),
      apiJson<EventItem[]>('/api/proxy/events?limit=20'),
      apiJson<DeliveryItem[]>('/api/proxy/deliveries?limit=50'),
    ])
      .then(([ep, ev, del]) => {
        if (!active) return;
        setEndpoints(ep);
        setEvents(ev);
        setDeliveries(del);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const counts = deliveries.reduce(
    (acc, item) => {
      acc[item.status] += 1;
      return acc;
    },
    { pending: 0, delivered: 0, failed: 0, dead: 0 },
  );

  return (
    <AppShell
      title="Overview"
      description="Monitor endpoints, accepted events, and webhook delivery health."
    >
      {error && (
        <div className="mb-6 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Endpoints" value={loading ? '—' : endpoints.length} href="/endpoints" />
        <StatCard label="Recent events" value={loading ? '—' : events.length} href="/events" />
        <StatCard
          label="Delivered"
          value={loading ? '—' : counts.delivered}
          href="/deliveries?status=delivered"
        />
        <StatCard
          label="Retrying"
          value={loading ? '—' : counts.failed}
          href="/deliveries?status=failed"
        />
        <StatCard
          label="Dead letter"
          value={loading ? '—' : counts.dead}
          href="/deliveries?status=dead"
        />
      </div>

      <section className="mt-8 rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <h2 className="text-sm font-semibold">Recent Deliveries</h2>
          <Link
            href="/deliveries"
            className="text-xs font-medium text-zinc-600 hover:underline dark:text-zinc-400"
          >
            View all
          </Link>
        </div>
        {deliveries.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-500">
            {loading ? 'Loading deliveries...' : 'No deliveries yet. Register an endpoint and send an event.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium">Event type</th>
                  <th className="px-5 py-2.5 font-medium">Endpoint</th>
                  <th className="px-5 py-2.5 font-medium">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {deliveries.slice(0, 10).map((d) => (
                  <tr key={d.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(d.status)}`}
                      >
                        {d.status}
                      </span>
                    </td>
                    <td className="px-5 py-3 font-mono text-xs">{d.eventType}</td>
                    <td className="px-5 py-3 font-mono text-xs text-zinc-600 dark:text-zinc-400">
                      {d.endpointUrl}
                    </td>
                    <td className="px-5 py-3 text-xs text-zinc-500">
                      {formatTimestamp(d.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}

function StatCard({ label, value, href }: { label: string; value: number | string; href: string }) {
  return (
    <Link
      href={href}
      className="rounded-xl border border-zinc-200 bg-white p-4 transition-colors hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-zinc-600"
    >
      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </Link>
  );
}

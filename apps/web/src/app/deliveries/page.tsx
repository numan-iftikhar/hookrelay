'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { apiJson, type DeliveryItem, formatTimestamp, statusBadgeClass } from '@/lib/types';

const STATUS_OPTIONS = ['', 'pending', 'delivered', 'failed', 'dead'] as const;

function DeliveriesContent() {
  const searchParams = useSearchParams();
  const initialStatus = searchParams.get('status') ?? '';

  const [statusFilter, setStatusFilter] = useState(initialStatus);
  const [deliveries, setDeliveries] = useState<DeliveryItem[]>([]);
  const [selected, setSelected] = useState<DeliveryItem | null>(null);
  const [busyReplayId, setBusyReplayId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}&limit=50` : '?limit=50';
      const data = await apiJson<DeliveryItem[]>(`/api/proxy/deliveries${qs}`);
      setDeliveries(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load deliveries');
    }
  }, [statusFilter]);

  useEffect(() => {
    let active = true;
    const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}&limit=50` : '?limit=50';
    apiJson<DeliveryItem[]>(`/api/proxy/deliveries${qs}`)
      .then((data) => {
        if (active) setDeliveries(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load deliveries');
      });
    return () => {
      active = false;
    };
  }, [statusFilter]);

  async function inspectDelivery(id: string) {
    setError(null);
    try {
      const detail = await apiJson<DeliveryItem>(`/api/proxy/deliveries/${id}`);
      setSelected(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load delivery details');
    }
  }

  async function handleReplay(id: string) {
    setError(null);
    setNotice(null);
    setBusyReplayId(id);
    try {
      await apiJson(`/api/proxy/deliveries/${id}/replay`, { method: 'POST' });
      setNotice(`Queued replay for delivery ${id}`);
      await load();
      await inspectDelivery(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to replay delivery');
    } finally {
      setBusyReplayId(null);
    }
  }

  return (
    <AppShell
      title="Deliveries"
      description="Inspect webhook delivery attempts, failures, dead-lettered items, and replay them."
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_OPTIONS.map((status) => (
          <button
            key={status || 'all'}
            type="button"
            onClick={() => setStatusFilter(status)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
              statusFilter === status
                ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                : 'border border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800'
            }`}
          >
            {status || 'all'}
          </button>
        ))}
        <button
          type="button"
          onClick={() => void load()}
          className="ml-auto rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          Refresh
        </button>
      </div>

      {notice && (
        <div className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-md border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          {deliveries.length === 0 ? (
            <p className="px-5 py-8 text-sm text-zinc-500">No deliveries match this filter.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium">Event</th>
                    <th className="px-4 py-2.5 font-medium">Endpoint</th>
                    <th className="px-4 py-2.5 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {deliveries.map((d) => (
                    <tr
                      key={d.id}
                      onClick={() => void inspectDelivery(d.id)}
                      className={`cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50 ${
                        selected?.id === d.id ? 'bg-zinc-50 dark:bg-zinc-800/60' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${statusBadgeClass(d.status)}`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono text-xs">{d.eventType}</div>
                        <div className="text-[11px] text-zinc-400">
                          {formatTimestamp(d.createdAt)}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-600 dark:text-zinc-400">
                        {d.endpointUrl}
                      </td>
                      <td
                        className="px-4 py-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {(d.status === 'dead' || d.status === 'failed') && d.endpointEnabled && (
                          <button
                            type="button"
                            disabled={busyReplayId === d.id}
                            onClick={() => void handleReplay(d.id)}
                            className="rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                          >
                            {busyReplayId === d.id ? 'Replaying...' : 'Replay'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-sm font-semibold">Delivery attempts</h2>
          {!selected ? (
            <p className="mt-3 text-xs text-zinc-500">
              Select a delivery row to inspect attempts and response details.
            </p>
          ) : (
            <div className="mt-3 space-y-4">
              <div className="space-y-1 text-xs">
                <div className="font-mono text-zinc-500">{selected.id}</div>
                <div>
                  Next attempt: <span className="font-medium">{formatTimestamp(selected.nextAttemptAt)}</span>
                </div>
              </div>

              {(selected.status === 'dead' || selected.status === 'failed') &&
                selected.endpointEnabled && (
                  <button
                    type="button"
                    disabled={busyReplayId === selected.id}
                    onClick={() => void handleReplay(selected.id)}
                    className="w-full rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  >
                    {busyReplayId === selected.id ? 'Replaying...' : 'Replay delivery'}
                  </button>
                )}

              <div className="space-y-2">
                {selected.attempts && selected.attempts.length > 0 ? (
                  selected.attempts.map((a, idx) => (
                    <div
                      key={a.id}
                      className="rounded-md border border-zinc-200 p-2.5 text-xs dark:border-zinc-800"
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span>Attempt #{idx + 1}</span>
                        <span className="font-mono">{a.responseCode ?? 'ERR'}</span>
                      </div>
                      {a.error && (
                        <p className="mt-1 font-mono text-rose-600 dark:text-rose-400">
                          {a.error}
                        </p>
                      )}
                      <div className="mt-1 flex justify-between text-[11px] text-zinc-500">
                        <span>{a.durationMs} ms</span>
                        <span>{formatTimestamp(a.createdAt)}</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="text-xs text-zinc-500">No delivery attempts recorded yet.</p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

export default function DeliveriesPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-zinc-50 text-sm text-zinc-500 dark:bg-zinc-950">
          Loading deliveries...
        </div>
      }
    >
      <DeliveriesContent />
    </Suspense>
  );
}

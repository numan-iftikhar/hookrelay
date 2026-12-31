'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { apiJson, type EventItem, formatTimestamp } from '@/lib/types';

export default function EventsPage() {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [typeFilter, setTypeFilter] = useState('');
  const [eventType, setEventType] = useState('order.created');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [payloadText, setPayloadText] = useState('{\n  "orderId": 1001\n}');
  const [selected, setSelected] = useState<EventItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const qs = typeFilter.trim()
        ? `?type=${encodeURIComponent(typeFilter.trim())}&limit=50`
        : '?limit=50';
      const data = await apiJson<EventItem[]>(`/api/proxy/events${qs}`);
      setEvents(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load events');
    }
  }, [typeFilter]);

  useEffect(() => {
    let active = true;
    const qs = typeFilter.trim()
      ? `?type=${encodeURIComponent(typeFilter.trim())}&limit=50`
      : '?limit=50';
    apiJson<EventItem[]>(`/api/proxy/events${qs}`)
      .then((data) => {
        if (active) setEvents(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load events');
      });
    return () => {
      active = false;
    };
  }, [typeFilter]);

  async function handleSendEvent(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(payloadText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Payload must be a JSON object');
      }
      payload = parsed as Record<string, unknown>;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid JSON payload');
      return;
    }

    const key = idempotencyKey.trim() || `evt_${crypto.randomUUID()}`;
    setBusy(true);
    try {
      const created = await apiJson<{ id: string }>('/api/proxy/events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ type: eventType.trim(), payload }),
      });
      setNotice(`Accepted event ${created.id} (key: ${key})`);
      setIdempotencyKey('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send event');
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppShell
      title="Events"
      description="Inspect accepted events and publish test events with an idempotency key."
    >
      <form
        onSubmit={handleSendEvent}
        className="mb-6 space-y-3 rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="eventType" className="block text-xs font-medium text-zinc-500">
              Event type
            </label>
            <input
              id="eventType"
              type="text"
              required
              value={eventType}
              onChange={(e) => setEventType(e.target.value)}
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-950"
            />
          </div>
          <div>
            <label htmlFor="idempotencyKey" className="block text-xs font-medium text-zinc-500">
              Idempotency-Key (optional, auto-generated if empty)
            </label>
            <input
              id="idempotencyKey"
              type="text"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="evt_..."
              className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-950"
            />
          </div>
        </div>
        <div>
          <label htmlFor="payload" className="block text-xs font-medium text-zinc-500">
            JSON payload
          </label>
          <textarea
            id="payload"
            rows={4}
            value={payloadText}
            onChange={(e) => setPayloadText(e.target.value)}
            className="mt-1 w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-950"
          />
        </div>
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {busy ? 'Sending...' : 'Send event'}
        </button>
      </form>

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

      <div className="mb-4 flex items-center gap-2">
        <input
          type="text"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          placeholder="Filter by event type..."
          className="w-64 rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          {events.length === 0 ? (
            <p className="px-5 py-8 text-sm text-zinc-500">No events found.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium">Idempotency key</th>
                    <th className="px-4 py-2.5 font-medium">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                  {events.map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => setSelected(ev)}
                      className={`cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800/50 ${
                        selected?.id === ev.id ? 'bg-zinc-50 dark:bg-zinc-800/60' : ''
                      }`}
                    >
                      <td className="px-4 py-3 font-mono text-xs">{ev.type}</td>
                      <td className="px-4 py-3 font-mono text-xs text-zinc-600 dark:text-zinc-400">
                        {ev.idempotencyKey}
                      </td>
                      <td className="px-4 py-3 text-xs text-zinc-500">
                        {formatTimestamp(ev.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-sm font-semibold">Event payload</h2>
          {selected ? (
            <div className="mt-3 space-y-2 text-xs">
              <div className="font-mono text-zinc-500">{selected.id}</div>
              <pre className="overflow-x-auto rounded-md bg-zinc-100 p-3 font-mono text-xs dark:bg-zinc-950">
                {JSON.stringify(selected.payload, null, 2)}
              </pre>
            </div>
          ) : (
            <p className="mt-3 text-xs text-zinc-500">Select an event to inspect its payload.</p>
          )}
        </div>
      </div>
    </AppShell>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { AppShell } from '@/components/AppShell';
import { apiJson, type EndpointItem } from '@/lib/types';

export default function EndpointsPage() {
  const [endpoints, setEndpoints] = useState<EndpointItem[]>([]);
  const [url, setUrl] = useState('');
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await apiJson<EndpointItem[]>('/api/proxy/endpoints');
      setEndpoints(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load endpoints');
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiJson<EndpointItem[]>('/api/proxy/endpoints')
      .then((data) => {
        if (active) setEndpoints(data);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load endpoints');
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNewSecret(null);
    setBusy(true);
    try {
      const created = await apiJson<EndpointItem>('/api/proxy/endpoints', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      setUrl('');
      setNewSecret(created.secret ?? null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create endpoint');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggle(ep: EndpointItem) {
    setError(null);
    try {
      await apiJson(`/api/proxy/endpoints/${ep.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !ep.enabled }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update endpoint');
    }
  }

  async function handleDisable(ep: EndpointItem) {
    setError(null);
    try {
      await apiJson(`/api/proxy/endpoints/${ep.id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disable endpoint');
    }
  }

  return (
    <AppShell
      title="Endpoints"
      description="Register public HTTPS webhook receiver URLs. Signing secrets are returned once upon creation."
    >
      <form
        onSubmit={handleCreate}
        className="mb-6 flex flex-col gap-3 rounded-xl border border-zinc-200 bg-white p-5 sm:flex-row dark:border-zinc-800 dark:bg-zinc-900"
      >
        <input
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://example.com/webhooks/hookrelay"
          className="flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950"
        />
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
        >
          {busy ? 'Adding...' : 'Add endpoint'}
        </button>
      </form>

      {error && (
        <div className="mb-6 rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300">
          {error}
        </div>
      )}

      {newSecret && (
        <div className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-semibold">Endpoint signing secret (shown once)</p>
              <p className="mt-1 text-xs">
                Verify incoming webhooks with HMAC-SHA256 over <code>timestamp.body</code>.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setNewSecret(null)}
              className="text-xs font-medium underline"
            >
              Dismiss
            </button>
          </div>
          <code className="mt-3 block break-all rounded bg-white p-2 font-mono text-xs text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
            {newSecret}
          </code>
        </div>
      )}

      <div className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        {endpoints.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-500">No endpoints registered yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-200 text-xs text-zinc-500 dark:border-zinc-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">URL</th>
                  <th className="px-5 py-2.5 font-medium">Status</th>
                  <th className="px-5 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
                {endpoints.map((ep) => (
                  <tr key={ep.id}>
                    <td className="px-5 py-3">
                      <div className="font-mono text-xs">{ep.url}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-zinc-400">{ep.id}</div>
                    </td>
                    <td className="px-5 py-3">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          ep.enabled
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                        }`}
                      >
                        {ep.enabled ? 'enabled' : 'disabled'}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleToggle(ep)}
                          className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                        >
                          {ep.enabled ? 'Disable' : 'Enable'}
                        </button>
                        {ep.enabled && (
                          <button
                            type="button"
                            onClick={() => handleDisable(ep)}
                            className="rounded-md border border-rose-300 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/50"
                          >
                            Soft delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}

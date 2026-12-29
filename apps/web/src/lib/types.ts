export interface EndpointItem {
  id: string;
  url: string;
  enabled: boolean;
  secret?: string;
}

export interface EventItem {
  id: string;
  type: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface DeliveryAttemptItem {
  id: string;
  responseCode: number | null;
  error: string | null;
  durationMs: number;
  createdAt: string;
}

export interface DeliveryItem {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointUrl: string;
  endpointEnabled: boolean;
  status: 'pending' | 'delivered' | 'failed' | 'dead';
  nextAttemptAt: string | null;
  createdAt: string;
  eventPayload?: Record<string, unknown>;
  attempts?: DeliveryAttemptItem[];
}

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

export function statusBadgeClass(status: DeliveryItem['status']): string {
  switch (status) {
    case 'delivered':
      return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';
    case 'failed':
      return 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300';
    case 'dead':
      return 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300';
    default:
      return 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300';
  }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    cache: 'no-store',
  });
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = { message: text };
  }
  if (!res.ok) {
    const errObj = data as { error?: string; message?: string } | undefined;
    const msg =
      (Array.isArray(errObj?.message) ? errObj?.message.join(', ') : errObj?.message) ??
      errObj?.error ??
      `Request failed (${res.status})`;
    const error = new Error(msg) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return data as T;
}

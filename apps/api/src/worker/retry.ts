export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_BASE_BACKOFF_MS = 1_000;
export const DEFAULT_MAX_BACKOFF_MS = 5 * 60_000;

export function getMaxAttempts(): number {
  const value = Number(process.env.DELIVERY_MAX_ATTEMPTS);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : DEFAULT_MAX_ATTEMPTS;
}

/**
 * Exponential backoff with jitter (50%-100% of the capped exponential delay)
 * so failed deliveries spread out instead of retrying in lockstep.
 */
export function computeBackoffMs(
  attempt: number,
  options: { baseMs?: number; maxMs?: number; rng?: () => number } = {},
): number {
  const baseMs = options.baseMs ?? Number(process.env.DELIVERY_RETRY_BASE_MS ?? DEFAULT_BASE_BACKOFF_MS);
  const maxMs = options.maxMs ?? Number(process.env.DELIVERY_RETRY_MAX_MS ?? DEFAULT_MAX_BACKOFF_MS);
  const rng = options.rng ?? Math.random;

  const exponent = Math.max(0, attempt - 1);
  const capped = Math.min(maxMs, baseMs * 2 ** exponent);
  const jitterFactor = 0.5 + rng() * 0.5;
  return Math.max(1, Math.round(capped * jitterFactor));
}

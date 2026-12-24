import { useCallback, useEffect, useMemo, useState } from 'react';

export interface WebhookDelivery {
  id: string;
  url: string;
  event: string;
  payload: unknown;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  lastError?: string;
  createdAt: number;
  deliveredAt?: number;
}

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;
const DEAD_LETTER_KEY = 'webhook-dead-letters';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadDeadLetters(): WebhookDelivery[] {
  try {
    const raw = localStorage.getItem(DEAD_LETTER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveDeadLetters(deliveries: WebhookDelivery[]): void {
  try {
    localStorage.setItem(DEAD_LETTER_KEY, JSON.stringify(deliveries));
  } catch {
    // Storage unavailable; dead letters remain in memory only.
  }
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Delivers a webhook with exponential backoff retries. Returns the final
 * delivery record; if all attempts fail the record is marked `failed` so the
 * caller can persist it to the dead-letter store.
 */
export async function deliverWebhookWithRetry(
  url: string,
  event: string,
  payload: unknown,
): Promise<WebhookDelivery> {
  const delivery: WebhookDelivery = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url,
    event,
    payload,
    status: 'pending',
    attempts: 0,
    createdAt: Date.now(),
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    delivery.attempts = attempt;
    try {
      const response = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, payload }),
      });
      if (response.ok) {
        delivery.status = 'delivered';
        delivery.deliveredAt = Date.now();
        delivery.lastError = undefined;
        return delivery;
      }
      delivery.lastError = `HTTP ${response.status}`;
    } catch (err) {
      delivery.lastError = err instanceof Error ? err.message : String(err);
    }

    if (attempt < MAX_ATTEMPTS) {
      await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }

  delivery.status = 'failed';
  return delivery;
}

/**
 * Sends a test webhook using the same retry/backoff path as real deliveries.
 * Failed deliveries are recorded in the dead-letter store.
 */
export async function sendTestWebhook(url: string, payload: unknown = { test: true }): Promise<WebhookDelivery> {
  const delivery = await deliverWebhookWithRetry(url, 'test', payload);
  if (delivery.status === 'failed') {
    const deadLetters = loadDeadLetters();
    deadLetters.unshift(delivery);
    saveDeadLetters(deadLetters);
  }
  return delivery;
}

export default function WebhookLog() {
  const [deadLetters, setDeadLetters] = useState<WebhookDelivery[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    setDeadLetters(loadDeadLetters());
  }, []);

  const refresh = useCallback(() => {
    setDeadLetters(loadDeadLetters());
  }, []);

  const retry = useCallback(async (delivery: WebhookDelivery) => {
    const result = await deliverWebhookWithRetry(delivery.url, delivery.event, delivery.payload);
    setDeadLetters((prev) => {
      const next = result.status === 'delivered'
        ? prev.filter((d) => d.id !== delivery.id)
        : prev.map((d) => (d.id === delivery.id ? result : d));
      saveDeadLetters(next);
      return next;
    });
  }, []);

  const clearAll = useCallback(() => {
    saveDeadLetters([]);
    setDeadLetters([]);
  }, []);

  const sorted = useMemo(
    () => [...deadLetters].sort((a, b) => b.createdAt - a.createdAt),
    [deadLetters],
  );

  return (
    <div className="webhook-log">
      <div className="webhook-log__header">
        <h3>Dead-letter queue</h3>
        <div className="webhook-log__actions">
          <button type="button" onClick={refresh}>Refresh</button>
          <button type="button" onClick={clearAll} disabled={sorted.length === 0}>
            Clear all
          </button>
        </div>
      </div>

      {sorted.length === 0 ? (
        <p className="webhook-log__empty">No failed webhook deliveries.</p>
      ) : (
        <ul className="webhook-log__list">
          {sorted.map((delivery) => (
            <li key={delivery.id} className="webhook-log__item">
              <div className="webhook-log__summary">
                <span className="webhook-log__event">{delivery.event}</span>
                <span className="webhook-log__url">{delivery.url}</span>
                <span className="webhook-log__attempts">
                  {delivery.attempts} attempt{delivery.attempts === 1 ? '' : 's'}
                </span>
                <span className="webhook-log__error">{delivery.lastError}</span>
                <button
                  type="button"
                  onClick={() => setExpandedId(expandedId === delivery.id ? null : delivery.id)}
                >
                  {expandedId === delivery.id ? 'Hide' : 'Details'}
                </button>
                <button type="button" onClick={() => retry(delivery)}>
                  Retry
                </button>
              </div>
              {expandedId === delivery.id && (
                <pre className="webhook-log__payload">
                  {JSON.stringify(delivery.payload, null, 2)}
                </pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

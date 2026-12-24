export interface WebhookPayload {
  event: string;
  data: unknown;
  timestamp?: string;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  status?: number;
  attempts: number;
  error?: string;
}

export interface DeadLetterEntry {
  id: string;
  url: string;
  payload: WebhookPayload;
  attempts: number;
  lastError: string;
  failedAt: string;
}

export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_BASE_DELAY_MS = 500;
const DEFAULT_MAX_DELAY_MS = 8000;
const DEFAULT_TIMEOUT_MS = 10000;

const deadLetters: DeadLetterEntry[] = [];

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeBackoff(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exponential = baseDelayMs * Math.pow(2, attempt - 1);
  const jitter = Math.random() * baseDelayMs * 0.25;
  return Math.min(exponential + jitter, maxDelayMs);
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function deliverWebhook(
  url: string,
  payload: WebhookPayload,
  options: RetryOptions = {},
): Promise<WebhookDeliveryResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;

  let lastError = 'Unknown error';
  let lastStatus: number | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        timeoutMs,
        fetchImpl,
      );

      lastStatus = response.status;

      if (response.ok) {
        return { ok: true, status: response.status, attempts: attempt };
      }

      lastError = `HTTP ${response.status}`;

      if (!isRetryableStatus(response.status)) {
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }

    if (attempt < maxAttempts) {
      await sleep(computeBackoff(attempt, baseDelayMs, maxDelayMs));
    }
  }

  recordDeadLetter(url, payload, maxAttempts, lastError);

  return { ok: false, status: lastStatus, attempts: maxAttempts, error: lastError };
}

export async function sendTestWebhook(
  url: string,
  payload: WebhookPayload = { event: 'test', data: { message: 'Test webhook' } },
  options: RetryOptions = {},
): Promise<WebhookDeliveryResult> {
  return deliverWebhook(url, payload, options);
}

function recordDeadLetter(
  url: string,
  payload: WebhookPayload,
  attempts: number,
  lastError: string,
): void {
  deadLetters.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url,
    payload,
    attempts,
    lastError,
    failedAt: new Date().toISOString(),
  });
  if (deadLetters.length > 100) {
    deadLetters.length = 100;
  }
}

export function getDeadLetters(): DeadLetterEntry[] {
  return [...deadLetters];
}

export function clearDeadLetters(): void {
  deadLetters.length = 0;
}

export async function retryDeadLetter(
  id: string,
  options: RetryOptions = {},
): Promise<WebhookDeliveryResult | null> {
  const index = deadLetters.findIndex((entry) => entry.id === id);
  if (index === -1) return null;
  const entry = deadLetters[index];
  const result = await deliverWebhook(entry.url, entry.payload, options);
  if (result.ok) {
    deadLetters.splice(index, 1);
  }
  return result;
}

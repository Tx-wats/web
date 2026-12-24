export interface WebhookDeliveryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  attempts: number;
  status?: number;
  error?: string;
}

export interface DeadLetterEntry {
  id: string;
  url: string;
  payload: unknown;
  attempts: number;
  status?: number;
  error: string;
  failedAt: string;
}

const DEFAULT_MAX_ATTEMPTS = 3;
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
  return Math.min(maxDelayMs, exponential + jitter);
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

async function attemptFetch(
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
  payload: unknown,
  options: WebhookDeliveryOptions = {},
): Promise<WebhookDeliveryResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;

  const init: RequestInit = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  };

  let lastStatus: number | undefined;
  let lastError = 'Unknown webhook delivery error';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await attemptFetch(url, init, timeoutMs, fetchImpl);
      lastStatus = response.status;

      if (response.ok) {
        return { ok: true, attempts: attempt, status: response.status };
      }

      lastError = `Webhook responded with status ${response.status}`;
      if (!isRetryableStatus(response.status) || attempt === maxAttempts) {
        break;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt === maxAttempts) {
        break;
      }
    }

    await sleep(computeBackoff(attempt, baseDelayMs, maxDelayMs));
  }

  recordDeadLetter({ url, payload, attempts: maxAttempts, status: lastStatus, error: lastError });
  return { ok: false, attempts: maxAttempts, status: lastStatus, error: lastError };
}

function recordDeadLetter(entry: Omit<DeadLetterEntry, 'id' | 'failedAt'>): void {
  deadLetters.unshift({
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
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

export async function sendTestWebhook(
  url: string,
  payload: unknown = { event: 'test', timestamp: new Date().toISOString() },
  options: WebhookDeliveryOptions = {},
): Promise<WebhookDeliveryResult> {
  return deliverWebhook(url, payload, options);
}

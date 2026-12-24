import { NextRequest, NextResponse } from 'next/server';

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;

interface DeadLetterEntry {
  id: string;
  url: string;
  payload: unknown;
  attempts: number;
  lastError: string;
  failedAt: string;
}

// In-memory dead-letter store for deliveries that exhaust all retries.
// Exposed via GET so failed deliveries can be inspected.
const deadLetters: DeadLetterEntry[] = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverWithRetry(
  url: string,
  payload: unknown,
): Promise<{ ok: boolean; attempts: number; lastError?: string }> {
  let lastError = 'Unknown error';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (res.ok) {
        return { ok: true, attempts: attempt };
      }

      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timeout);
    }

    if (attempt < MAX_ATTEMPTS) {
      // Exponential backoff: 500ms, 1000ms, ...
      await sleep(BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }

  return { ok: false, attempts: MAX_ATTEMPTS, lastError };
}

export async function POST(request: NextRequest) {
  let body: { url?: string; payload?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { url, payload } = body;
  if (!url || typeof url !== 'string') {
    return NextResponse.json({ error: 'Missing webhook url' }, { status: 400 });
  }

  const result = await deliverWithRetry(url, payload ?? {});

  if (!result.ok) {
    const entry: DeadLetterEntry = {
      id: crypto.randomUUID(),
      url,
      payload: payload ?? {},
      attempts: result.attempts,
      lastError: result.lastError ?? 'Unknown error',
      failedAt: new Date().toISOString(),
    };
    deadLetters.push(entry);

    return NextResponse.json(
      {
        success: false,
        attempts: result.attempts,
        error: result.lastError,
        deadLetterId: entry.id,
      },
      { status: 502 },
    );
  }

  return NextResponse.json({ success: true, attempts: result.attempts });
}

export async function GET() {
  return NextResponse.json({ deadLetters });
}

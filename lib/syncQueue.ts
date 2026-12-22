import { isApiConfigured } from './api';

export interface SyncQueueItem {
  id: string;
  nextAttemptAt: number;
  [key: string]: unknown;
}

const QUEUE_STORAGE_KEY = 'syncQueue';
const PAUSED_STORAGE_KEY = 'syncQueuePaused';

function readQueue(): SyncQueueItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SyncQueueItem[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: SyncQueueItem[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
  } catch {
    // ignore storage failures
  }
}

/**
 * Whether the queue is paused (e.g. after a 401 until an API key is saved).
 */
export function isSyncQueuePaused(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(PAUSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Pause the queue without consuming attempts. Used on 401 responses.
 */
export function pauseSyncQueue(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PAUSED_STORAGE_KEY, '1');
  } catch {
    // ignore storage failures
  }
  clearTimer();
}

/**
 * Resume the queue after an API key has been saved.
 */
export function resumeSyncQueue(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(PAUSED_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
  scheduleNext();
}

/**
 * Remove queued items whose contract no longer exists locally.
 * `exists` returns false for contracts that have been deleted locally.
 */
export function pruneSyncQueue(exists: (contractId: string) => boolean): void {
  const queue = readQueue();
  const kept = queue.filter((item) => {
    const contractId = typeof item.contractId === 'string' ? item.contractId : item.id;
    return exists(contractId);
  });
  if (kept.length !== queue.length) {
    writeQueue(kept);
    notifySyncQueueChanged();
  }
}

/**
 * Return the current pending sync queue. Used by the offline banner to show
 * how many changes are waiting to sync.
 */
export function getSyncQueue(): SyncQueueItem[] {
  return readQueue();
}

let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;
let onDue: (() => void) | null = null;

function clearTimer(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
}

function scheduleNext(): void {
  clearTimer();
  if (!started) return;
  if (isSyncQueuePaused()) return;
  if (typeof document !== 'undefined' && document.hidden) return;

  const queue = readQueue();
  if (queue.length === 0) return;

  const now = Date.now();
  const earliest = queue.reduce((min, item) => {
    const retryAfter =
      typeof item.retryAfterAt === 'number' ? item.retryAfterAt : 0;
    const due = Math.max(item.nextAttemptAt, retryAfter);
    return due < min ? due : min;
  }, Math.max(queue[0].nextAttemptAt, typeof queue[0].retryAfterAt === 'number' ? queue[0].retryAfterAt : 0));
  const delay = Math.max(0, earliest - now);

  timer = setTimeout(() => {
    timer = null;
    if (onDue) onDue();
    scheduleNext();
  }, delay);
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined') return;
  if (document.hidden) {
    clearTimer();
  } else {
    scheduleNext();
  }
}

function handleStorage(event: StorageEvent): void {
  if (
    event.key === QUEUE_STORAGE_KEY ||
    event.key === PAUSED_STORAGE_KEY ||
    event.key === null
  ) {
    scheduleNext();
  }
}

/**
 * Start the sync retry runner. Skips entirely when no API is configured.
 * Schedules a single timer for the earliest `nextAttemptAt` and re-arms on
 * queue changes and tab visibility changes.
 */
export function startSyncRetries(callback?: () => void): void {
  if (typeof window === 'undefined') return;
  if (!isApiConfigured()) return;
  if (started) return;
  if (isSyncQueuePaused()) return;

  started = true;
  onDue = callback ?? null;

  window.addEventListener('storage', handleStorage);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  scheduleNext();
}

/**
 * Re-arm the timer after a queue mutation performed in this tab.
 */
export function notifySyncQueueChanged(): void {
  if (!started) return;
  scheduleNext();
}

/**
 * Re-arm the timer after an API key is saved, resuming a paused queue.
 */
export function notifyApiKeySaved(): void {
  resumeSyncQueue();
}

export function stopSyncRetries(): void {
  if (!started) return;
  started = false;
  onDue = null;
  clearTimer();
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', handleStorage);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  }
}

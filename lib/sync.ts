import { SyncQueueItem, SyncResult } from './types';

const inFlight = new Set<string>();
const LEADER_LOCK_NAME = 'sync-retry-runner-leader';
const LEADER_CHANNEL_NAME = 'sync-retry-runner-leader';

/** Maximum number of alerts/contracts kept locally. */
export const LOCAL_ALERT_LIMIT = 500;

/** Default page size requested from tx-watch-core. */
export const DEFAULT_PAGE_LIMIT = 100;

/** Persisted cursor for a paginated sync, keyed by queue item id. */
export interface SyncCursor {
  cursor: string | null;
  fetched: number;
}

const CURSOR_STORAGE_PREFIX = 'sync-cursor:';

function cursorStorageKey(itemId: string): string {
  return `${CURSOR_STORAGE_PREFIX}${itemId}`;
}

/**
 * Loads the persisted cursor for a queue item, if any. Returns null when no
 * progress has been recorded yet.
 */
export function loadSyncCursor(itemId: string): SyncCursor | null {
  if (typeof localStorage === 'undefined') {
    return null;
  }
  try {
    const raw = localStorage.getItem(cursorStorageKey(itemId));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<SyncCursor>;
    if (typeof parsed.fetched !== 'number') {
      return null;
    }
    return {
      cursor: typeof parsed.cursor === 'string' ? parsed.cursor : null,
      fetched: parsed.fetched,
    };
  } catch {
    return null;
  }
}

/** Persists the cursor for a queue item so progress survives a failure. */
export function saveSyncCursor(itemId: string, cursor: SyncCursor): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(cursorStorageKey(itemId), JSON.stringify(cursor));
  } catch {
    // Storage may be unavailable (quota, private mode); progress is best-effort.
  }
}

/** Clears the persisted cursor once a paginated sync has completed. */
export function clearSyncCursor(itemId: string): void {
  if (typeof localStorage === 'undefined') {
    return;
  }
  try {
    localStorage.removeItem(cursorStorageKey(itemId));
  } catch {
    // Ignore storage errors.
  }
}

/** A single page returned by tx-watch-core. */
export interface SyncPage<T> {
  items: T[];
  /** Opaque cursor for the next page, or null when there are no more pages. */
  nextCursor: string | null;
}

export interface PaginatedSyncOptions<T> {
  /** Queue item id used to persist per-page progress. */
  itemId: string;
  /** Fetches one page starting at `cursor` (null for the first page). */
  fetchPage: (cursor: string | null, limit: number) => Promise<SyncPage<T>>;
  /** Persists a fetched page locally. */
  savePage: (items: T[]) => Promise<void>;
  /** Maximum number of items to fetch overall. Defaults to LOCAL_ALERT_LIMIT. */
  localLimit?: number;
  /** Page size requested per call. Defaults to DEFAULT_PAGE_LIMIT. */
  pageLimit?: number;
  /** Stops paging once this predicate matches an item (e.g. last known alert). */
  isLastKnown?: (item: T) => boolean;
}

/**
 * Fetches pages until the local limit, the last known alert, or the end of the
 * remote history is reached. Each page is saved immediately and the cursor is
 * persisted so an interrupted load resumes from the last completed page.
 */
export async function loadPaginatedSync<T>(
  options: PaginatedSyncOptions<T>,
): Promise<{ fetched: number; completed: boolean }> {
  const {
    itemId,
    fetchPage,
    savePage,
    localLimit = LOCAL_ALERT_LIMIT,
    pageLimit = DEFAULT_PAGE_LIMIT,
    isLastKnown,
  } = options;

  const saved = loadSyncCursor(itemId);
  let cursor: string | null = saved ? saved.cursor : null;
  let fetched = saved ? saved.fetched : 0;

  while (fetched < localLimit) {
    const remaining = localLimit - fetched;
    const limit = Math.min(pageLimit, remaining);
    const page = await fetchPage(cursor, limit);

    if (page.items.length === 0) {
      clearSyncCursor(itemId);
      return { fetched, completed: true };
    }

    await savePage(page.items);
    fetched += page.items.length;

    const reachedLastKnown = isLastKnown
      ? page.items.some((item) => isLastKnown(item))
      : false;

    if (reachedLastKnown || page.nextCursor === null || fetched >= localLimit) {
      clearSyncCursor(itemId);
      return { fetched, completed: true };
    }

    cursor = page.nextCursor;
    saveSyncCursor(itemId, { cursor, fetched });
  }

  clearSyncCursor(itemId);
  return { fetched, completed: true };
}

/**
 * Runs `fn` only if this tab currently holds the leader lock.
 * Uses `navigator.locks` when available, falling back to a BroadcastChannel
 * based election so that only a single tab replays the sync queue at a time.
 */
async function withLeaderLock<T>(fn: () => Promise<T>): Promise<T | null> {
  if (typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks) {
    return navigator.locks.request(
      LEADER_LOCK_NAME,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) {
          return null;
        }
        return fn();
      },
    );
  }

  return withBroadcastChannelLeader(fn);
}

/**
 * Fallback leader election for browsers without `navigator.locks`.
 * The first tab to claim the channel name becomes leader; other tabs skip.
 */
async function withBroadcastChannelLeader<T>(fn: () => Promise<T>): Promise<T | null> {
  if (typeof BroadcastChannel === 'undefined') {
    return fn();
  }

  const channel = new BroadcastChannel(LEADER_CHANNEL_NAME);
  let isLeader = true;

  const onMessage = (event: MessageEvent) => {
    if (event.data === 'leader-claim') {
      isLeader = false;
    }
  };

  channel.addEventListener('message', onMessage);
  channel.postMessage('leader-claim');

  // Give other tabs a tick to respond before deciding leadership.
  await new Promise((resolve) => setTimeout(resolve, 0));

  try {
    if (!isLeader) {
      return null;
    }
    return await fn();
  } finally {
    channel.removeEventListener('message', onMessage);
    channel.close();
  }
}

/**
 * Replays pending sync queue items. Only the elected leader tab performs the
 * replay, and the per-tab `inFlight` guard prevents overlapping runs within a
 * single tab.
 */
export async function retryPendingSyncs(
  getPending: () => Promise<SyncQueueItem[]>,
  send: (item: SyncQueueItem) => Promise<SyncResult>,
  loadPaginated?: (item: SyncQueueItem) => Promise<void>,
): Promise<void> {
  await withLeaderLock(async () => {
    const pending = await getPending();

    for (const item of pending) {
      if (inFlight.has(item.id)) {
        continue;
      }

      inFlight.add(item.id);
      try {
        if (loadPaginated) {
          await loadPaginated(item);
        } else {
          await send(item);
        }
      } finally {
        inFlight.delete(item.id);
      }
    }
  });
}

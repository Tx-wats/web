/**
 * Alert polling helpers.
 *
 * Each watched contract is polled on its own loop. To avoid all clients and
 * contracts firing in lock-step (thundering herd after a core outage), the
 * poll delay is jittered by ±20%.
 *
 * Batched polling uses an *assumed* core route:
 *   GET /alerts?contracts=<id:net,…>&since=<iso>
 * If that route is unavailable or fails, callers fall back to per-contract
 * requests via `fetchAlertsPerContract`.
 */

export const BASE_POLL_INTERVAL_MS = 30_000;
export const JITTER_RATIO = 0.2;
/** Overlap applied to the `since` cursor so late-arriving alerts are not missed. */
export const DEFAULT_OVERLAP_MS = 5 * 60_000;
/** Default page size when paging through alert histories. */
export const DEFAULT_PAGE_LIMIT = 500;

export interface WatchedContract {
  id: string;
  network: string;
}

export interface AlertRecord {
  contractId: string;
  network: string;
  [key: string]: unknown;
}

/**
 * Apply ±20% random jitter to a base delay.
 * Result is always within [base * 0.8, base * 1.2].
 */
export function nextPollDelay(
  baseMs: number = BASE_POLL_INTERVAL_MS,
  random: () => number = Math.random,
): number {
  const spread = baseMs * JITTER_RATIO;
  // random() in [0, 1) -> offset in [-spread, +spread)
  const offset = (random() * 2 - 1) * spread;
  return Math.round(baseMs + offset);
}

export interface PageOptions {
  /** Maximum number of alerts to keep locally (retention limit). */
  limit?: number;
  /** Page size requested from the core. */
  pageLimit?: number;
  /** Called after each page is fetched so progress survives a failure. */
  onPage?: (page: AlertRecord[]) => void | Promise<void>;
}

/**
 * Subtract an overlap window from an ISO timestamp so alerts recorded slightly
 * out of order (e.g. after a ledger catch-up) are still fetched. Duplicates are
 * removed by the existing duplicate check downstream.
 */
export function applyOverlap(
  since: string,
  overlapMs: number = DEFAULT_OVERLAP_MS,
): string {
  const ts = Date.parse(since);
  if (Number.isNaN(ts)) return since;
  return new Date(ts - overlapMs).toISOString();
}

/** Build the assumed batched core route URL. */
export function buildBatchAlertsUrl(
  contracts: WatchedContract[],
  since: string,
  baseUrl = "",
  page?: { limit?: number; cursor?: string },
): string {
  const ids = contracts.map((c) => `${c.id}:${c.network}`).join(",");
  const params = new URLSearchParams({ contracts: ids, since });
  if (page?.limit !== undefined) params.set("limit", String(page.limit));
  if (page?.cursor) params.set("cursor", page.cursor);
  return `${baseUrl}/alerts?${params.toString()}`;
}

/** Build a per-contract alerts URL (fallback path). */
export function buildContractAlertsUrl(
  contract: WatchedContract,
  since: string,
  baseUrl = "",
  page?: { limit?: number; cursor?: string },
): string {
  const params = new URLSearchParams({
    contracts: `${contract.id}:${contract.network}`,
    since,
  });
  if (page?.limit !== undefined) params.set("limit", String(page.limit));
  if (page?.cursor) params.set("cursor", page.cursor);
  return `${baseUrl}/alerts?${params.toString()}`;
}

interface PageResponse {
  alerts: AlertRecord[];
  cursor?: string | null;
}

async function fetchPage(url: string, signal?: AbortSignal): Promise<PageResponse> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`alerts request failed: ${res.status}`);
  }
  const body = (await res.json()) as AlertRecord[] | PageResponse;
  if (Array.isArray(body)) {
    return { alerts: body, cursor: null };
  }
  return { alerts: body.alerts ?? [], cursor: body.cursor ?? null };
}

async function fetchAllPages(
  buildUrl: (cursor?: string) => string,
  options: PageOptions,
  signal?: AbortSignal,
): Promise<AlertRecord[]> {
  const limit = options.limit ?? DEFAULT_PAGE_LIMIT;
  const pageLimit = options.pageLimit ?? limit;
  const collected: AlertRecord[] = [];
  let cursor: string | undefined;

  while (collected.length < limit) {
    const page = await fetchPage(buildUrl(cursor), signal);
    if (page.alerts.length === 0) break;
    const remaining = limit - collected.length;
    const slice = page.alerts.slice(0, remaining);
    collected.push(...slice);
    if (options.onPage) {
      await options.onPage(slice);
    }
    if (!page.cursor || page.cursor === cursor) break;
    cursor = page.cursor;
  }

  return collected;
}

/**
 * Fetch alerts for a single contract. Used as the per-contract fallback when
 * the batched route is unavailable or fails.
 */
export async function fetchAlertsPerContract(
  contracts: WatchedContract[],
  since: string,
  baseUrl = "",
  signal?: AbortSignal,
  options: PageOptions = {},
): Promise<AlertRecord[]> {
  const results = await Promise.all(
    contracts.map((c) =>
      fetchAllPages(
        (cursor) =>
          buildContractAlertsUrl(c, since, baseUrl, {
            limit: options.pageLimit ?? options.limit,
            cursor,
          }),
        options,
        signal,
      ),
    ),
  );
  return results.flat();
}

/**
 * Fetch alerts for all watched contracts in one batched request, falling back
 * to per-contract requests if the batched route is unavailable or fails.
 * Pages are fetched until the local limit or the last known alert is reached.
 */
export async function fetchAlerts(
  contracts: WatchedContract[],
  since: string,
  baseUrl = "",
  signal?: AbortSignal,
  options: PageOptions = {},
): Promise<AlertRecord[]> {
  if (contracts.length === 0) return [];
  if (contracts.length === 1) {
    return fetchAlertsPerContract(contracts, since, baseUrl, signal, options);
  }
  try {
    return await fetchAllPages(
      (cursor) =>
        buildBatchAlertsUrl(contracts, since, baseUrl, {
          limit: options.pageLimit ?? options.limit,
          cursor,
        }),
      options,
      signal,
    );
  } catch {
    return fetchAlertsPerContract(contracts, since, baseUrl, signal, options);
  }
}

/**
 * Poll helper: fetch alerts newer than `since` with a short overlap window so
 * late-arriving alerts are not missed. Duplicates are handled downstream.
 */
export async function pollAlerts(
  contracts: WatchedContract[],
  since: string,
  baseUrl = "",
  signal?: AbortSignal,
  overlapMs: number = DEFAULT_OVERLAP_MS,
  options: PageOptions = {},
): Promise<AlertRecord[]> {
  return fetchAlerts(contracts, applyOverlap(since, overlapMs), baseUrl, signal, options);
}

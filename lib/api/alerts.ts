import type { Network } from "@/lib/types";

export interface AlertSubscription {
  contractId: string;
  network: Network;
}

export interface AlertEvent {
  contractId: string;
  network: Network;
  id: string;
  createdAt: string;
  [key: string]: unknown;
}

const BASE_POLL_INTERVAL_MS = 30_000;
const JITTER_RATIO = 0.2;

/**
 * Returns the next poll delay in ms with ±20% random jitter applied so that
 * many watched contracts (and many clients) do not poll in lock-step.
 */
export function nextPollDelay(baseMs: number = BASE_POLL_INTERVAL_MS): number {
  const jitter = (Math.random() * 2 - 1) * JITTER_RATIO;
  return Math.round(baseMs * (1 + jitter));
}

function contractKey(sub: AlertSubscription): string {
  return `${sub.contractId}:${sub.network}`;
}

export interface AlertPageOptions {
  /** Maximum number of alerts to request per page. */
  limit?: number;
  /** Opaque cursor returned by the previous page. */
  cursor?: string;
}

export interface AlertPage {
  alerts: AlertEvent[];
  /** Cursor for the next page, or undefined when there are no more pages. */
  nextCursor?: string;
}

/** Maximum number of alerts retained locally (newest first). */
export const LOCAL_ALERT_LIMIT = 500;

/** Default page size requested from the alerts API. */
export const DEFAULT_PAGE_LIMIT = 100;

function buildBatchUrl(
  subs: AlertSubscription[],
  since?: string,
  page?: AlertPageOptions,
): string {
  const contracts = subs.map(contractKey).join(",");
  const params = new URLSearchParams({ contracts });
  if (since) params.set("since", since);
  if (page?.limit != null) params.set("limit", String(page.limit));
  if (page?.cursor) params.set("cursor", page.cursor);
  return `/alerts?${params.toString()}`;
}

function buildSingleUrl(
  sub: AlertSubscription,
  since?: string,
  page?: AlertPageOptions,
): string {
  const params = new URLSearchParams({
    contract: sub.contractId,
    network: sub.network,
  });
  if (since) params.set("since", since);
  if (page?.limit != null) params.set("limit", String(page.limit));
  if (page?.cursor) params.set("cursor", page.cursor);
  return `/alerts?${params.toString()}`;
}

async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    throw new Error(`Alert request failed (${res.status}): ${url}`);
  }
  return (await res.json()) as T;
}

function parsePage(payload: unknown): AlertPage {
  if (Array.isArray(payload)) {
    return { alerts: payload as AlertEvent[] };
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const alerts = Array.isArray(obj.alerts) ? (obj.alerts as AlertEvent[]) : [];
    const nextCursor =
      typeof obj.nextCursor === "string"
        ? obj.nextCursor
        : typeof obj.next_cursor === "string"
          ? obj.next_cursor
          : undefined;
    return { alerts, nextCursor: nextCursor || undefined };
  }
  return { alerts: [] };
}

function alertKey(alert: AlertEvent): string {
  return `${alert.contractId}:${alert.network}:${alert.id}`;
}

export interface FetchAlertsOptions {
  since?: string;
  signal?: AbortSignal;
  /** Maximum alerts to retain locally (defaults to LOCAL_ALERT_LIMIT). */
  localLimit?: number;
  /** Page size requested per call (defaults to DEFAULT_PAGE_LIMIT). */
  pageLimit?: number;
  /**
   * Called after each page is fetched so callers can persist progress and
   * resume after a failure.
   */
  onPage?: (alerts: AlertEvent[], cursor: string | undefined) => void | Promise<void>;
}

/**
 * Fetches alerts page by page using `limit` and `cursor` query parameters.
 * Stops when the local retention limit is reached, when the last known alert
 * (`since`) is reached, or when the server reports no further pages. Each page
 * is handed to `onPage` as soon as it arrives so progress survives failures.
 */
export async function fetchAlertsPaged(
  subs: AlertSubscription[],
  options: FetchAlertsOptions = {},
): Promise<AlertEvent[]> {
  const {
    since,
    signal,
    localLimit = LOCAL_ALERT_LIMIT,
    pageLimit = DEFAULT_PAGE_LIMIT,
    onPage,
  } = options;

  if (subs.length === 0 || localLimit <= 0) return [];

  const collected: AlertEvent[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;

  const appendPage = (alerts: AlertEvent[]) => {
    const fresh: AlertEvent[] = [];
    for (const alert of alerts) {
      const key = alertKey(alert);
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(alert);
      collected.push(alert);
      if (collected.length >= localLimit) break;
    }
    return fresh;
  };

  const reachedSince = (alerts: AlertEvent[]): boolean => {
    if (!since) return false;
    return alerts.some((a) => typeof a.createdAt === "string" && a.createdAt <= since);
  };

  while (collected.length < localLimit) {
    const pageOpts: AlertPageOptions = { limit: pageLimit, cursor };
    let page: AlertPage;

    if (subs.length > 1) {
      try {
        const raw = await fetchJson<unknown>(buildBatchUrl(subs, since, pageOpts), signal);
        page = parsePage(raw);
      } catch (err) {
        if (signal?.aborted) throw err;
        // Batched route unavailable; fall back to per-contract for this page.
        const results = await Promise.allSettled(
          subs.map((sub) =>
            fetchJson<unknown>(buildSingleUrl(sub, since, pageOpts), signal),
          ),
        );
        const merged: AlertEvent[] = [];
        let nextCursor: string | undefined;
        for (const r of results) {
          if (r.status !== "fulfilled") continue;
          const parsed = parsePage(r.value);
          merged.push(...parsed.alerts);
          if (!nextCursor && parsed.nextCursor) nextCursor = parsed.nextCursor;
        }
        page = { alerts: merged, nextCursor };
      }
    } else {
      const raw = await fetchJson<unknown>(buildSingleUrl(subs[0], since, pageOpts), signal);
      page = parsePage(raw);
    }

    if (page.alerts.length === 0) break;

    const fresh = appendPage(page.alerts);
    if (onPage) await onPage(fresh, page.nextCursor);

    if (reachedSince(page.alerts)) break;
    if (!page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }

  return collected.slice(0, localLimit);
}

/**
 * Fetches alerts for many contracts in a single request using the assumed
 * core route `GET /alerts?contracts=<id:net,…>&since=`. If the batched route
 * is unavailable or fails, falls back to per-contract requests so a single
 * contract failure does not drop the rest.
 */
export async function fetchAlerts(
  subs: AlertSubscription[],
  since?: string,
  signal?: AbortSignal,
  options: Omit<FetchAlertsOptions, "since" | "signal"> = {},
): Promise<AlertEvent[]> {
  return fetchAlertsPaged(subs, { ...options, since, signal });
}

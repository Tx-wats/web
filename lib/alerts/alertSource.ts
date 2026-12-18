import { getAlerts } from "./alertStore";
import type { Alert, AlertNetwork } from "./types";

export interface AlertSource {
  fetchAlerts(contractId: string, network: AlertNetwork, since?: number): Promise<Alert[]>;
}

export interface SyncAlertsOptions {
  contractId: string;
  network: AlertNetwork;
  source: AlertSource;
  onAlerts?: (alerts: Alert[]) => void;
  /**
   * How far before the latest stored alert timestamp to start fetching, in
   * milliseconds. This overlap ensures alerts that arrive late (for example,
   * transactions recorded out of order after the core catches up with the
   * ledger) are still fetched. Duplicates are filtered by the existing
   * duplicate check.
   */
  overlapMs?: number;
}

export const DEFAULT_OVERLAP_MS = 5 * 60 * 1000;

/**
 * Returns the most recent alert timestamp for a given contract on a specific
 * network. The cursor must be network-scoped: the same contract ID can be
 * watched on multiple networks, and a recent alert on one network must not
 * advance the cursor for another.
 */
export function getSinceCursor(contractId: string, network: AlertNetwork): number | undefined {
  const localAlerts = getAlerts(contractId).filter((alert) => alert.network === network);

  if (localAlerts.length === 0) {
    return undefined;
  }

  return localAlerts.reduce((max, alert) => Math.max(max, alert.timestamp), 0);
}

/**
 * Returns the fetch cursor for a contract on a network, backed off by the
 * overlap window so late-arriving alerts are not missed. Returns undefined
 * when no alerts have been stored yet.
 */
export function getOverlappedSinceCursor(
  contractId: string,
  network: AlertNetwork,
  overlapMs: number = DEFAULT_OVERLAP_MS,
): number | undefined {
  const latest = getSinceCursor(contractId, network);

  if (latest === undefined) {
    return undefined;
  }

  return Math.max(0, latest - overlapMs);
}

export async function syncAlerts({
  contractId,
  network,
  source,
  onAlerts,
  overlapMs = DEFAULT_OVERLAP_MS,
}: SyncAlertsOptions): Promise<Alert[]> {
  const since = getOverlappedSinceCursor(contractId, network, overlapMs);

  const fetched = await source.fetchAlerts(contractId, network, since);

  if (fetched.length > 0 && onAlerts) {
    onAlerts(fetched);
  }

  return fetched;
}
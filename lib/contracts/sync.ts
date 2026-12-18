import {
  createContract,
  updateContract,
  validateContractEntry,
  fetchContractsPage,
} from "./api";
import { getContract, putContract, deleteContract } from "./cache";
import {
  getSyncStatus,
  setSyncStatus,
  deleteSyncStatus,
} from "./syncStatus";
import type { WatchedContract } from "./types";

/**
 * Fetch contracts from the server page by page, persisting each page as it
 * arrives so that progress is kept if a later page fails. Stops when the
 * local limit is reached, the server reports no further pages, or the last
 * known contract has been seen.
 */
export async function fetchContracts(options: {
  limit?: number;
  cursor?: string;
  lastKnownId?: string;
} = {}): Promise<WatchedContract[]> {
  const { limit, lastKnownId } = options;
  let cursor = options.cursor;
  const collected: WatchedContract[] = [];

  while (true) {
    const page = await fetchContractsPage({ limit, cursor });
    const entries = page.contracts ?? [];

    for (const entry of entries) {
      const validated = validateContractEntry(entry);
      if (!validated) {
        continue;
      }
      await putContract(validated);
      collected.push(validated);

      if (lastKnownId && validated.id === lastKnownId) {
        return collected;
      }
      if (limit !== undefined && collected.length >= limit) {
        return collected;
      }
    }

    if (!page.nextCursor || page.nextCursor === cursor || entries.length === 0) {
      return collected;
    }
    cursor = page.nextCursor;
  }
}

/**
 * Push a single local contract to the server, reconciling the authoritative
 * server response back into the local cache and sync status.
 */
export async function pushContract(local: WatchedContract): Promise<void> {
  const status = await getSyncStatus(local.id);
  if (!status || status.state === "synced") {
    return;
  }

  let serverRecord: WatchedContract | undefined;

  if (status.state === "created") {
    serverRecord = await createContract(local);
  } else if (status.state === "updated") {
    serverRecord = await updateContract(local);
  } else if (status.state === "deleted") {
    await deleteContract(local.id);
    await deleteSyncStatus(local.id);
    return;
  }

  if (!serverRecord) {
    return;
  }

  const validated = validateContractEntry(serverRecord);
  if (!validated) {
    return;
  }

  const serverId = validated.id;

  if (serverId !== local.id) {
    // Server assigned a new ID: re-key the local record and its sync status.
    await deleteContract(local.id);
    await putContract(validated);
    await deleteSyncStatus(local.id);
    await setSyncStatus(serverId, { state: "synced" });
  } else {
    await putContract(validated);
    await setSyncStatus(serverId, { state: "synced" });
  }
}

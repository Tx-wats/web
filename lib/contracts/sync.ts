import {
  createContract,
  updateContract,
  validateContractEntry,
} from "./api";
import { getContract, putContract, deleteContract } from "./cache";
import {
  getSyncStatus,
  setSyncStatus,
  deleteSyncStatus,
} from "./syncStatus";
import type { WatchedContract } from "./types";

/** Per-contract promise chain used to serialize pushes for the same ID. */
const pushChains = new Map<string, Promise<void>>();

/** Latest `updated_at` that has been sent to the server per contract ID. */
const latestSentUpdatedAt = new Map<string, string>();

/**
 * Push a single local contract to the server, reconciling the authoritative
 * server response back into the local cache and sync status.
 */
export function pushContract(local: WatchedContract): Promise<void> {
  const previous = pushChains.get(local.id) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(() => pushContractInternal(local));

  pushChains.set(local.id, next);
  next.finally(() => {
    if (pushChains.get(local.id) === next) {
      pushChains.delete(local.id);
    }
  });

  return next;
}

async function pushContractInternal(local: WatchedContract): Promise<void> {
  const status = await getSyncStatus(local.id);
  if (!status || status.state === "synced") {
    return;
  }

  const sentUpdatedAt = local.updated_at;
  if (sentUpdatedAt) {
    const latest = latestSentUpdatedAt.get(local.id);
    if (latest && sentUpdatedAt < latest) {
      // A newer version has already been sent; skip this stale push.
      return;
    }
    latestSentUpdatedAt.set(local.id, sentUpdatedAt);
  }

  let serverRecord: WatchedContract | undefined;

  try {
    if (status.state === "created") {
      serverRecord = await createContract(local);
    } else if (status.state === "updated") {
      serverRecord = await updateContract(local);
    } else if (status.state === "deleted") {
      await deleteContract(local.id);
      await deleteSyncStatus(local.id);
      latestSentUpdatedAt.delete(local.id);
      return;
    }
  } catch (error) {
    // Ignore the failure if a newer version has already been sent.
    const latest = latestSentUpdatedAt.get(local.id);
    if (sentUpdatedAt && latest && sentUpdatedAt < latest) {
      return;
    }
    throw error;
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
    latestSentUpdatedAt.delete(local.id);
  } else {
    await putContract(validated);
    await setSyncStatus(serverId, { state: "synced" });
  }
}

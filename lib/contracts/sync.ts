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

/**
 * Error raised when the server reports a version conflict (409/412) so the
 * caller can offer the user a choice between keeping local, taking the
 * server copy, or comparing both.
 */
export class ContractConflictError extends Error {
  readonly contractId: string;
  readonly serverRecord?: WatchedContract;

  constructor(contractId: string, serverRecord?: WatchedContract) {
    super(`Contract ${contractId} was modified on the server`);
    this.name = "ContractConflictError";
    this.contractId = contractId;
    this.serverRecord = serverRecord;
  }
}

/** Stable idempotency key for a create, reused across retries. */
const idempotencyKeys = new Map<string, string>();

function getIdempotencyKey(contractId: string): string {
  let key = idempotencyKeys.get(contractId);
  if (!key) {
    key = `create-${contractId}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    idempotencyKeys.set(contractId, key);
  }
  return key;
}

function clearIdempotencyKey(contractId: string): void {
  idempotencyKeys.delete(contractId);
}

function getErrorStatus(err: unknown): number | undefined {
  if (err && typeof err === "object" && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number") {
      return status;
    }
  }
  return undefined;
}

function isAlreadyExists(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 409) {
    return true;
  }
  const message =
    err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return message.includes("already exists");
}

/** In-flight create promises, keyed by contract ID. */
const inFlightCreates = new Map<string, Promise<WatchedContract | undefined>>();

/** Wait for any running create for this contract to settle. */
export async function waitForInFlightCreate(contractId: string): Promise<void> {
  const pending = inFlightCreates.get(contractId);
  if (pending) {
    try {
      await pending;
    } catch {
      // Ignore failures; the caller is deleting the contract anyway.
    }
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
    const key = getIdempotencyKey(local.id);
    const createPromise = createContract(local, { idempotencyKey: key });
    inFlightCreates.set(local.id, createPromise);
    try {
      serverRecord = await createPromise;
      clearIdempotencyKey(local.id);
    } catch (err) {
      if (isAlreadyExists(err)) {
        // The server already stored this contract on an earlier attempt.
        clearIdempotencyKey(local.id);
        serverRecord = await getContract(local.id);
        if (!serverRecord) {
          throw err;
        }
      } else {
        throw err;
      }
    } finally {
      inFlightCreates.delete(local.id);
    }
  } else if (status.state === "updated") {
    try {
      serverRecord = await updateContract(local);
    } catch (err) {
      const code = getErrorStatus(err);
      if (code === 409 || code === 412) {
        const serverCopy = await getContract(local.id);
        throw new ContractConflictError(local.id, serverCopy);
      }
      throw err;
    }
  } else if (status.state === "deleted") {
    // Never send a delete while a create is still running, otherwise the
    // server may process the delete first and the create afterwards.
    await waitForInFlightCreate(local.id);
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

import { removeContract } from './api';

export type PendingSync =
  | { op: 'create'; contract: Contract }
  | { op: 'update'; contract: Contract }
  | { op: 'delete'; id: string };

export interface SyncResult {
  ok: boolean;
  error?: string;
}

const QUEUE_KEY = 'pending-sync-queue';

function readQueue(): PendingSync[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as PendingSync[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(queue: PendingSync[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    // ignore storage errors
  }
}

export function getPendingSync(): PendingSync[] {
  return readQueue();
}

export function getTombstonedIds(): Set<string> {
  return new Set(
    readQueue()
      .filter((entry): entry is { op: 'delete'; id: string } => entry.op === 'delete')
      .map((entry) => entry.id),
  );
}

export function enqueueDelete(id: string): void {
  const queue = readQueue().filter(
    (entry) => !(entry.op === 'delete' && entry.id === id),
  );
  queue.push({ op: 'delete', id });
  writeQueue(queue);
}

export function clearPendingDelete(id: string): void {
  writeQueue(
    readQueue().filter((entry) => !(entry.op === 'delete' && entry.id === id)),
  );
}

export async function syncDeleteContract(id: string): Promise<SyncResult> {
  try {
    await removeContract(id);
    clearPendingDelete(id);
    return { ok: true };
  } catch (error) {
    // Keep a tombstone so the contract stays hidden and the delete is retried.
    enqueueDelete(id);
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Failed to delete contract',
    };
  }
}

export async function retryPendingDeletes(): Promise<void> {
  const deletes = readQueue().filter(
    (entry): entry is { op: 'delete'; id: string } => entry.op === 'delete',
  );
  for (const entry of deletes) {
    try {
      await removeContract(entry.id);
      clearPendingDelete(entry.id);
    } catch {
      // Leave tombstone in place for the next retry.
    }
  }
}

export async function refreshContracts(
  fetchContracts: () => Promise<Contract[]>,
): Promise<Contract[]> {
  await retryPendingDeletes();
  const contracts = await fetchContracts();
  const tombstoned = getTombstonedIds();
  return contracts.filter((contract) => !tombstoned.has(contract.id));
}

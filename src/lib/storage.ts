import { Contract } from '../types';

export type PendingSync =
  | { op: 'create' | 'update'; contract: Contract }
  | { op: 'delete'; id: string };

const PENDING_SYNC_KEY = 'pendingSync';
const CONTRACTS_KEY = 'contracts';

function readPendingSync(): PendingSync[] {
  try {
    const raw = localStorage.getItem(PENDING_SYNC_KEY);
    return raw ? (JSON.parse(raw) as PendingSync[]) : [];
  } catch {
    return [];
  }
}

function writePendingSync(queue: PendingSync[]): void {
  localStorage.setItem(PENDING_SYNC_KEY, JSON.stringify(queue));
}

function readContracts(): Contract[] {
  try {
    const raw = localStorage.getItem(CONTRACTS_KEY);
    return raw ? (JSON.parse(raw) as Contract[]) : [];
  } catch {
    return [];
  }
}

function writeContracts(contracts: Contract[]): void {
  localStorage.setItem(CONTRACTS_KEY, JSON.stringify(contracts));
}

export function getPendingSync(): PendingSync[] {
  return readPendingSync();
}

export function enqueuePendingSync(entry: PendingSync): void {
  const queue = readPendingSync();
  // Replace any existing entry for the same contract to avoid duplicates.
  const id = entry.op === 'delete' ? entry.id : entry.contract.id;
  const filtered = queue.filter((item) =>
    (item.op === 'delete' ? item.id : item.contract.id) !== id
  );
  filtered.push(entry);
  writePendingSync(filtered);
}

export function clearPendingSync(id: string): void {
  const queue = readPendingSync().filter((item) =>
    (item.op === 'delete' ? item.id : item.contract.id) !== id
  );
  writePendingSync(queue);
}

export function getTombstonedIds(): Set<string> {
  return new Set(
    readPendingSync()
      .filter((item): item is { op: 'delete'; id: string } => item.op === 'delete')
      .map((item) => item.id)
  );
}

export async function syncDeleteContract(
  id: string,
  removeContract: (id: string) => Promise<void>
): Promise<{ ok: boolean }> {
  // Delete locally first so the UI reflects the change immediately.
  const contracts = readContracts().filter((c) => c.id !== id);
  writeContracts(contracts);

  try {
    await removeContract(id);
    clearPendingSync(id);
    return { ok: true };
  } catch {
    // Enqueue a tombstone so the contract stays hidden and the delete is retried.
    enqueuePendingSync({ op: 'delete', id });
    return { ok: false };
  }
}

export async function refreshContracts(
  fetchContracts: () => Promise<Contract[]>
): Promise<Contract[]> {
  const remote = await fetchContracts();
  const tombstones = getTombstonedIds();
  const visible = remote.filter((c) => !tombstones.has(c.id));
  writeContracts(visible);
  return visible;
}

export async function retryPendingSync(
  api: {
    createContract: (c: Contract) => Promise<void>;
    updateContract: (c: Contract) => Promise<void>;
    removeContract: (id: string) => Promise<void>;
  }
): Promise<void> {
  const queue = readPendingSync();
  for (const item of queue) {
    try {
      if (item.op === 'delete') {
        await api.removeContract(item.id);
      } else if (item.op === 'create') {
        await api.createContract(item.contract);
      } else {
        await api.updateContract(item.contract);
      }
      clearPendingSync(item.op === 'delete' ? item.id : item.contract.id);
    } catch {
      // Leave in queue for the next retry.
    }
  }
}

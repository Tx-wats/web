export type ContractSortKey = 'newest' | 'oldest' | 'label';

export interface SortableContract {
  id: string;
  created_at: string;
  label?: string | null;
}

export function sortContracts<T extends SortableContract>(
  contracts: T[],
  sortKey: ContractSortKey
): T[] {
  const sorted = [...contracts];

  switch (sortKey) {
    case 'newest':
      sorted.sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime() ||
          a.id.localeCompare(b.id)
      );
      break;
    case 'oldest':
      sorted.sort(
        (a, b) =>
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime() ||
          a.id.localeCompare(b.id)
      );
      break;
    case 'label':
      sorted.sort(
        (a, b) =>
          (a.label ?? '').localeCompare(b.label ?? '') ||
          new Date(a.created_at).getTime() - new Date(b.created_at).getTime() ||
          a.id.localeCompare(b.id)
      );
      break;
  }

  return sorted;
}

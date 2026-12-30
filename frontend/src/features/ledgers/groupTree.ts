import type { AccountGroup } from '../../api/types';

export interface GroupNode {
  group: AccountGroup;
  depth: number;
}

/** Groups in tree order (parent before children, siblings by code) with their depth. */
export function flattenGroups(groups: AccountGroup[]): GroupNode[] {
  const children = new Map<string | null, AccountGroup[]>();
  const ids = new Set(groups.map((g) => g.id));
  for (const g of groups) {
    // A parent we cannot see is treated as a root, so no group is ever dropped.
    const parent = g.parentId && ids.has(g.parentId) ? g.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(g);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => a.code.localeCompare(b.code));

  const out: GroupNode[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const g of children.get(parent) ?? []) {
      if (seen.has(g.id)) continue; // guards against a cycle in bad data
      seen.add(g.id);
      out.push({ group: g, depth });
      walk(g.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The group and all groups below it. */
export function descendantIds(groups: AccountGroup[], rootId: string): Set<string> {
  const result = new Set([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const g of groups) {
      if (g.parentId && result.has(g.parentId) && !result.has(g.id)) {
        result.add(g.id);
        added = true;
      }
    }
  }
  return result;
}

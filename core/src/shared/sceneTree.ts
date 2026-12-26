// Which item is attached to which: questions about it, by id. Pure. `parentOf`: null for one attached to nothing.
export type ParentOf = (id: string) => string | null;

/** What an item is attached to, and that in turn, nearest first. */
export function above(id: string, parentOf: ParentOf): string[] {
  const chain: string[] = [];
  for (let up = parentOf(id); up !== null && !chain.includes(up); up = parentOf(up)) chain.push(up);
  return chain;
}

/** Whether `id` can be attached to `parent`: not to itself, nor to what is attached to it. */
export const canHang = (id: string, parent: string, parentOf: ParentOf): boolean =>
  id !== parent && !above(parent, parentOf).includes(id);

/** Of these items, those that are attached to no other of them. */
export const topmost = (ids: readonly string[], parentOf: ParentOf): string[] =>
  ids.filter((id) => !above(id, parentOf).some((up) => ids.includes(up)));

/** All that is attached to an item, and to that in turn. */
export const below = (id: string, ids: readonly string[], parentOf: ParentOf): string[] =>
  ids.filter((other) => above(other, parentOf).includes(id));

/** The items as a tree shows them: each after its parent, a level deeper, else in their order. One whose parent is not
 *  there is at the top. */
export function asTree<T extends { id: string }>(items: readonly T[], parentOf: ParentOf): { item: T; depth: number }[] {
  const ids = new Set(items.map((i) => i.id)), under = new Map<string | null, T[]>();
  for (const item of items) {
    const parent = parentOf(item.id), key = parent !== null && ids.has(parent) ? parent : null;
    under.set(key, [...(under.get(key) ?? []), item]);
  }
  const walk = (key: string | null, depth: number): { item: T; depth: number }[] =>
    (under.get(key) ?? []).flatMap((item) => [{ item, depth }, ...walk(item.id, depth + 1)]);
  return walk(null, 0);
}

/** `order` with `ids` right before `before` (null: last), in the order they had. */
export function moveBefore(order: readonly string[], ids: readonly string[], before: string | null): string[] {
  const moved = order.filter((id) => ids.includes(id)), rest = order.filter((id) => !ids.includes(id));
  const at = before === null ? -1 : order.indexOf(before); // which may be one of them
  rest.splice(at < 0 ? rest.length : order.slice(0, at).filter((id) => !ids.includes(id)).length, 0, ...moved);
  return rest;
}

/** `order` with those of `ids` that are not in it where they were in `was`: each after the nearest one before it there
 *  that is still in the list. */
export function putBack(order: readonly string[], was: readonly string[], ids: readonly string[]): string[] {
  const out = [...order];
  was.forEach((id, i) => {
    if (!ids.includes(id) || out.includes(id)) return;
    const before = was.slice(0, i).reverse().find((other) => out.includes(other));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, id);
  });
  return out;
}

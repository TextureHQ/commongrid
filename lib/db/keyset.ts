// Keyset pagination predicates matching Postgres ORDER BY, including its default NULL placement
// (NULLS LAST for ASC, NULLS FIRST for DESC).

import { type AnyColumn, and, eq, gt, isNotNull, isNull, lt, or, type SQL, sql } from "drizzle-orm";

import type { CursorV1 } from "@/lib/api/pagination";

export interface KeysetKey {
  column: AnyColumn;
  value: unknown;
  direction: "asc" | "desc";
}

function afterKey({ column, value, direction }: KeysetKey): SQL | undefined {
  if (direction === "asc") {
    // NULLS LAST: nothing follows a NULL boundary; NULLs follow any value.
    return value == null ? undefined : or(gt(column, value), isNull(column));
  }
  // NULLS FIRST: every non-NULL follows a NULL boundary.
  return value == null ? isNotNull(column) : lt(column, value);
}

function equalsKey({ column, value }: KeysetKey): SQL {
  return value == null ? isNull(column) : eq(column, value);
}

/** Rows strictly after the boundary described by `keys`, in ORDER BY order. */
export function keysetAfter(keys: KeysetKey[]): SQL {
  const branches: SQL[] = [];
  for (let i = 0; i < keys.length; i++) {
    const after = afterKey(keys[i]);
    if (!after) continue;
    const branch = and(...keys.slice(0, i).map(equalsKey), after);
    if (branch) branches.push(branch);
  }
  return branches.length > 0 ? (or(...branches) as SQL) : sql`false`;
}

/**
 * Predicate for the list loaders, whose ORDER BY is
 * `primary <order>, [tiebreak ASC,] id ASC` (tiebreak omitted when it is the primary).
 */
export function cursorAfter(
  cursor: CursorV1,
  sortField: string,
  order: "asc" | "desc",
  columns: Record<string, AnyColumn>,
  tiebreakField: string,
  idColumn: AnyColumn
): SQL {
  const keys: KeysetKey[] = [{ column: columns[sortField], value: cursor.s[sortField], direction: order }];
  // Cursors minted before CG-382 carry only the sort value; they skip the tiebreak key.
  if (sortField !== tiebreakField && tiebreakField in cursor.s) {
    keys.push({ column: columns[tiebreakField], value: cursor.s[tiebreakField], direction: "asc" });
  }
  keys.push({ column: idColumn, value: cursor.id, direction: "asc" });
  return keysetAfter(keys);
}

/** Cursor payload for the last row of a page, matching `cursorAfter`. */
export function cursorFor(row: { id: string }, sortField: string, tiebreakField: string): CursorV1 {
  const record = row as unknown as Record<string, unknown>;
  const s: Record<string, unknown> = { [sortField]: record[sortField] ?? null };
  if (sortField !== tiebreakField) s[tiebreakField] = record[tiebreakField] ?? null;
  return { v: 1, s, id: row.id };
}

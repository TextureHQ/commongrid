import { and, asc, desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { doublePrecision, PgDialect, pgSchema, text } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { cursorAfter, cursorFor } from "@/lib/db/keyset";

const schema = pgSchema("keyset_test");
const rows = schema.table("rows", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  miles: doublePrecision("miles"),
});
const columns = { name: rows.name, city: rows.city, miles: rows.miles };

describe("cursorAfter (rendering)", () => {
  it("skips the tiebreak key for cursors minted without one", () => {
    const legacy = { v: 1 as const, s: { city: "Austin" }, id: "x" };
    const { sql: text } = new PgDialect().sqlToQuery(cursorAfter(legacy, "city", "asc", columns, "name", rows.id));
    expect(text).not.toContain('"name"');
  });
});

const databaseUrl = process.env.SNAPSHOT_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)("cursorAfter (Postgres)", () => {
  let pool: Pool;
  let db: ReturnType<typeof drizzle>;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    if (!["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Use a disposable local test database");
    pool = new Pool({ connectionString: databaseUrl });
    db = drizzle({ client: pool });
    await db.execute(sql`DROP SCHEMA IF EXISTS keyset_test CASCADE`);
    await db.execute(sql`CREATE SCHEMA keyset_test`);
    await db.execute(
      sql`CREATE TABLE keyset_test.rows (id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, miles double precision)`
    );
    // Ties on every key, NULL miles, mixed case and punctuation to exercise collation.
    const seed = [
      ["01", "alpha", "Austin", 10],
      ["02", "Alpha", "Austin", 10],
      ["03", "beta", "austin", null],
      ["04", "Beta", "Boston", 2.5],
      ["05", "beta", "Boston", null],
      ["06", "gamma-1", "Austin", 2.5],
      ["07", "gamma 1", "Chicago", 10],
      ["08", "delta", "Chicago", null],
      ["09", "alpha", "Boston", 0],
      ["10", "Ωmega", "Austin", -1],
      ["11", "beta", "Austin", 10],
    ] as const;
    for (const [id, name, city, miles] of seed) {
      await db.insert(rows).values({ id, name, city, miles });
    }
  });

  afterAll(async () => {
    await db?.execute(sql`DROP SCHEMA IF EXISTS keyset_test CASCADE`);
    await pool?.end();
  });

  function orderBy(sortField: keyof typeof columns, order: "asc" | "desc") {
    const fn = order === "desc" ? desc : asc;
    return sortField === "name"
      ? [fn(rows.name), asc(rows.id)]
      : [fn(columns[sortField]), asc(rows.name), asc(rows.id)];
  }

  for (const sortField of ["name", "city", "miles"] as const) {
    for (const order of ["asc", "desc"] as const) {
      for (const pageSize of [1, 2, 3]) {
        it(`pages ${sortField} ${order} by ${pageSize} without gaps or repeats`, async () => {
          const expected = (
            await db
              .select({ id: rows.id })
              .from(rows)
              .orderBy(...orderBy(sortField, order))
          ).map((r) => r.id);

          const seen: string[] = [];
          let cursor = null as ReturnType<typeof cursorFor> | null;
          for (let guard = 0; guard < 50; guard++) {
            const page = await db
              .select()
              .from(rows)
              .where(cursor ? and(cursorAfter(cursor, sortField, order, columns, "name", rows.id)) : undefined)
              .orderBy(...orderBy(sortField, order))
              .limit(pageSize);
            seen.push(...page.map((r) => r.id));
            if (page.length < pageSize) break;
            // Round-trip through JSON like a real signed cursor.
            cursor = JSON.parse(JSON.stringify(cursorFor(page[page.length - 1], sortField, "name")));
          }
          expect(seen).toEqual(expected);
        });
      }
    }
  }
});

import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * applySync stamps every version with SyncRecord.sourceId, a foreign key to
 * data_sources(id). A sync whose source no migration registers passes PR CI,
 * then fails on its first created or changed record once it runs on schedule.
 * Nothing in CI runs the syncs, so the registry is checked statically here.
 */

const REPO_ROOT = path.resolve(__dirname, "../..");

function read(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), "utf-8");
}

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(path.join(REPO_ROOT, dir))
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => path.join(dir, f));
}

function registeredSourceIds(): Set<string> {
  const ids = new Set<string>();
  for (const file of fs.readdirSync(path.join(REPO_ROOT, "drizzle")).filter((f) => f.endsWith(".sql"))) {
    const sql = read(path.join("drizzle", file));
    for (const insert of sql.matchAll(/INSERT INTO "?data_sources"?[^;]*;/gi)) {
      for (const row of insert[0].matchAll(/\(\s*'([a-z0-9-]+)'\s*,/g)) ids.add(row[1]);
    }
  }
  return ids;
}

function publishedSourceIds(): Map<string, string> {
  const ids = new Map<string, string>();
  // lib/sync builds SyncRecords directly. Sync scripts name their source in a
  // SOURCE_ID constant or a registry row's dataSourceId; a bare `sourceId` there
  // (sync-state-boundaries.ts) is a row label, not a data_sources key.
  const patternsByDir: [string[], RegExp[]][] = [
    [sourceFiles("lib/sync"), [/\bsourceId: "([a-z0-9-]+)"/g]],
    [
      sourceFiles("scripts").filter((f) => /\/sync-[\w-]+\.ts$/.test(f)),
      [/\bdataSourceId: "([a-z0-9-]+)"/g, /\bSOURCE_ID = "([a-z0-9-]+)"/g],
    ],
  ];
  for (const [files, patterns] of patternsByDir) {
    for (const file of files) {
      const text = read(file);
      for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) ids.set(match[1], file);
      }
    }
  }
  // Pricing node records carry their own `source`, which lib/sync/pricing-nodes.ts
  // passes through as the sourceId.
  const pricingNodes = "scripts/sync-pricing-nodes.ts";
  for (const match of read(pricingNodes).matchAll(/\bsource: "([a-z0-9-]+)"/g)) ids.set(match[1], pricingNodes);
  return ids;
}

describe("data source registry", () => {
  it("finds the registered and published source ids", () => {
    expect(registeredSourceIds().size).toBeGreaterThanOrEqual(9);
    expect(publishedSourceIds().size).toBeGreaterThanOrEqual(9);
  });

  it("registers every source id a sync publishes under", () => {
    const registered = registeredSourceIds();
    const unregistered = [...publishedSourceIds()]
      .filter(([id]) => !registered.has(id))
      .map(([id, file]) => `${id} (${file})`)
      .sort();
    expect(unregistered).toEqual([]);
  });
});

/**
 * Sync script: Download all US EV charging stations from the DOE AFDC API.
 *
 * Uses the NREL Alternative Fuel Station Locator API to fetch all
 * electric vehicle (ELEC) stations in the US.
 *
 * Usage:
 *   cd commongrid
 *   DATABASE_URL=postgres://... npx tsx scripts/sync-ev-charging.ts
 *
 * Output:
 *   Publishes EV stations to Postgres via applySync (source of truth). The
 *   committed JSON artifact is no longer produced (CG-326).
 *
 * API docs: https://developer.nlr.gov/docs/transportation/alt-fuel-stations-v1/
 *
 * Host note: NREL retired the `nrel.gov` zone and moved its developer APIs to
 * `nlr.gov`. `developer.nrel.gov` no longer resolves anywhere (ENOTFOUND), which
 * is why this sync failed every run for ~5 months (CIR-1271). DOE's own AFDC
 * download page now links to developer.nlr.gov. Override with AFDC_API_BASE_URL
 * if the host moves again, so a future rename does not require a code change.
 */

import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { getPooledDb } from "@/lib/db/client-pooled";
import { evStations } from "@/lib/db/schema";
import { applySync } from "@/lib/sync/apply-sync";
import { toSyncRecords } from "@/lib/sync/ev-charging";

const API_KEY = process.env.NREL_API_KEY ?? "DEMO_KEY";
export const DEFAULT_BASE_URL = "https://developer.nlr.gov/api/alt-fuel-stations/v1.json";
const BASE_URL = process.env.AFDC_API_BASE_URL ?? DEFAULT_BASE_URL;

function slugify(str: string): string {
  return str
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildSlug(name: string, city: string, state: string): string {
  const parts = [slugify(name), slugify(city), state.toLowerCase()].filter(Boolean);
  return parts.join("-");
}

/**
 * Slug for one station in a sync batch. A slug is written once, on create, and
 * is unique across ev_stations, so a new station cannot take one that a stored
 * row holds or that an earlier station in the batch took. AFDC re-lists a site
 * under a new id with the same name and city, while the old row stays stored.
 */
export function stationSlug(
  baseSlug: string,
  afdcId: number,
  isNew: boolean,
  slugsSeen: Map<string, number>,
  storedSlugs: ReadonlySet<string>
): string {
  const count = slugsSeen.get(baseSlug) ?? 0;
  slugsSeen.set(baseSlug, count + 1);
  const taken = count > 0 || (isNew && storedSlugs.has(baseSlug));
  return taken ? `${baseSlug}-${afdcId}` : baseSlug;
}

interface AFDCStation {
  id: number;
  station_name: string;
  street_address: string;
  city: string;
  state: string;
  zip: string;
  latitude: number | null;
  longitude: number | null;
  ev_network: string | null;
  ev_level1_evse_num: number | null;
  ev_level2_evse_num: number | null;
  ev_dc_fast_num: number | null;
  ev_connector_types: string[] | null;
  access_code: string;
  status_code: string;
  open_date: string | null;
  facility_type: string | null;
  owner_type_code: string | null;
  ev_pricing: string | null;
}

interface AFDCResponse {
  total_results: number;
  fuel_stations: AFDCStation[];
}

async function fetchAll(attempt = 0): Promise<AFDCResponse> {
  // The AFDC API supports limit=all to return every station in a single request.
  // The offset parameter is NOT supported — pagination must be done via limit=all.
  const url = new URL(BASE_URL);
  url.searchParams.set("api_key", API_KEY);
  url.searchParams.set("country", "US");
  url.searchParams.set("fuel_type", "ELEC");
  url.searchParams.set("limit", "all");

  const res = await fetch(url.toString());
  if (res.status === 429) {
    const waitMs = Math.min(60000 * (attempt + 1), 300000);
    console.log(`\n   [429 Rate Limited] Waiting ${waitMs / 1000}s before retry (attempt ${attempt + 1})...`);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    return fetchAll(attempt + 1);
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`AFDC API error: ${res.status} ${res.statusText}\n${text}`);
  }
  return res.json() as Promise<AFDCResponse>;
}

/** Smallest station count we treat as a credible full-US ELEC sync. */
export const MIN_EXPECTED_STATIONS = 10_000;

/**
 * Guards against replacing a healthy dataset with a degraded API response.
 * Throws when the incoming count is implausibly small, or when it collapses to
 * under half of what is already in the ev_stations table.
 */
export function assertPlausibleStationCount(
  incoming: number,
  existingPath: string,
  readExisting: (p: string) => number | null = defaultExistingCount
): void {
  if (incoming < MIN_EXPECTED_STATIONS) {
    throw new Error(
      `AFDC returned only ${incoming} usable stations, below the ${MIN_EXPECTED_STATIONS} minimum. ` +
        "Refusing to overwrite the ev_stations table with a likely-degraded response."
    );
  }

  const existing = readExisting(existingPath);
  if (existing !== null && existing > 0 && incoming < existing / 2) {
    throw new Error(
      `AFDC returned ${incoming} stations but ${existing} are already in the ev_stations table — a >50% drop. ` +
        "Refusing to overwrite; re-run or investigate upstream before committing."
    );
  }
}

function defaultExistingCount(_p: string): number | null {
  // Production callers are expected to pass an explicit reader that queries
  // the live ev_stations count. This synchronous default cannot perform an
  // async Postgres query, so it treats the existing count as unknown and
  // relies on the absolute MIN_EXPECTED_STATIONS floor.
  return null;
}

async function main() {
  console.log(`Syncing EV charging stations from AFDC API (key: ${API_KEY === "DEMO_KEY" ? "DEMO_KEY" : "****"})`);
  console.log(`Endpoint: ${BASE_URL}\n`);

  // ── 0. Require DATABASE_URL up front ────────────────────────────────────
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required — the EV sync writes directly to Postgres");
  }
  const db = getPooledDb();

  // ── 1. Fetch all stations in a single request ───────────────────────────
  // The AFDC API supports limit=all to return every station at once.
  console.log("1. Fetching all EV stations (limit=all)...");
  const response = await fetchAll();
  const allStations = response.fuel_stations;
  console.log(`   Total results: ${response.total_results}`);
  console.log(`   Stations received: ${allStations.length}`);

  // ── 2. Transform and normalize ───────────────────────────────────────────
  console.log("\n2. Transforming station data...");

  const existingRows = await db.select({ id: evStations.id, slug: evStations.slug }).from(evStations);
  const existingIds = new Set(existingRows.map((row) => row.id));
  const storedSlugs = new Set(existingRows.map((row) => row.slug));
  const slugsSeen = new Map<string, number>();

  const stations = allStations
    .filter((s) => s.latitude != null && s.longitude != null)
    .map((s) => {
      const baseSlug = buildSlug(s.station_name || "unknown", s.city || "", s.state || "");
      const slug = stationSlug(baseSlug, s.id, !existingIds.has(`ev-${s.id}`), slugsSeen, storedSlugs);

      return {
        id: `ev-${s.id}`,
        slug,
        stationName: (s.station_name || "").trim(),
        streetAddress: (s.street_address || "").trim(),
        city: (s.city || "").trim(),
        state: (s.state || "").trim(),
        zip: (s.zip || "").trim(),
        latitude: s.latitude as number,
        longitude: s.longitude as number,
        evNetwork: s.ev_network ?? null,
        evLevel1EvseNum: s.ev_level1_evse_num ?? 0,
        evLevel2EvseNum: s.ev_level2_evse_num ?? 0,
        evDcFastNum: s.ev_dc_fast_num ?? 0,
        evConnectorTypes: s.ev_connector_types ?? [],
        accessCode: (s.access_code || "public") as "public" | "private" | "restricted",
        statusCode: (s.status_code || "E") as "E" | "P" | "T",
        openDate: s.open_date ?? null,
        facilityType: s.facility_type ?? null,
        ownerTypeCode: s.owner_type_code ?? null,
        evPricing: s.ev_pricing ?? null,
      };
    });

  const skipped = allStations.length - stations.length;
  if (skipped > 0) {
    console.log(`   Skipped ${skipped} stations with missing coordinates`);
  }

  // ── 3. Sort by name ────────────────────────────────────────────────────
  stations.sort((a, b) => a.stationName.localeCompare(b.stationName));

  // ── 4. Plausibility guard against degraded API responses ───────────────
  console.log("\n3. Checking plausibility against existing DB count...");
  const existingCountResult = await db.execute(sql`SELECT COUNT(*) AS count FROM ev_stations WHERE deleted_at IS NULL`);
  const existingCount = Number(existingCountResult.rows[0].count);
  console.log(`   Existing ev_stations count: ${existingCount.toLocaleString()}`);

  // Refuse to clobber a good dataset with a degraded response. A 200 carrying
  // an empty or truncated station list would otherwise silently replace ~90k
  // stations in Postgres (CIR-1271).
  assertPlausibleStationCount(stations.length, "", () => existingCount);

  // ── 5. Publish to Postgres via the protected sync writer ────────────────
  console.log("\n4. Publishing to Postgres...");

  const records = toSyncRecords(stations, existingIds, null);
  const report = await applySync(records, {
    entityType: "ev_station",
    initiatedBy: "sync:afdc",
    batchTitle: "AFDC EV charging sync",
    batchDescription: "DOE Alternative Fuel Station Locator (AFDC) EV charging sync",
  });

  console.log("  Registry publication complete:");
  console.log(`    Batch id: ${report.batchId}`);
  console.log(`    Created: ${report.created.toLocaleString()}`);
  console.log(`    Updated: ${report.updated.toLocaleString()}`);
  console.log(`    Unchanged: ${report.unchanged.toLocaleString()}`);
  console.log(`    Fields written: ${report.fieldsWritten.toLocaleString()}`);

  if (report.deferrals.length > 0) {
    console.log(
      `    ⚠️  Deferred ${report.deferrals.length.toLocaleString()} field(s) that a human last edited (policy B — not overwritten):`
    );
    const sample = report.deferrals.slice(0, 20);
    for (const d of sample) {
      console.log(
        `      - ${d.entityId} field '${d.field}': kept ${JSON.stringify(d.keptValue)}, sync wanted ${JSON.stringify(d.skippedValue)}`
      );
    }
    if (report.deferrals.length > sample.length) {
      console.log(`      … and ${(report.deferrals.length - sample.length).toLocaleString()} more`);
    }
  }

  // ── Summary ────────────────────────────────────────────────────────────
  const networkCounts = new Map<string, number>();
  let totalL1 = 0;
  let totalL2 = 0;
  let totalDCFast = 0;
  let publicCount = 0;
  let openCount = 0;

  for (const s of stations) {
    const net = s.evNetwork ?? "Non-Networked";
    networkCounts.set(net, (networkCounts.get(net) ?? 0) + 1);
    totalL1 += s.evLevel1EvseNum;
    totalL2 += s.evLevel2EvseNum;
    totalDCFast += s.evDcFastNum;
    if (s.accessCode === "public") publicCount++;
    if (s.statusCode === "E") openCount++;
  }

  console.log("\nSync complete:");
  console.log(`  Total stations: ${stations.length.toLocaleString()}`);
  console.log(`  Open (status E): ${openCount.toLocaleString()}`);
  console.log(`  Public access: ${publicCount.toLocaleString()}`);
  console.log(`  Total Level 1 ports: ${totalL1.toLocaleString()}`);
  console.log(`  Total Level 2 ports: ${totalL2.toLocaleString()}`);
  console.log(`  Total DC Fast ports: ${totalDCFast.toLocaleString()}`);
  console.log(`  Total connectors: ${(totalL1 + totalL2 + totalDCFast).toLocaleString()}`);

  console.log("\n  By network (top 10):");
  const sortedNetworks = [...networkCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  for (const [net, count] of sortedNetworks) {
    console.log(`    ${net}: ${count.toLocaleString()}`);
  }
}

// Only run when invoked directly, so tests can import the helpers above
// without triggering a live 90k-station sync.
const isDirectRun = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("Sync failed:", err);
    process.exit(1);
  });
}

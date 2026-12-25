/**
 * Sync script: EIA-861 Reliability schedule → utility_reliability.
 *
 * Downloads every annual EIA-861 ZIP from 2013 (the first year the schedule
 * was collected) through the newest published year, reads the SAIDI, SAIFI and
 * CAIDI indices each utility reported, and upserts one row per utility, state,
 * data year and reporting standard. Every year is re-read on each run because
 * EIA revises past releases.
 *
 * Usage:
 *   npx tsx scripts/sync-utility-reliability.ts [--dry-run]
 */

import AdmZip from "adm-zip";
import { isNotNull, sql } from "drizzle-orm";
import * as XLSX from "xlsx";
import { getPooledDb } from "@/lib/db/client-pooled";
import type { UtilityReliabilityInsert } from "@/lib/db/schema";
import { utilities, utilityReliability } from "@/lib/db/schema";

const EIA_861_BASE_URL = "https://www.eia.gov/electricity/data/eia861";
const FIRST_DATA_YEAR = 2013;
const UPSERT_BATCH_SIZE = 500;

export type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type ReliabilityRow = Omit<UtilityReliabilityInsert, "createdAt" | "updatedAt">;

/** The newest release is served from /zip/, earlier ones from /archive/zip/. */
export function eia861ZipUrls(year: number): string[] {
  return [`${EIA_861_BASE_URL}/zip/f861${year}.zip`, `${EIA_861_BASE_URL}/archive/zip/f861${year}.zip`];
}

function cellText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Numeric cell value; EIA writes "." for not reported. */
export function parseNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = cellText(value);
  if (text === "" || text === ".") return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseYesNo(value: unknown): boolean | null {
  const text = cellText(value).toUpperCase();
  if (text === "Y") return true;
  if (text === "N") return false;
  return null;
}

function findColumn(row: unknown[], label: string): number {
  return row.findIndex((cell) => cellText(cell).toLowerCase() === label);
}

/** What each column's header starts with, in block order. The wording after it varies by release. */
const INDEX_COLUMNS = ["saidi", "saifi", "caidi"];
const BLOCK_COLUMNS = {
  ieee: [
    ...INDEX_COLUMNS,
    ...INDEX_COLUMNS,
    ...INDEX_COLUMNS,
    "number of customers",
    "highest dist",
    "outages recorded",
  ],
  other: [
    ...INDEX_COLUMNS,
    ...INDEX_COLUMNS,
    "number of customers",
    "inactive accounts",
    "momentary",
    "highest dist",
    "outages recorded",
  ],
};

/** Which figures each group of three index columns holds, in block order. */
const INDEX_GROUPS = {
  ieee: ["with MED", "without MED", "loss of supply removed"],
  other: ["with MED", "without MED"],
};

/**
 * The group a column's labels describe. Releases through 2020 name it in the
 * header ("SAIDI With MED Minus LOS"); later ones in a row above the header
 * ("Loss of Supply Removed (With Major Event Days)").
 */
function indexGroup(labels: string): string | null {
  const text = labels.toLowerCase();
  if (text.includes("without")) return "without MED";
  if (/\blos/.test(text)) return "loss of supply removed";
  if (text.includes("with")) return "with MED";
  return null;
}

/** Fails when a block's columns are not in the order the parser reads them by. */
function assertBlockColumns(
  bands: unknown[][],
  header: unknown[],
  start: number,
  standard: keyof typeof BLOCK_COLUMNS
): void {
  BLOCK_COLUMNS[standard].forEach((expected, offset) => {
    const actual = cellText(header[start + offset]);
    if (!actual.toLowerCase().startsWith(expected)) {
      throw new Error(
        `Reliability sheet ${standard} column ${offset + 1} is "${actual}", expected it to start with "${expected}"`
      );
    }
  });
  INDEX_GROUPS[standard].forEach((expected, group) => {
    const column = start + group * INDEX_COLUMNS.length;
    const labels = [...bands, header].map((row) => cellText(row[column])).join(" ");
    if (indexGroup(labels) !== expected) {
      throw new Error(
        `Reliability sheet ${standard} column ${group * INDEX_COLUMNS.length + 1} is not labelled as ${expected}`
      );
    }
  });
}

/**
 * Reads one sheet of a Reliability workbook. Returns no rows for sheets that
 * are not per-utility (State Totals).
 *
 * Column positions differ between releases (2021 onward has an extra title
 * row; 2019 has a Short Form column), so columns are located from the header
 * labels: the utility columns by name, and each standard's block by the
 * "IEEE Standard" / "Other Standard" band above it. The order of columns
 * inside a block is the same in every release and is checked against the
 * header before any row is read.
 */
export function parseReliabilitySheet(rows: unknown[][]): ReliabilityRow[] {
  const headerIndex = rows.findIndex((row) => findColumn(row, "utility number") !== -1);
  if (headerIndex === -1) return [];

  const header = rows[headerIndex];
  const bands = rows.slice(0, headerIndex);
  const findBand = (label: string) => {
    for (const row of bands) {
      const column = findColumn(row, label);
      if (column !== -1) return column;
    }
    return -1;
  };

  const columns = {
    dataYear: findColumn(header, "data year"),
    eiaId: findColumn(header, "utility number"),
    state: findColumn(header, "state"),
    ieee: findBand("ieee standard"),
    other: findBand("other standard"),
  };
  for (const [name, column] of Object.entries(columns)) {
    if (column === -1) throw new Error(`Reliability sheet is missing its ${name} column`);
  }
  assertBlockColumns(bands, header, columns.ieee, "ieee");
  assertBlockColumns(bands, header, columns.other, "other");

  const result: ReliabilityRow[] = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const eiaId = parseNumber(row[columns.eiaId]);
    const dataYear = parseNumber(row[columns.dataYear]);
    const state = cellText(row[columns.state]).toUpperCase();
    if (eiaId === null || dataYear === null || state === "") continue;

    const key = { eiaId: String(eiaId), state, dataYear };
    const number = (start: number, offset: number) => parseNumber(row[start + offset]);
    const customers = (start: number, offset: number) => {
      const value = number(start, offset);
      return value === null ? null : Math.round(value);
    };

    const ieee: ReliabilityRow = {
      ...key,
      standard: "ieee",
      saidiWithMed: number(columns.ieee, 0),
      saifiWithMed: number(columns.ieee, 1),
      caidiWithMed: number(columns.ieee, 2),
      saidiWithoutMed: number(columns.ieee, 3),
      saifiWithoutMed: number(columns.ieee, 4),
      caidiWithoutMed: number(columns.ieee, 5),
      saidiLossOfSupplyRemoved: number(columns.ieee, 6),
      saifiLossOfSupplyRemoved: number(columns.ieee, 7),
      caidiLossOfSupplyRemoved: number(columns.ieee, 8),
      customerCount: customers(columns.ieee, 9),
      highestDistributionVoltageKv: number(columns.ieee, 10),
      outagesRecordedAutomatically: parseYesNo(row[columns.ieee + 11]),
      inactiveAccountsIncluded: null,
      momentaryInterruptionDefinition: null,
    };
    const other: ReliabilityRow = {
      ...key,
      standard: "other",
      saidiWithMed: number(columns.other, 0),
      saifiWithMed: number(columns.other, 1),
      caidiWithMed: number(columns.other, 2),
      saidiWithoutMed: number(columns.other, 3),
      saifiWithoutMed: number(columns.other, 4),
      caidiWithoutMed: number(columns.other, 5),
      saidiLossOfSupplyRemoved: null,
      saifiLossOfSupplyRemoved: null,
      caidiLossOfSupplyRemoved: null,
      customerCount: customers(columns.other, 6),
      inactiveAccountsIncluded: parseYesNo(row[columns.other + 7]),
      momentaryInterruptionDefinition: cellText(row[columns.other + 8]).toUpperCase() || null,
      highestDistributionVoltageKv: number(columns.other, 9),
      outagesRecordedAutomatically: parseYesNo(row[columns.other + 10]),
    };

    // A utility fills in the block for the standard it follows.
    for (const candidate of [ieee, other]) {
      if (hasIndex(candidate)) result.push(candidate);
    }
  }
  return result;
}

function hasIndex(row: ReliabilityRow): boolean {
  return [
    row.saidiWithMed,
    row.saifiWithMed,
    row.caidiWithMed,
    row.saidiWithoutMed,
    row.saifiWithoutMed,
    row.caidiWithoutMed,
    row.saidiLossOfSupplyRemoved,
    row.saifiLossOfSupplyRemoved,
    row.caidiLossOfSupplyRemoved,
  ].some((value) => value !== null && value !== undefined);
}

/** Reads the per-state and per-territory sheets of a Reliability workbook. */
export function parseReliabilityWorkbook(workbook: XLSX.WorkBook): ReliabilityRow[] {
  return workbook.SheetNames.flatMap((name) =>
    parseReliabilitySheet(XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[name], { header: 1, defval: null }))
  );
}

/**
 * Downloads one year's EIA-861 ZIP and returns its Reliability workbook, or
 * null when EIA has not published that year. EIA answers a missing file with
 * an HTML page and status 200, so the ZIP signature decides.
 */
export async function fetchReliabilityWorkbook(
  year: number,
  fetchImpl: Fetcher = fetch
): Promise<XLSX.WorkBook | null> {
  for (const url of eia861ZipUrls(year)) {
    const response = await fetchImpl(url);
    if (!response.ok) continue;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.subarray(0, 2).toString("latin1") !== "PK") continue;

    const entry = new AdmZip(buffer).getEntries().find((e) => /^reliability_\d{4}\.xlsx$/i.test(e.name));
    if (!entry) throw new Error(`No Reliability workbook in ${url}`);
    return XLSX.read(entry.getData(), { type: "buffer" });
  }
  return null;
}

/**
 * Reads every published year. The newest one or two years may not be out yet;
 * a gap anywhere earlier means the upstream layout changed.
 */
export async function fetchAllReliabilityRows(
  currentYear: number,
  fetchImpl: Fetcher = fetch
): Promise<{ rows: ReliabilityRow[]; years: number[] }> {
  const rows: ReliabilityRow[] = [];
  const years: number[] = [];
  for (let year = FIRST_DATA_YEAR; year <= currentYear; year += 1) {
    const workbook = await fetchReliabilityWorkbook(year, fetchImpl);
    if (!workbook) {
      if (year >= currentYear - 1) {
        console.log(`  ${year}: not published, stopping at ${year - 1}`);
        break;
      }
      throw new Error(`EIA-861 ${year} could not be downloaded`);
    }
    const yearRows = parseReliabilityWorkbook(workbook);
    if (yearRows.length === 0) throw new Error(`EIA-861 ${year} Reliability workbook has no utility rows`);
    console.log(`  ${year}: ${yearRows.length.toLocaleString()} rows`);
    rows.push(...yearRows);
    years.push(year);
  }
  if (years.length === 0) throw new Error("No EIA-861 release could be downloaded");
  return { rows, years };
}

async function publishToDatabase(rows: ReliabilityRow[]): Promise<{ unmatchedEiaIds: string[] }> {
  const db = getPooledDb();
  try {
    const now = new Date();
    for (let i = 0; i < rows.length; i += UPSERT_BATCH_SIZE) {
      await db
        .insert(utilityReliability)
        .values(rows.slice(i, i + UPSERT_BATCH_SIZE))
        .onConflictDoUpdate({
          target: [
            utilityReliability.eiaId,
            utilityReliability.state,
            utilityReliability.dataYear,
            utilityReliability.standard,
          ],
          set: {
            saidiWithMed: sql`excluded.saidi_with_med`,
            saifiWithMed: sql`excluded.saifi_with_med`,
            caidiWithMed: sql`excluded.caidi_with_med`,
            saidiWithoutMed: sql`excluded.saidi_without_med`,
            saifiWithoutMed: sql`excluded.saifi_without_med`,
            caidiWithoutMed: sql`excluded.caidi_without_med`,
            saidiLossOfSupplyRemoved: sql`excluded.saidi_loss_of_supply_removed`,
            saifiLossOfSupplyRemoved: sql`excluded.saifi_loss_of_supply_removed`,
            caidiLossOfSupplyRemoved: sql`excluded.caidi_loss_of_supply_removed`,
            customerCount: sql`excluded.customer_count`,
            highestDistributionVoltageKv: sql`excluded.highest_distribution_voltage_kv`,
            outagesRecordedAutomatically: sql`excluded.outages_recorded_automatically`,
            inactiveAccountsIncluded: sql`excluded.inactive_accounts_included`,
            momentaryInterruptionDefinition: sql`excluded.momentary_interruption_definition`,
            updatedAt: now,
          },
        });
    }

    const known = new Set(
      (await db.select({ eiaId: utilities.eiaId }).from(utilities).where(isNotNull(utilities.eiaId))).map(
        (row) => row.eiaId
      )
    );
    const unmatchedEiaIds = [...new Set(rows.map((row) => row.eiaId))].filter((eiaId) => !known.has(eiaId));
    return { unmatchedEiaIds };
  } finally {
    await db.$client.end();
  }
}

function isDirectInvocation(): boolean {
  const entry = process.argv[1] ?? "";
  return entry.endsWith("sync-utility-reliability.ts") || entry.endsWith("sync-utility-reliability.js");
}

async function main() {
  console.log("Syncing utility reliability from EIA-861\n");
  const dryRun = process.argv.includes("--dry-run");

  const { rows, years } = await fetchAllReliabilityRows(new Date().getUTCFullYear());
  const utilityCount = new Set(rows.map((row) => row.eiaId)).size;
  console.log(
    `\n  ${rows.length.toLocaleString()} rows for ${utilityCount.toLocaleString()} utilities, ${years[0]}–${years[years.length - 1]}`
  );

  if (dryRun) {
    console.log("\n  --dry-run: not publishing to the database.");
    return;
  }

  const { unmatchedEiaIds } = await publishToDatabase(rows);
  console.log(`  Upserted ${rows.length.toLocaleString()} rows`);
  console.log(`  EIA utility numbers not in the registry: ${unmatchedEiaIds.length.toLocaleString()}`);
  if (unmatchedEiaIds.length > 0) console.log(`    ${unmatchedEiaIds.join(", ")}`);
}

if (isDirectInvocation()) {
  main().catch((err) => {
    console.error("Utility reliability sync failed:", err);
    process.exit(1);
  });
}

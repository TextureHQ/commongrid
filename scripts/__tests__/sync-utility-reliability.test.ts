import AdmZip from "adm-zip";
import { describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import {
  eia861ZipUrls,
  type Fetcher,
  fetchAllReliabilityRows,
  fetchReliabilityWorkbook,
  parseNumber,
  parseReliabilitySheet,
  parseReliabilityWorkbook,
  parseYesNo,
} from "../sync-utility-reliability";

const IEEE_VALUES = [100.5, 1.2, 83.75, 80, 1, 80, 95, 1.1, 86.36, 5000, 34.5, "Y"];
const OTHER_VALUES = [148.874, 2.336, 63.73, 146.599, 2.279, 64.326, 37914, "Y", "O", 24.9, "N"];
const BLANK_IEEE = [".", ".", ".", ".", ".", ".", ".", ".", ".", ".", ".", ""];
const BLANK_OTHER = [".", ".", ".", ".", ".", ".", ".", "", "", ".", ""];

const IEEE_HEADERS = [
  "SAIDI With MED",
  "SAIFI With MED",
  "CAIDI With MED",
  "SAIDI Without MED",
  "SAIFI Without MED",
  "CAIDI Without MED",
  "SAIDI With MED Minus LOS",
  "SAIFI With MED Minus LOS",
  "CAIDI Minus MED",
  "Number of Customers",
  "Highest Dist. Voltage",
  "Outages Recorded Automatically",
];
const OTHER_HEADERS = [
  "SAIDI With MED",
  "SAIFI With MED",
  "CAIDI With MED",
  "SAIDI Without MED",
  "SAIFI Without MED",
  "CAIDI Without MED",
  "Number of Customers",
  "Inactive Accounts Included",
  "Momentary Interruptions",
  "Highest Dist. Voltage",
  "Outages Recorded Automatically",
];

/** From 2021 the headers carry units and the with/without-MED wording moves to a row above them. */
const IEEE_HEADERS_2021 = [
  "SAIDI (minutes per year)",
  "SAIFI (times per year)",
  "CAIDI (minutes per interruption)",
  "SAIDI (minutes per year)",
  "SAIFI (times per year)",
  "CAIDI (minutes per interruption)",
  "SAIDI (minutes per year)",
  "SAIFI (times per year)",
  "CAIDI (minutes per interruption)",
  ...IEEE_HEADERS.slice(9),
];
const OTHER_HEADERS_2021 = [
  "SAIDI (minutes per year)",
  "SAIFI (times per year)",
  "CAIDI With MED",
  "SAIDI (minutes per year)",
  "SAIFI (times per year)",
  "CAIDI Without MED",
  ...OTHER_HEADERS.slice(6),
];
const WITH_MED = "All Events (With Major Event Days)";
const WITHOUT_MED = "Without Major Event Days";
const LOSS_OF_SUPPLY = "Loss of Supply Removed (With Major Event Days)";

/** Builds a sheet in one of the three layouts EIA has published. */
function makeSheet(
  layout: "2013" | "2019" | "2021",
  dataRows: Array<{ year: number; id: number | string; state: string; ieee?: unknown[]; other?: unknown[] }>
): unknown[][] {
  const lead = ["Data Year", "Utility Number", "Utility Name", "State", "Ownership"];
  if (layout === "2019") lead.push("Short Form");
  const pad = (n: number) => Array.from({ length: n }, () => null);

  const sheet: unknown[][] = [
    ["Utility Characteristics", ...pad(lead.length - 1), "IEEE Standard", ...pad(11), "Other Standard", ...pad(10)],
  ];
  if (layout === "2021") {
    sheet.push([
      ...pad(lead.length),
      WITH_MED,
      ...pad(2),
      WITHOUT_MED,
      ...pad(2),
      LOSS_OF_SUPPLY,
      ...pad(2),
      ".",
      ...pad(2),
      WITH_MED,
      ...pad(2),
      WITHOUT_MED,
      ...pad(2),
      ".",
      ...pad(4),
    ]);
    sheet.push([...lead, ...IEEE_HEADERS_2021, ...OTHER_HEADERS_2021]);
  } else {
    sheet.push([...lead, ...IEEE_HEADERS, ...OTHER_HEADERS]);
  }
  for (const row of dataRows) {
    const leadCells: unknown[] = [row.year, row.id, "Test Utility", row.state, "Cooperative"];
    if (layout === "2019") leadCells.push("N");
    sheet.push([...leadCells, ...(row.ieee ?? BLANK_IEEE), ...(row.other ?? BLANK_OTHER)]);
  }
  sheet.push(["CAIDI = SAIDI / SAIFI.", ...pad(lead.length + 22)]);
  return sheet;
}

function makeWorkbook(sheets: Record<string, unknown[][]>): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return workbook;
}

function makeZip(year: number, workbook: XLSX.WorkBook): Buffer {
  const zip = new AdmZip();
  zip.addFile(`Utility_Data_${year}.xlsx`, Buffer.from("not read"));
  zip.addFile(`Reliability_${year}.xlsx`, XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
  return zip.toBuffer();
}

function zipResponse(year: number, sheet: unknown[][]): Response {
  return new Response(makeZip(year, makeWorkbook({ Reliability_States: sheet })));
}

/** EIA serves an HTML page with status 200 for a file that does not exist. */
function missingResponse(): Response {
  return new Response("<!DOCTYPE html><html></html>", { headers: { "content-type": "text/html" } });
}

describe("parseNumber", () => {
  it("reads numbers and numeric strings", () => {
    expect(parseNumber(12.5)).toBe(12.5);
    expect(parseNumber(" 12.5 ")).toBe(12.5);
    expect(parseNumber(0)).toBe(0);
  });

  it("treats EIA's not-reported marker and blanks as null", () => {
    expect(parseNumber(".")).toBeNull();
    expect(parseNumber("")).toBeNull();
    expect(parseNumber(null)).toBeNull();
    expect(parseNumber("n/a")).toBeNull();
  });
});

describe("parseYesNo", () => {
  it("accepts either case", () => {
    expect(parseYesNo("Y")).toBe(true);
    expect(parseYesNo("y")).toBe(true);
    expect(parseYesNo("N")).toBe(false);
    expect(parseYesNo("")).toBeNull();
    expect(parseYesNo(null)).toBeNull();
  });
});

describe("parseReliabilitySheet", () => {
  it.each(["2013", "2019", "2021"] as const)("reads both standards from the %s layout", (layout) => {
    const rows = parseReliabilitySheet(
      makeSheet(layout, [
        { year: 2021, id: 84, state: "VA", other: OTHER_VALUES },
        { year: 2021, id: 14328, state: "CA", ieee: IEEE_VALUES },
      ])
    );

    expect(rows).toEqual([
      {
        eiaId: "84",
        state: "VA",
        dataYear: 2021,
        standard: "other",
        saidiWithMed: 148.874,
        saifiWithMed: 2.336,
        caidiWithMed: 63.73,
        saidiWithoutMed: 146.599,
        saifiWithoutMed: 2.279,
        caidiWithoutMed: 64.326,
        saidiLossOfSupplyRemoved: null,
        saifiLossOfSupplyRemoved: null,
        caidiLossOfSupplyRemoved: null,
        customerCount: 37914,
        inactiveAccountsIncluded: true,
        momentaryInterruptionDefinition: "O",
        highestDistributionVoltageKv: 24.9,
        outagesRecordedAutomatically: false,
      },
      {
        eiaId: "14328",
        state: "CA",
        dataYear: 2021,
        standard: "ieee",
        saidiWithMed: 100.5,
        saifiWithMed: 1.2,
        caidiWithMed: 83.75,
        saidiWithoutMed: 80,
        saifiWithoutMed: 1,
        caidiWithoutMed: 80,
        saidiLossOfSupplyRemoved: 95,
        saifiLossOfSupplyRemoved: 1.1,
        caidiLossOfSupplyRemoved: 86.36,
        customerCount: 5000,
        highestDistributionVoltageKv: 34.5,
        outagesRecordedAutomatically: true,
        inactiveAccountsIncluded: null,
        momentaryInterruptionDefinition: null,
      },
    ]);
  });

  it("emits one row per standard when a utility reports both", () => {
    const rows = parseReliabilitySheet(
      makeSheet("2021", [{ year: 2021, id: 84, state: "VA", ieee: IEEE_VALUES, other: OTHER_VALUES }])
    );
    expect(rows.map((row) => row.standard)).toEqual(["ieee", "other"]);
  });

  it("skips utilities that reported no index and the footnote row", () => {
    const rows = parseReliabilitySheet(makeSheet("2021", [{ year: 2021, id: 84, state: "VA" }]));
    expect(rows).toEqual([]);
  });

  it("keeps separate rows for a utility that reports in several states", () => {
    const rows = parseReliabilitySheet(
      makeSheet("2021", [
        { year: 2021, id: 84, state: "MD", other: OTHER_VALUES },
        { year: 2021, id: 84, state: "VA", other: OTHER_VALUES },
      ])
    );
    expect(rows.map((row) => `${row.eiaId}-${row.state}`)).toEqual(["84-MD", "84-VA"]);
  });

  it("returns nothing for a sheet without utility rows", () => {
    expect(
      parseReliabilitySheet([
        ["Characteristics", null, "IEEE Standard"],
        ["Data Year", "State", "Number of Customers"],
        [2021, "AK", 286815],
      ])
    ).toEqual([]);
  });

  it("fails when a standard's band is missing", () => {
    const sheet = makeSheet("2021", [{ year: 2021, id: 84, state: "VA", other: OTHER_VALUES }]);
    sheet[0] = sheet[0].map((cell) => (cell === "Other Standard" ? null : cell));
    expect(() => parseReliabilitySheet(sheet)).toThrow("missing its other column");
  });

  it.each(["2013", "2019", "2021"] as const)("fails when a column is inserted inside a block (%s layout)", (layout) => {
    const sheet = makeSheet(layout, [{ year: 2021, id: 84, state: "VA", ieee: IEEE_VALUES }]);
    const ieeeStart = sheet[0].indexOf("IEEE Standard");
    for (const row of sheet) row.splice(ieeeStart + 3, 0, "New Column");
    expect(() => parseReliabilitySheet(sheet)).toThrow('ieee column 4 is "New Column"');
  });

  it.each(["2013", "2019", "2021"] as const)("fails when two index groups swap places (%s layout)", (layout) => {
    const sheet = makeSheet(layout, [{ year: 2021, id: 84, state: "VA", ieee: IEEE_VALUES }]);
    const ieeeStart = sheet[0].indexOf("IEEE Standard");
    for (const row of sheet.slice(1)) {
      const withoutMed = row.splice(ieeeStart + 3, 3);
      row.splice(ieeeStart, 0, ...withoutMed);
    }
    expect(() => parseReliabilitySheet(sheet)).toThrow("ieee column 1 is not labelled as with MED");
  });

  it("fails when a column is inserted inside the other block", () => {
    const sheet = makeSheet("2021", [{ year: 2021, id: 84, state: "VA", other: OTHER_VALUES }]);
    const otherStart = sheet[0].indexOf("Other Standard");
    for (const row of sheet) row.splice(otherStart + 6, 0, "New Column");
    expect(() => parseReliabilitySheet(sheet)).toThrow('other column 7 is "New Column"');
  });
});

describe("parseReliabilityWorkbook", () => {
  it("reads the state and territory sheets and ignores state totals", () => {
    const rows = parseReliabilityWorkbook(
      makeWorkbook({
        Reliability_States: makeSheet("2021", [{ year: 2021, id: 84, state: "VA", other: OTHER_VALUES }]),
        Reliability_Territories: makeSheet("2021", [{ year: 2021, id: 15497, state: "PR", ieee: IEEE_VALUES }]),
        "State Totals": [
          ["Characteristics", null, "IEEE Standard"],
          ["Data Year", "State", "Number of Customers"],
          [2021, "AK", 286815],
        ],
      })
    );
    expect(rows.map((row) => row.state)).toEqual(["VA", "PR"]);
  });
});

describe("fetchReliabilityWorkbook", () => {
  const sheet = makeSheet("2021", [{ year: 2021, id: 84, state: "VA", other: OTHER_VALUES }]);

  it("falls back to the archive URL when the current one is not a ZIP", async () => {
    const [currentUrl, archiveUrl] = eia861ZipUrls(2021);
    const fetchImpl = vi.fn<Fetcher>(async (url) =>
      url === archiveUrl ? zipResponse(2021, sheet) : missingResponse()
    );

    const workbook = await fetchReliabilityWorkbook(2021, fetchImpl);

    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([currentUrl, archiveUrl]);
    expect(workbook?.SheetNames).toEqual(["Reliability_States"]);
  });

  it("returns null when neither URL serves a ZIP", async () => {
    expect(await fetchReliabilityWorkbook(2021, async () => missingResponse())).toBeNull();
  });

  it("fails when the ZIP has no Reliability workbook", async () => {
    const zip = new AdmZip();
    zip.addFile("Utility_Data_2021.xlsx", Buffer.from("not read"));
    await expect(fetchReliabilityWorkbook(2021, async () => new Response(zip.toBuffer()))).rejects.toThrow(
      "No Reliability workbook"
    );
  });
});

describe("fetchAllReliabilityRows", () => {
  function fetcherPublishedThrough(lastYear: number, missingYears: number[] = []): Fetcher {
    return async (url) => {
      const year = Number(/f861(\d{4})\.zip$/.exec(String(url))?.[1]);
      if (year > lastYear || missingYears.includes(year)) return missingResponse();
      return zipResponse(year, makeSheet("2021", [{ year, id: 84, state: "VA", other: OTHER_VALUES }]));
    };
  }

  it("reads every year from 2013 through the newest published release", async () => {
    const { rows, years } = await fetchAllReliabilityRows(2026, fetcherPublishedThrough(2025));
    expect(years[0]).toBe(2013);
    expect(years[years.length - 1]).toBe(2025);
    expect(rows).toHaveLength(13);
  });

  it("tolerates last year's release not being published yet", async () => {
    const { years } = await fetchAllReliabilityRows(2026, fetcherPublishedThrough(2024));
    expect(years[years.length - 1]).toBe(2024);
  });

  it("fails when an earlier year cannot be downloaded", async () => {
    await expect(fetchAllReliabilityRows(2026, fetcherPublishedThrough(2025, [2018]))).rejects.toThrow(
      "EIA-861 2018 could not be downloaded"
    );
  });
});

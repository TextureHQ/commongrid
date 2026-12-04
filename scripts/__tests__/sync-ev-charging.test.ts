import { describe, expect, it } from "vitest";
import { assertPlausibleStationCount, DEFAULT_BASE_URL, MIN_EXPECTED_STATIONS, stationSlug } from "../sync-ev-charging";

describe("AFDC endpoint host", () => {
  // NREL retired the nrel.gov zone; developer.nrel.gov no longer resolves from
  // anywhere, which failed this sync silently for ~5 months (CIR-1271).
  it("does not point at the dead nrel.gov zone", () => {
    expect(DEFAULT_BASE_URL).not.toContain("nrel.gov");
  });

  it("targets the current developer.nlr.gov alt-fuel-stations endpoint", () => {
    expect(DEFAULT_BASE_URL).toBe("https://developer.nlr.gov/api/alt-fuel-stations/v1.json");
  });
});

describe("assertPlausibleStationCount", () => {
  const existing = (n: number | null) => () => n;

  it("accepts a healthy full-US sync", () => {
    expect(() => assertPlausibleStationCount(89_541, "x", existing(88_000))).not.toThrow();
  });

  it("rejects an empty response instead of clobbering the dataset", () => {
    expect(() => assertPlausibleStationCount(0, "x", existing(89_000))).toThrow(/below the .* minimum/);
  });

  it("rejects a response just under the absolute minimum", () => {
    expect(() => assertPlausibleStationCount(MIN_EXPECTED_STATIONS - 1, "x", existing(null))).toThrow(
      /Refusing to overwrite/
    );
  });

  it("rejects a >50% collapse against what is already on disk", () => {
    expect(() => assertPlausibleStationCount(40_000, "x", existing(89_000))).toThrow(/a >50% drop/);
  });

  it("allows a moderate decline that is not a collapse", () => {
    expect(() => assertPlausibleStationCount(80_000, "x", existing(89_000))).not.toThrow();
  });

  it("passes on first-ever run when no existing file can be read", () => {
    expect(() => assertPlausibleStationCount(89_541, "x", existing(null))).not.toThrow();
  });
});

describe("stationSlug", () => {
  const base = "125-high-st-p5-station-1-boston-ma";

  it("gives the first station in a batch the base slug", () => {
    expect(stationSlug(base, 465967, true, new Map(), new Set())).toBe(base);
  });

  it("suffixes later stations in the batch that share a base slug", () => {
    const seen = new Map<string, number>();
    stationSlug(base, 1, true, seen, new Set());
    expect(stationSlug(base, 2, true, seen, new Set())).toBe(`${base}-2`);
  });

  it("suffixes a new station whose base slug a stored row already holds", () => {
    // AFDC re-listed the site as 465967 while ev-451599 still holds the slug.
    expect(stationSlug(base, 465967, true, new Map(), new Set([base]))).toBe(`${base}-465967`);
  });

  it("leaves an existing station on the base slug it already holds", () => {
    expect(stationSlug(base, 451599, false, new Map(), new Set([base]))).toBe(base);
  });
});

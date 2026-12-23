import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveContributionEntityUrl, resolveContributorContributionUrl } from "../contribution-urls";

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://commongrid.info");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveContributionEntityUrl", () => {
  it("resolves utilities to the live /grid-operators/:slug route", () => {
    expect(resolveContributionEntityUrl("utility", "flathead-electric-co-op")).toBe(
      "https://commongrid.info/grid-operators/flathead-electric-co-op"
    );
  });

  it("overrides broken legacy /utilitys/... fallback URLs when entity metadata is present", () => {
    expect(
      resolveContributionEntityUrl("utility", "flathead-electric-co-op", "/utilitys/flathead-electric-co-op")
    ).toBe("https://commongrid.info/grid-operators/flathead-electric-co-op");
  });

  it("resolves programs, power plants, and EV stations to their canonical routes", () => {
    expect(resolveContributionEntityUrl("program", "peak-rebate")).toBe(
      "https://commongrid.info/explore/programs/peak-rebate"
    );
    expect(resolveContributionEntityUrl("power_plant", "59th-street-ny")).toBe(
      "https://commongrid.info/power-plants/59th-street-ny"
    );
    expect(resolveContributionEntityUrl("ev_station", "station-1")).toBe(
      "https://commongrid.info/ev-charging/station-1"
    );
  });

  it("falls back to the contributions dashboard for unlinkable entity types", () => {
    expect(resolveContributionEntityUrl("territory", "region-st-6395")).toBe("https://commongrid.info/contributions");
  });
});

describe("resolveContributorContributionUrl", () => {
  it("normalizes nonexistent /contributions/:id relative and absolute links to /contributions", () => {
    expect(resolveContributorContributionUrl("/contributions/contrib-123")).toBe(
      "https://commongrid.info/contributions"
    );
    expect(resolveContributorContributionUrl("https://commongrid.info/contributions/contrib-123")).toBe(
      "https://commongrid.info/contributions"
    );
  });

  it("preserves moderator review links and absolutizes relative paths", () => {
    expect(resolveContributorContributionUrl("/mod/contributions/contrib-123")).toBe(
      "https://commongrid.info/mod/contributions/contrib-123"
    );
  });

  it("defaults to /contributions when url is missing", () => {
    expect(resolveContributorContributionUrl(null)).toBe("https://commongrid.info/contributions");
    expect(resolveContributorContributionUrl("")).toBe("https://commongrid.info/contributions");
  });
});

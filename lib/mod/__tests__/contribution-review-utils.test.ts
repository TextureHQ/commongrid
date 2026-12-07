import { describe, expect, it } from "vitest";
import {
  classifyProgramDuplicate,
  groupContributionChanges,
  isSafeHttpUrl,
  normalizeOrganizationRefs,
  normalizeUrlForMatch,
} from "../contribution-review-utils";

describe("normalizeOrganizationRefs", () => {
  it("normalizes structured objects and legacy bare strings", () => {
    expect(
      normalizeOrganizationRefs([
        { entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" },
        "vermont-electric-cooperative",
        { entityId: "  pjm  ", role: "FUNDER" },
        { entityId: "", role: "ADMINISTRATOR" },
        null,
      ])
    ).toEqual([
      { entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" },
      { entityId: "vermont-electric-cooperative", role: "ADMINISTRATOR" },
      { entityId: "pjm", role: "FUNDER" },
    ]);
  });

  it("returns empty array for non-array inputs", () => {
    expect(normalizeOrganizationRefs(null)).toEqual([]);
    expect(normalizeOrganizationRefs("pge")).toEqual([]);
  });
});

describe("URL helpers", () => {
  it("allows only http and https URLs", () => {
    expect(isSafeHttpUrl("https://portlandgeneral.com/ptr")).toBe(true);
    expect(isSafeHttpUrl("http://example.com")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,hi")).toBe(false);
    expect(isSafeHttpUrl("not-a-url")).toBe(false);
    expect(isSafeHttpUrl(null)).toBe(false);
  });

  it("normalizes URLs by stripping protocol, www, trailing slash, and query", () => {
    expect(normalizeUrlForMatch("https://www.PortlandGeneral.com/save-money/peak-time-rebates/?utm=1")).toBe(
      "portlandgeneral.com/save-money/peak-time-rebates"
    );
    expect(normalizeUrlForMatch("http://portlandgeneral.com/save-money/peak-time-rebates")).toBe(
      "portlandgeneral.com/save-money/peak-time-rebates"
    );
  });
});

describe("classifyProgramDuplicate", () => {
  it("prioritizes exact_slug over other signals", () => {
    expect(
      classifyProgramDuplicate(
        { name: "Peak Time Rebates", slug: "peak-time-rebates" },
        { name: "Peak Time Rebates", slug: "peak-time-rebates" }
      )
    ).toBe("exact_slug");
  });

  it("detects exact_name regardless of case and punctuation", () => {
    expect(
      classifyProgramDuplicate(
        { name: "Peak Time Rebates", slug: "pge-peak-time-rebates" },
        { name: "peak-time rebates!", slug: "other-slug" }
      )
    ).toBe("exact_name");
  });

  it("detects singular vs plural as similar_name (e.g. PGE Peak Time Rebate vs Peak Time Rebates)", () => {
    expect(
      classifyProgramDuplicate(
        { name: "Peak Time Rebates", slug: "peak-time-rebates" },
        { name: "Peak Time Rebate", slug: "portland-general-electric-or-1-peak-time-rebate" }
      )
    ).toBe("similar_name");
  });

  it("detects same normalized program website", () => {
    expect(
      classifyProgramDuplicate(
        {
          name: "Smart Grid Rewards",
          slug: "smart-grid-rewards",
          website: "https://www.portlandgeneral.com/ptr/",
        },
        {
          name: "Peak Time Rebate",
          slug: "pge-ptr",
          programWebsite: "http://portlandgeneral.com/ptr?ref=cg",
        }
      )
    ).toBe("same_website");
  });

  it("detects substring containment for descriptive names", () => {
    expect(
      classifyProgramDuplicate(
        { name: "Bring Your Own Battery", slug: "byob" },
        { name: "Flexible Load - Bring Your Own Battery", slug: "flexible-load-byob" }
      )
    ).toBe("similar_name");
  });

  it("returns null for unrelated programs", () => {
    expect(
      classifyProgramDuplicate(
        { name: "Peak Time Rebates", slug: "peak-time-rebates", website: "https://pge.com/ptr" },
        {
          name: "Smart Thermostat Direct Install",
          slug: "pge-smart-thermostat",
          programWebsite: "https://pge.com/tstat",
        }
      )
    ).toBeNull();
  });
});

describe("groupContributionChanges", () => {
  it("groups and orders program fields by canonical section and definition order", () => {
    const sections = groupContributionChanges("program", {
      program_website: { old: null, new: "https://pge.com/ptr" },
      market_segments: { old: null, new: ["RESIDENTIAL"] },
      organizations: { old: null, new: [{ entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" }] },
      name: { old: null, new: "Peak Time Rebates" },
      asset_types: { old: null, new: ["THERMOSTAT"] },
      status: { old: null, new: "ACTIVE" },
    });

    expect(sections.map((s) => s.section)).toEqual(["basic", "organizations", "attributes", "contact"]);
    expect(sections[0].fields.map((f) => f.field)).toEqual(["name", "status"]);
    expect(sections[0].fields[0]).toMatchObject({ displayName: "Program Name", isCritical: true });
    expect(sections[1].fields[0]).toMatchObject({
      field: "organizations",
      displayName: "Linked Organizations",
      isCritical: true,
    });
    expect(sections[2].fields.map((f) => f.field)).toEqual(["asset_types", "market_segments"]);
    expect(sections[3].fields.map((f) => f.field)).toEqual(["program_website"]);
  });

  it("places unregistered fields cleanly into Other Fields with humanized labels", () => {
    const sections = groupContributionChanges("program", {
      custom_note: { old: "a", new: "b" },
    });

    expect(sections).toHaveLength(1);
    expect(sections[0].label).toBe("Other Fields");
    expect(sections[0].fields[0]).toMatchObject({
      field: "custom_note",
      displayName: "Custom Note",
      isCritical: false,
    });
  });
});

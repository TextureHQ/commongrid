import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildContributionReviewContext } from "../contribution-review-context";

const mockSelect = vi.fn();

vi.mock("@/lib/db/client", () => ({
  getDb: () => ({
    select: mockSelect,
  }),
}));

function makeQueryResult(rows: unknown[]) {
  const promise = Promise.resolve(rows);
  return {
    from: () => ({
      where: () => Object.assign(promise, { limit: () => Promise.resolve(rows) }),
    }),
  };
}

describe("buildContributionReviewContext", () => {
  beforeEach(() => {
    mockSelect.mockReset();
  });

  it("hydrates contributor, slug collision, linked utility metadata, and duplicate programs for a program create", async () => {
    // 1. hydrateContributor(user-1)
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        {
          id: "user-1",
          displayName: "Cyril Brunner",
          role: "moderator",
          avatarUrl: null,
          affiliation: "Texture",
          contributionCount: 12,
          approvedCount: 11,
          returnedCount: 1,
        },
      ])
    );
    // 2. currentEntity lookup by entityId (none for new create)
    mockSelect.mockReturnValueOnce(makeQueryResult([]));
    // 3. slug collision lookup on programs
    mockSelect.mockReturnValueOnce(
      makeQueryResult([{ id: "dd2d5666", slug: "peak-time-rebates", name: "Peak Time Rebates" }])
    );
    // 4. resolveOrganizations -> utilities query
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        {
          id: "util-pge",
          slug: "portland-general-electric-or-1",
          name: "Portland General Electric",
          jurisdiction: "OR",
          segment: "INVESTOR_OWNED_UTILITY",
          status: "ACTIVE",
          eiaId: "15248",
          customerCount: 930000,
          website: "https://portlandgeneral.com",
        },
      ])
    );
    // 5. existing programs linked to PGE
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        {
          id: "prog-pge-ptr",
          slug: "portland-general-electric-or-1-peak-time-rebate",
          name: "Peak Time Rebate",
          status: "ACTIVE",
          programWebsite: "https://portlandgeneral.com/save-money/peak-time-rebates",
        },
        {
          id: "dd2d5666",
          slug: "peak-time-rebates",
          name: "Peak Time Rebates",
          status: "ACTIVE",
          programWebsite: null,
        },
        {
          id: "prog-pge-ev",
          slug: "pge-ev-charging",
          name: "EV Smart Charging",
          status: "ACTIVE",
          programWebsite: "https://portlandgeneral.com/ev",
        },
      ])
    );

    const review = await buildContributionReviewContext({
      id: "901dba04-ab6a-4e3b-9a8d-0fea09acc064",
      userId: "user-1",
      entityType: "program",
      entityId: "new-prog-uuid",
      entitySlug: "peak-time-rebates",
      entityVersion: 0,
      changeType: "create",
      status: "pending",
      changes: {
        name: { old: null, new: "Peak Time Rebates" },
        organizations: {
          old: null,
          new: [{ entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" }],
        },
      },
    });

    expect(review.changeType).toBe("create");
    expect(review.contributor).toMatchObject({
      displayName: "Cyril Brunner",
      role: "moderator",
      approvedCount: 11,
      returnedCount: 1,
    });

    // Preflight warnings include both slug_conflict (error) and possible_duplicate_program (warning)
    expect(review.preflightWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "slug_conflict",
          severity: "error",
          href: "/explore/programs/peak-time-rebates",
        }),
        expect.objectContaining({
          code: "possible_duplicate_program",
          severity: "warning",
        }),
      ])
    );

    expect(review.entityDetail?.kind).toBe("program");
    if (review.entityDetail?.kind === "program") {
      expect(review.entityDetail.hasAdministrator).toBe(true);
      expect(review.entityDetail.organizations).toEqual([
        expect.objectContaining({
          entityId: "portland-general-electric-or-1",
          role: "ADMINISTRATOR",
          resolved: true,
          name: "Portland General Electric",
          href: "/grid-operators/portland-general-electric-or-1",
          eiaId: "15248",
          customerCount: 930000,
        }),
      ]);
      // Duplicates sorted first: exact_slug, similar_name, then non-duplicate
      expect(review.entityDetail.existingPrograms.map((p) => [p.name, p.matchReason])).toEqual([
        ["Peak Time Rebates", "exact_slug"],
        ["Peak Time Rebate", "similar_name"],
        ["EV Smart Charging", null],
      ]);
    }
  });

  it("warns loudly when a program create has no Administrator Utility", async () => {
    mockSelect.mockReturnValueOnce(makeQueryResult([])); // contributor null
    mockSelect.mockReturnValueOnce(makeQueryResult([])); // currentEntity
    mockSelect.mockReturnValueOnce(makeQueryResult([])); // slug conflict check

    const review = await buildContributionReviewContext({
      id: "contrib-no-org",
      userId: null,
      entityType: "program",
      entityId: "prog-new-2",
      entitySlug: "orphan-program",
      entityVersion: 0,
      changeType: "create",
      status: "pending",
      changes: {
        name: { old: null, new: "Orphan Program" },
      },
    });

    expect(review.preflightWarnings).toEqual([
      expect.objectContaining({
        code: "missing_administrator_utility",
        severity: "warning",
      }),
    ]);
    expect(review.entityDetail).toMatchObject({
      kind: "program",
      hasAdministrator: false,
      organizations: [],
      existingPrograms: [],
    });
  });

  it("surfaces version_conflict on an update and excludes the program itself from sibling existing programs", async () => {
    mockSelect.mockReturnValueOnce(makeQueryResult([])); // contributor
    // currentEntity at v4 (contribution based on v2)
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        {
          id: "prog-1",
          slug: "my-program",
          name: "My Program",
          version: 4,
          organizations: [{ entityId: "util-slug", role: "ADMINISTRATOR" }],
        },
      ])
    );
    // resolveOrganizations -> utilities
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        {
          id: "u1",
          slug: "util-slug",
          name: "Example Utility",
          jurisdiction: "CA",
          segment: "MUNICIPAL_UTILITY",
          status: "ACTIVE",
          eiaId: "1234",
          customerCount: 50000,
          website: "https://exampleutility.org",
        },
      ])
    );
    // existing programs includes prog-1 (self) and prog-2 (sibling)
    mockSelect.mockReturnValueOnce(
      makeQueryResult([
        { id: "prog-1", slug: "my-program", name: "My Program", status: "ACTIVE", programWebsite: null },
        { id: "prog-2", slug: "other-program", name: "Other Program", status: "ACTIVE", programWebsite: null },
      ])
    );

    const review = await buildContributionReviewContext({
      id: "contrib-upd",
      userId: "u-contrib",
      entityType: "program",
      entityId: "prog-1",
      entitySlug: "my-program",
      entityVersion: 2,
      changeType: "update",
      status: "pending",
      changes: {
        description: { old: "old", new: "new" },
      },
    });

    expect(review.preflightWarnings).toEqual([
      expect.objectContaining({
        code: "version_conflict",
        severity: "error",
      }),
    ]);
    expect(review.entityDetail?.existingPrograms.map((p) => p.id)).toEqual(["prog-2"]);
  });

  it("skips approval-blocking preflight checks on already-approved contributions", async () => {
    mockSelect.mockReturnValueOnce(makeQueryResult([])); // contributor
    mockSelect.mockReturnValueOnce(
      makeQueryResult([{ id: "prog-1", slug: "my-program", name: "My Program", version: 2, organizations: [] }])
    );

    const review = await buildContributionReviewContext({
      id: "contrib-done",
      userId: null,
      entityType: "program",
      entityId: "prog-1",
      entitySlug: "my-program",
      entityVersion: 1,
      changeType: "update",
      status: "approved",
      changes: { name: { old: "Old", new: "My Program" } },
    });

    expect(review.preflightWarnings).toEqual([]);
  });
});

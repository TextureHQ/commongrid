import { beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "./route";

const mockSelect = vi.fn();
const mockUpdate = vi.fn();
const mockAddContributionContext = vi.fn();
const mockBuildContributionReviewContext = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireCurrentUser: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: () => ({
    select: mockSelect,
    update: mockUpdate,
  }),
}));

vi.mock("@/lib/mod/contribution-context", () => ({
  addContributionContext: (...args: unknown[]) => mockAddContributionContext(...args),
}));

vi.mock("@/lib/mod/contribution-review-context", () => ({
  buildContributionReviewContext: (...args: unknown[]) => mockBuildContributionReviewContext(...args),
}));

vi.mock("@/lib/db/schema", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db/schema")>("@/lib/db/schema");
  return {
    ...actual,
    communityEditableFields: {
      entityType: "entity_type",
      fieldName: "field_name",
      fieldType: "field_type",
      validationRules: "validation_rules",
    },
  };
});

import { requireCurrentUser } from "@/lib/auth";

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/v1/contributions/contrib-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeContext() {
  return { params: Promise.resolve({ id: "contrib-1" }) };
}

describe("GET /api/v1/contributions/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns contribution hydrated with entityContext and reviewContext", async () => {
    const contributionRow = {
      id: "contrib-1",
      userId: "user-1",
      entityType: "program",
      entityId: "prog-1",
      entitySlug: "peak-time-rebates",
      entityVersion: 0,
      changeType: "create",
      status: "pending",
      changes: { name: { old: null, new: "Peak Time Rebates" } },
      sourceType: "utility_website",
      sourceUrl: "https://portlandgeneral.com/ptr",
      sourceDate: "2026-10-20",
    };

    mockSelect.mockReturnValueOnce({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve([contributionRow]),
        }),
      }),
    });

    mockAddContributionContext.mockResolvedValueOnce([
      {
        ...contributionRow,
        entityContext: { name: "Peak Time Rebates", href: null, availability: "new" },
      },
    ]);

    mockBuildContributionReviewContext.mockResolvedValueOnce({
      changeType: "create",
      contributor: {
        id: "user-1",
        displayName: "Contributor",
        role: "contributor",
        avatarUrl: null,
        affiliation: null,
        contributionCount: 1,
        approvedCount: 0,
        returnedCount: 0,
      },
      preflightWarnings: [],
      entityDetail: null,
    });

    const req = new Request("http://localhost/api/v1/contributions/contrib-1", { method: "GET" });
    const res = await route.GET(req as never, makeContext());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.entityContext).toEqual({
      name: "Peak Time Rebates",
      href: null,
      availability: "new",
    });
    expect(body.data.reviewContext).toMatchObject({
      changeType: "create",
      contributor: { displayName: "Contributor" },
    });
    expect(body.data.sourceUrl).toBe("https://portlandgeneral.com/ptr");
  });
});

describe("PATCH /api/v1/contributions/:id", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    (requireCurrentUser as ReturnType<typeof vi.fn>).mockResolvedValue({ id: "user-1" });

    mockSelect.mockImplementation((projection?: Record<string, unknown>) => {
      const isFieldMetaLookup = Boolean(projection);

      return {
        from: () => ({
          where: () => {
            if (isFieldMetaLookup) {
              return Promise.resolve([
                {
                  fieldName: "asset_types",
                  validationRules: { enum: ["BATTERY", "EV_CHARGER"] },
                },
              ]);
            }

            return {
              limit: () =>
                Promise.resolve([
                  {
                    id: "contrib-1",
                    userId: "user-1",
                    entityType: "program",
                    status: "pending",
                    changes: { asset_types: { old: ["BATTERY"], new: ["BATTERY"] } },
                  },
                ]),
            };
          },
        }),
      };
    });

    mockUpdate.mockReturnValue({
      set: () => ({
        where: () => ({
          returning: () => Promise.resolve([]),
        }),
      }),
    });
  });

  it("rejects invalid enum-array members on multi_enum fields", async () => {
    const res = await route.PATCH(
      makeRequest({
        changes: { asset_types: ["BATTERY", "NOT_REAL"] },
      }) as never,
      makeContext()
    );

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(String(body.error?.message ?? body.error ?? "")).toMatch(/invalid values/i);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("accepts valid multi_enum updates", async () => {
    const res = await route.PATCH(
      makeRequest({
        changes: { asset_types: ["BATTERY", "EV_CHARGER"] },
        edit_summary: "Updated asset types for the program record",
      }) as never,
      makeContext()
    );

    expect(res.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalled();
  });
});

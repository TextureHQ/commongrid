import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { POST as bulkContributionsHandler } from "./route";

vi.mock("@/lib/auth", () => ({ requireCurrentUser: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/knock/client", () => ({ isKnockConfigured: () => false }));

describe("POST /api/v1/contributions/bulk", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireCurrentUser).mockResolvedValue({
      id: "user-1",
      email: "contributor@example.com",
      displayName: "Jane Contributor",
      role: "contributor",
      avatarUrl: null,
      authProviderId: "clerk-1",
      reputationScore: 50,
      isBanned: false,
      bannedAt: null,
      bannedUntil: null,
      banReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      contributionCount: 5,
    });
  });

  it("submits multiple entity edits in a single changeset", async () => {
    const mockCreatedChangeset = {
      id: "cs-123",
      userId: "user-1",
      title: "Utility website corrections",
      status: "submitted",
      contributionCount: 2,
    };

    const mockCreatedContributions = [
      {
        id: "contrib-1",
        changesetId: "cs-123",
        entityType: "utility",
        entityId: "u-1",
        status: "pending",
      },
      {
        id: "contrib-2",
        changesetId: "cs-123",
        entityType: "utility",
        entityId: "u-2",
        status: "pending",
      },
    ];

    const mockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue([{ id: "u-1", slug: "util-1", version: 1 }]),
          }),
        }),
      }),
      transaction: vi.fn().mockImplementation(async (callback) => {
        let insertCount = 0;
        const tx = {
          insert: vi.fn().mockImplementation((_table) => ({
            values: vi.fn().mockImplementation(() => ({
              returning: vi.fn().mockImplementation(() => {
                insertCount++;
                if (insertCount === 1) {
                  return Promise.resolve([mockCreatedChangeset]);
                }
                return Promise.resolve([mockCreatedContributions[insertCount - 2]]);
              }),
            })),
          })),
        };

        return callback(tx);
      }),
    };

    vi.mocked(getDb).mockReturnValue(mockDb as unknown as ReturnType<typeof getDb>);

    const req = new Request("http://localhost:3000/api/v1/contributions/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Utility website corrections",
        edit_summary: "Updated website URLs with verified domains and HTTPS protocol.",
        source_type: "utility_website",
        source_url: "https://example.com/source",
        items: [
          {
            entity_type: "utility",
            entity_id: "util-1",
            entity_version: 1,
            changes: { website: "https://util1.com/" },
          },
          {
            entity_type: "utility",
            entity_id: "util-1",
            entity_version: 1,
            changes: { website: "https://util2.com/" },
          },
        ],
      }),
    }) as unknown as import("next/server").NextRequest;

    const res = await bulkContributionsHandler(req);
    expect(res.status).toBe(201);

    const json = await res.json();
    expect(json.data.total).toBe(2);
    expect(json.data.changeset.id).toBe("cs-123");
    expect(json.data.contributions.length).toBe(2);
  });

  it("rejects payload without items", async () => {
    const req = new Request("http://localhost:3000/api/v1/contributions/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Empty batch",
        items: [],
      }),
    }) as unknown as import("next/server").NextRequest;

    const res = await bulkContributionsHandler(req);
    expect(res.status).toBe(400);
  });
});

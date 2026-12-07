import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { requireModerator } from "@/lib/mod/require-moderator";
import { listReviewBatches } from "@/lib/mod/review-batches";
import { GET as getStatsHandler } from "./route";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/mod/require-moderator", () => ({ requireModerator: vi.fn() }));
vi.mock("@/lib/mod/review-batches", () => ({ listReviewBatches: vi.fn() }));

describe("GET /api/v1/mod/stats", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireModerator).mockResolvedValue({
      id: "mod-1",
      email: "mod@example.com",
      displayName: "Moderator One",
      role: "moderator",
      avatarUrl: null,
      authProviderId: "clerk-1",
      reputationScore: 100,
      isBanned: false,
      bannedAt: null,
      banReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      contributionCount: 10,
    });
  });

  it("aggregates contributions and bulk batches into pending_count and reviewed stats", async () => {
    const mockDb = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockImplementation(() => {
            return Promise.resolve([{ count: 3, avgMs: 3600000 }]);
          }),
        }),
      }),
    };
    vi.mocked(getDb).mockReturnValue(mockDb as unknown as ReturnType<typeof getDb>);

    vi.mocked(listReviewBatches).mockResolvedValue([
      {
        id: "review:utility-websites:2026-11-batch-2",
        title: "Batch 2",
        entityType: "utility",
        createdAt: "2026-11-24T00:00:00.000Z",
        dataFile: "test.json",
        rows: [],
        digest: "d1",
        status: "pending",
        receipt: null,
      },
      {
        id: "review:utility-websites:2026-11",
        title: "Batch 1",
        entityType: "utility",
        createdAt: "2026-11-19T00:00:00.000Z",
        dataFile: "test.json",
        rows: [],
        digest: "d2",
        status: "approved",
        receipt: null,
      },
    ]);

    const req = new Request("http://localhost:3000/api/v1/mod/stats") as unknown as import("next/server").NextRequest;
    const res = await getStatsHandler(req);
    expect(res.status).toBe(200);

    const json = await res.json();
    // 3 pending contributions + 1 pending batch = 4 total pending
    expect(json.data.pending_count).toBe(4);
    expect(json.data.pending_contributions_count).toBe(3);
    expect(json.data.pending_batches_count).toBe(1);
    expect(json.data.reviewed_today).toBe(6); // 3 from contributions + 3 from batch moderation_actions
    expect(json.data.reviewed_this_week).toBe(6);
  });
});

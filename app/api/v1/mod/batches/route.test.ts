import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireModerator } from "@/lib/mod/require-moderator";
import { decideBatch, getBatchById, listReviewBatches } from "@/lib/mod/review-batches";
import { POST as reviewBatchHandler } from "./[id]/review/route";
import { GET as getBatchHandler } from "./[id]/route";
import { GET as listBatchesHandler } from "./route";

vi.mock("@/lib/mod/require-moderator", () => ({
  requireModerator: vi.fn(),
}));

vi.mock("@/lib/mod/review-batches", () => ({
  listReviewBatches: vi.fn(),
  getBatchById: vi.fn(),
  decideBatch: vi.fn(),
}));

describe("Review Batches API routes", () => {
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

  describe("GET /api/v1/mod/batches", () => {
    it("returns list of batches", async () => {
      vi.mocked(listReviewBatches).mockResolvedValue([
        {
          id: "review:utility-websites:2026-11-batch-2",
          title: "Utility website corrections — November 2026 (Batch 2)",
          description: "66 utility website corrections",
          entityType: "utility",
          createdAt: "2026-11-24T00:00:00.000Z",
          dataFile: "data/utility-website-corrections/2026-11-batch-2.json",
          rows: [],
          digest: "abc123digest",
          status: "pending",
          receipt: null,
        },
      ]);

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches?status=pending"
      ) as unknown as import("next/server").NextRequest;
      const res = await listBatchesHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.total).toBe(1);
      expect(json.data[0].id).toBe("review:utility-websites:2026-11-batch-2");
      expect(json.data[0].status).toBe("pending");
      expect(listReviewBatches).toHaveBeenCalledWith({ status: "pending" });
    });

    it("rejects invalid status filter with 400", async () => {
      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches?status=invalid"
      ) as unknown as import("next/server").NextRequest;
      const res = await listBatchesHandler(req);
      expect(res.status).toBe(400);
    });
  });

  describe("GET /api/v1/mod/batches/[id]", () => {
    it("returns single batch detail", async () => {
      vi.mocked(getBatchById).mockResolvedValue({
        id: "review:utility-websites:2026-11-batch-2",
        title: "Utility website corrections — November 2026 (Batch 2)",
        description: "66 utility website corrections",
        entityType: "utility",
        createdAt: "2026-11-24T00:00:00.000Z",
        dataFile: "data/utility-website-corrections/2026-11-batch-2.json",
        rows: [],
        digest: "abc123digest",
        status: "pending",
        receipt: null,
      });

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches/review%3Autility-websites%3A2026-11-batch-2"
      ) as unknown as import("next/server").NextRequest;
      const res = await getBatchHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.data.id).toBe("review:utility-websites:2026-11-batch-2");
    });

    it("returns 404 for unknown batch ID", async () => {
      vi.mocked(getBatchById).mockResolvedValue(null);

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches/non-existent"
      ) as unknown as import("next/server").NextRequest;
      const res = await getBatchHandler(req);
      expect(res.status).toBe(404);
    });
  });

  describe("POST /api/v1/mod/batches/[id]/review", () => {
    it("approves batch successfully", async () => {
      vi.mocked(decideBatch).mockResolvedValue("reviewed");
      vi.mocked(getBatchById).mockResolvedValue({
        id: "review:utility-websites:2026-11-batch-2",
        title: "Utility website corrections — November 2026 (Batch 2)",
        entityType: "utility",
        createdAt: "2026-11-24T00:00:00.000Z",
        dataFile: "data/utility-website-corrections/2026-11-batch-2.json",
        rows: [],
        digest: "valid_digest",
        status: "approved",
        receipt: {
          reviewerId: "mod-1",
          digest: "valid_digest",
          decision: "approve",
          report: null,
        },
      });

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches/review%3Autility-websites%3A2026-11-batch-2/review",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            digest: "valid_digest",
            decision: "approve",
            comment: "Approved batch after source verification.",
          }),
        }
      ) as unknown as import("next/server").NextRequest;

      const res = await reviewBatchHandler(req);
      expect(res.status).toBe(200);

      const json = await res.json();
      expect(json.data.decision).toBe("approve");
      expect(json.data.status).toBe("approved");
    });

    it("returns conflict on stale digest", async () => {
      vi.mocked(decideBatch).mockResolvedValue("stale");

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches/review%3Autility-websites%3A2026-11-batch-2/review",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            digest: "outdated_digest",
            decision: "approve",
          }),
        }
      ) as unknown as import("next/server").NextRequest;

      const res = await reviewBatchHandler(req);
      expect(res.status).toBe(409);
    });

    it("returns conflict if batch already reviewed", async () => {
      vi.mocked(decideBatch).mockResolvedValue("already_reviewed");

      const req = new Request(
        "http://localhost:3000/api/v1/mod/batches/review%3Autility-websites%3A2026-11-batch-2/review",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            digest: "valid_digest",
            decision: "approve",
          }),
        }
      ) as unknown as import("next/server").NextRequest;

      const res = await reviewBatchHandler(req);
      expect(res.status).toBe(409);
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPooledDb } from "@/lib/db/client-pooled";
import { decideBatch, getBatchById, getPendingBatchesCount, listReviewBatches } from "../review-batches";

vi.mock("@/lib/db/client-pooled", () => ({ getPooledDb: vi.fn() }));

describe("review batches registry and lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists registered batches with proposal counts", async () => {
    const mockDb = {
      select: vi.fn().mockReturnThis(),
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    };
    vi.mocked(getPooledDb).mockReturnValue(mockDb as unknown as ReturnType<typeof getPooledDb>);

    const batches = await listReviewBatches();
    expect(batches.length).toBeGreaterThanOrEqual(2);

    const batch1 = batches.find((b) => b.id === "review:utility-websites:2026-11");
    expect(batch1).toBeDefined();
    expect(batch1?.rows.length).toBe(132);
    expect(batch1?.status).toBe("pending");

    const batch2 = batches.find((b) => b.id === "review:utility-websites:2026-11-batch-2");
    expect(batch2).toBeDefined();
    expect(batch2?.rows.length).toBe(66);
    expect(batch2?.status).toBe("pending");
  });

  it("retrieves a single batch by ID with proposals and digest", async () => {
    const mockDb = {
      select: vi.fn().mockReturnThis(),
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    };
    vi.mocked(getPooledDb).mockReturnValue(mockDb as unknown as ReturnType<typeof getPooledDb>);

    const batch = await getBatchById("review:utility-websites:2026-11-batch-2");
    expect(batch).not.toBeNull();
    expect(batch?.id).toBe("review:utility-websites:2026-11-batch-2");
    expect(batch?.rows.length).toBe(66);
    expect(batch?.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(batch?.status).toBe("pending");
  });

  it("returns null for unknown batch IDs", async () => {
    const batch = await getBatchById("non-existent-batch");
    expect(batch).toBeNull();
  });

  it("rejects decisions with a stale proposal digest before opening a DB transaction", async () => {
    const result = await decideBatch(
      "review:utility-websites:2026-11-batch-2",
      "mod_user",
      "invalid_digest",
      "approve"
    );
    expect(result).toBe("stale");
    expect(getPooledDb).not.toHaveBeenCalled();
  });

  it("rejects decisions on unknown batch IDs", async () => {
    const result = await decideBatch("unknown:batch", "mod_user", "some_digest", "approve");
    expect(result).toBe("not_found");
  });

  it("counts pending batches accurately", async () => {
    const mockDb = {
      select: vi.fn().mockReturnThis(),
      from: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    };
    vi.mocked(getPooledDb).mockReturnValue(mockDb as unknown as ReturnType<typeof getPooledDb>);

    const count = await getPendingBatchesCount();
    expect(count).toBe(2);
  });
});

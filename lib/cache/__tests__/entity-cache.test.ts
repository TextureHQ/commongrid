import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dangerouslyDeleteByTag: vi.fn().mockResolvedValue(undefined),
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({
  dangerouslyDeleteByTag: mocks.dangerouslyDeleteByTag,
}));

vi.mock("next/cache", () => ({
  revalidateTag: mocks.revalidateTag,
  revalidatePath: mocks.revalidatePath,
}));

import { cacheTagHeaders, entityCacheTags, purgeCacheTags, purgeEntityCache } from "../entity-cache";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("cacheTagHeaders", () => {
  it("emits Cache-Tag as the primary tag and Vercel-Cache-Tag with all deduped tags", () => {
    expect(cacheTagHeaders("utility:flathead-electric-co-op", ["utility:uuid-1", "utilities", null, ""])).toEqual({
      "Cache-Tag": "utility:flathead-electric-co-op",
      "Vercel-Cache-Tag": "utility:flathead-electric-co-op,utility:uuid-1,utilities",
    });
  });

  it("drops duplicate tags and tags containing commas", () => {
    expect(cacheTagHeaders("utility:abc", ["utility:abc", "bad,tag", "utilities"])).toEqual({
      "Cache-Tag": "utility:abc",
      "Vercel-Cache-Tag": "utility:abc,utilities",
    });
  });
});

describe("entityCacheTags", () => {
  it("includes singular, versions, collection, changelog, and search tags for utilities", () => {
    expect(entityCacheTags("utility", "flathead-electric-co-op", ["2d95b7fc-9f3d-81e6-a70d-ea418ba8b200"])).toEqual([
      "changelog",
      "search",
      "utilities",
      "utility:flathead-electric-co-op",
      "utility:flathead-electric-co-op:versions",
      "utility:2d95b7fc-9f3d-81e6-a70d-ea418ba8b200",
      "utility:2d95b7fc-9f3d-81e6-a70d-ea418ba8b200:versions",
    ]);
  });

  it("handles entity types without version endpoints", () => {
    expect(entityCacheTags("transmission_line", "line-42")).toEqual([
      "changelog",
      "search",
      "transmission-lines",
      "transmission-line:line-42",
    ]);
  });
});

describe("purgeEntityCache", () => {
  it("deletes Vercel CDN tags, revalidates Next.js cache tags, and revalidates /changelog", async () => {
    await purgeEntityCache("utility", "flathead-electric-co-op", ["uuid-1"]);

    expect(mocks.dangerouslyDeleteByTag).toHaveBeenCalledWith([
      "changelog",
      "search",
      "utilities",
      "utility:flathead-electric-co-op",
      "utility:flathead-electric-co-op:versions",
      "utility:uuid-1",
      "utility:uuid-1:versions",
    ]);
    expect(mocks.revalidateTag).toHaveBeenCalledWith("utility:flathead-electric-co-op");
    expect(mocks.revalidateTag).toHaveBeenCalledWith("utilities");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/changelog");
  });

  it("swallows Vercel purge errors so approved writes still succeed", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.dangerouslyDeleteByTag.mockRejectedValueOnce(new Error("network blip"));

    await expect(purgeCacheTags("utility:flathead-electric-co-op")).resolves.toBeUndefined();
    expect(mocks.revalidateTag).toHaveBeenCalledWith("utility:flathead-electric-co-op");

    errorSpy.mockRestore();
  });
});

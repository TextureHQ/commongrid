import { beforeEach, describe, expect, it, vi } from "vitest";

import { hashApiKey, hasScope, isUserBanned, parseBearerToken } from "../auth";

const selectLimit = vi.fn();
const updateCatch = vi.fn();

vi.mock("@/lib/db/client", () => ({
  db: {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: () => ({
            limit: (...args: unknown[]) => selectLimit(...args),
          }),
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          catch: (...args: unknown[]) => updateCatch(...args),
        }),
      }),
    }),
  },
}));

vi.mock("@/lib/db/schema", () => ({
  apiKeys: {
    keyHash: "key_hash",
    userId: "user_id",
  },
  users: {
    id: "id",
    bannedAt: "banned_at",
    bannedUntil: "banned_until",
  },
}));

describe("isUserBanned", () => {
  const now = new Date("2027-01-01T12:00:00Z");

  it("returns false when bannedAt is null or undefined", () => {
    expect(isUserBanned({ bannedAt: null, bannedUntil: null }, now)).toBe(false);
    expect(isUserBanned({}, now)).toBe(false);
  });

  it("returns true for permanent bans and soft-deleted accounts (bannedUntil is null)", () => {
    expect(isUserBanned({ bannedAt: new Date("2026-12-01T00:00:00Z"), bannedUntil: null }, now)).toBe(true);
  });

  it("returns true when temporary suspension is still active", () => {
    expect(
      isUserBanned(
        {
          bannedAt: new Date("2026-12-31T00:00:00Z"),
          bannedUntil: new Date("2027-01-02T00:00:00Z"),
        },
        now
      )
    ).toBe(true);
  });

  it("returns false when temporary suspension has expired", () => {
    expect(
      isUserBanned(
        {
          bannedAt: new Date("2026-12-01T00:00:00Z"),
          bannedUntil: new Date("2027-01-01T11:59:59Z"),
        },
        now
      )
    ).toBe(false);
  });
});

describe("hashApiKey", () => {
  it("returns a 64-char hex string", () => {
    const hash = hashApiKey("cg_test_key_12345");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic", () => {
    const key = "cg_some_api_key";
    expect(hashApiKey(key)).toBe(hashApiKey(key));
  });

  it("produces different hashes for different keys", () => {
    expect(hashApiKey("cg_key_a")).not.toBe(hashApiKey("cg_key_b"));
  });
});

describe("parseBearerToken", () => {
  it("extracts the token from a Bearer header", () => {
    expect(parseBearerToken("Bearer cg_abc")).toBe("cg_abc");
  });

  it("is case-insensitive on the scheme", () => {
    expect(parseBearerToken("bearer cg_abc")).toBe("cg_abc");
    expect(parseBearerToken("BEARER cg_abc")).toBe("cg_abc");
  });

  it("rejects Basic and other schemes", () => {
    expect(parseBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(parseBearerToken("Digest abc")).toBeNull();
  });

  it("rejects a raw token without a scheme", () => {
    expect(parseBearerToken("cg_abc")).toBeNull();
  });

  it("rejects empty Bearer tokens", () => {
    expect(parseBearerToken("Bearer")).toBeNull();
    expect(parseBearerToken("Bearer ")).toBeNull();
    expect(parseBearerToken("Bearer   ")).toBeNull();
  });
});

describe("hasScope", () => {
  describe("exact match", () => {
    it("grants exact resource:action", () => {
      expect(hasScope(["utilities:read"], "utilities", "read")).toBe(true);
    });

    it("denies wrong action", () => {
      expect(hasScope(["utilities:read"], "utilities", "write")).toBe(false);
    });

    it("denies wrong resource", () => {
      expect(hasScope(["utilities:read"], "programs", "read")).toBe(false);
    });
  });

  describe("wildcard *:*", () => {
    it("grants any resource and action", () => {
      expect(hasScope(["*:*"], "utilities", "read")).toBe(true);
      expect(hasScope(["*:*"], "programs", "delete")).toBe(true);
    });
  });

  describe("wildcard *:action", () => {
    it("grants any resource for the specified action", () => {
      expect(hasScope(["*:read"], "utilities", "read")).toBe(true);
      expect(hasScope(["*:read"], "programs", "read")).toBe(true);
    });

    it("denies different action", () => {
      expect(hasScope(["*:read"], "utilities", "write")).toBe(false);
    });
  });

  describe("wildcard resource:*", () => {
    it("grants any action for the specified resource", () => {
      expect(hasScope(["utilities:*"], "utilities", "read")).toBe(true);
      expect(hasScope(["utilities:*"], "utilities", "write")).toBe(true);
    });

    it("denies different resource", () => {
      expect(hasScope(["utilities:*"], "programs", "read")).toBe(false);
    });
  });

  describe("multiple scopes", () => {
    it("grants if any scope matches", () => {
      expect(hasScope(["programs:read", "utilities:read"], "utilities", "read")).toBe(true);
    });

    it("denies if no scope matches", () => {
      expect(hasScope(["programs:read", "utilities:write"], "utilities", "read")).toBe(false);
    });
  });

  describe("edge cases", () => {
    it("returns false for empty scopes array", () => {
      expect(hasScope([], "utilities", "read")).toBe(false);
    });

    it("skips malformed scope entries (no colon)", () => {
      expect(hasScope(["nocolon", "utilities:read"], "utilities", "read")).toBe(true);
      expect(hasScope(["nocolon"], "utilities", "read")).toBe(false);
    });
  });
});

function makeKeyRow(
  overrides: Partial<{
    id: string;
    name: string;
    scopes: string[];
    isActive: boolean;
    expiresAt: Date | null;
    tier: string;
    userId: string | null;
    ownerId: string | null;
    ownerBannedAt: Date | null;
    ownerBannedUntil: Date | null;
  }> = {}
) {
  const userId = overrides.userId !== undefined ? overrides.userId : "user_1";
  return {
    apiKey: {
      id: overrides.id ?? "key_1",
      name: overrides.name ?? "Test",
      scopes: overrides.scopes ?? ["*:read"],
      isActive: overrides.isActive ?? true,
      expiresAt: overrides.expiresAt ?? null,
      tier: overrides.tier ?? "registered",
      userId,
    },
    ownerId: overrides.ownerId !== undefined ? overrides.ownerId : userId,
    ownerBannedAt: overrides.ownerBannedAt ?? null,
    ownerBannedUntil: overrides.ownerBannedUntil ?? null,
  };
}

describe("validateApiKey", () => {
  beforeEach(() => {
    selectLimit.mockReset();
    updateCatch.mockReset();
  });

  it("rejects missing Authorization", async () => {
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey(null, "", "")).resolves.toEqual({
      valid: false,
      error: "Missing Authorization header",
    });
    expect(selectLimit).not.toHaveBeenCalled();
  });

  it("rejects non-Bearer schemes", async () => {
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Basic abc", "", "")).resolves.toEqual({
      valid: false,
      error: "Invalid Authorization header format",
    });
    await expect(validateApiKey("cg_raw_token_no_scheme", "", "")).resolves.toEqual({
      valid: false,
      error: "Invalid Authorization header format",
    });
  });

  it("accepts case-insensitive Bearer scheme", async () => {
    selectLimit.mockResolvedValue([makeKeyRow()]);
    updateCatch.mockReturnValue(undefined);
    const { validateApiKey } = await import("../auth");
    const result = await validateApiKey("bearer cg_active-key", "", "");
    expect(result.valid).toBe(true);
  });

  it("rejects empty Bearer token", async () => {
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer   ", "", "")).resolves.toEqual({
      valid: false,
      error: "Invalid Authorization header format",
    });
  });

  it("rejects keys that are not cg_-prefixed", async () => {
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer not_a_cg_key", "", "")).resolves.toEqual({
      valid: false,
      error: "Invalid API key format",
    });
  });

  it("rejects unknown keys", async () => {
    selectLimit.mockResolvedValue([]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_unknown", "", "")).resolves.toEqual({
      valid: false,
      error: "Invalid API key",
    });
  });

  it("rejects inactive keys", async () => {
    selectLimit.mockResolvedValue([makeKeyRow({ name: "Revoked", isActive: false })]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_revoked", "", "")).resolves.toEqual({
      valid: false,
      error: "API key is inactive",
    });
  });

  it("rejects user-owned keys whose owner is permanently banned or soft-deleted", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        userId: "user_deleted",
        ownerId: "user_deleted",
        ownerBannedAt: new Date("2027-01-01T00:00:00Z"),
        ownerBannedUntil: null,
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_deleted_owner", "", "")).resolves.toEqual({
      valid: false,
      error: "API key owner account is suspended",
    });
    expect(updateCatch).not.toHaveBeenCalled();
  });

  it("rejects user-owned keys whose owner has an active temporary suspension", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        userId: "user_temp_ban",
        ownerId: "user_temp_ban",
        ownerBannedAt: new Date(Date.now() - 60_000),
        ownerBannedUntil: new Date(Date.now() + 3_600_000),
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_temp_banned", "", "")).resolves.toEqual({
      valid: false,
      error: "API key owner account is suspended",
    });
  });

  it("accepts user-owned keys whose temporary suspension has expired", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        userId: "user_unbanned",
        ownerId: "user_unbanned",
        ownerBannedAt: new Date(Date.now() - 7_200_000),
        ownerBannedUntil: new Date(Date.now() - 3_600_000),
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    const result = await validateApiKey("Bearer cg_expired_ban", "", "");
    expect(result.valid).toBe(true);
    expect(result.userId).toBe("user_unbanned");
  });

  it("rejects user-owned keys when the owning user row is missing", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        userId: "user_missing",
        ownerId: null,
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_orphan", "", "")).resolves.toEqual({
      valid: false,
      error: "API key owner account not found",
    });
  });

  it("accepts server-provisioned keys (userId: null) without an owner row", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        id: "key_srv",
        name: "Server Revalidate",
        scopes: ["cache:revalidate"],
        userId: null,
        ownerId: null,
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_server_key", "cache", "revalidate")).resolves.toEqual({
      valid: true,
      identity: "Server Revalidate",
      apiKeyId: "key_srv",
      userId: null,
      tier: "registered",
      scopes: ["cache:revalidate"],
    });
  });

  it("accepts active user-owned keys and returns userId and registered tier", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        id: "key_1",
        name: "My App",
        scopes: ["utilities:read"],
        userId: "user_42",
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_active-key", "", "")).resolves.toEqual({
      valid: true,
      identity: "My App",
      apiKeyId: "key_1",
      userId: "user_42",
      tier: "registered",
      scopes: ["utilities:read"],
    });
  });

  it("maps bulk tier from the key row", async () => {
    selectLimit.mockResolvedValue([
      makeKeyRow({
        id: "key_bulk",
        name: "Bulk",
        tier: "bulk",
        userId: "user_bulk",
      }),
    ]);
    const { validateApiKey } = await import("../auth");
    const result = await validateApiKey("Bearer cg_bulk-key", "", "");
    expect(result.valid).toBe(true);
    expect(result.tier).toBe("bulk");
    expect(result.userId).toBe("user_bulk");
  });

  it("enforces scopes when resource and action are provided", async () => {
    selectLimit.mockResolvedValue([makeKeyRow({ name: "Read only", scopes: ["*:read"] })]);
    const { validateApiKey } = await import("../auth");
    await expect(validateApiKey("Bearer cg_readonly", "utilities", "write")).resolves.toEqual({
      valid: false,
      error: "Insufficient scope",
    });
  });
});

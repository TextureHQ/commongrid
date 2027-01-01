import type { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireCurrentUser = vi.fn();
const selectLimit = vi.fn();
const selectWhere = vi.fn();
const updateReturning = vi.fn();
const updateSet = vi.fn();
const insertReturning = vi.fn();
const insertValues = vi.fn();
const txExecute = vi.fn();
const txSelectWhere = vi.fn();

const mockTx = {
  execute: (...args: unknown[]) => txExecute(...args),
  select: () => ({
    from: () => ({
      where: (...args: unknown[]) => {
        txSelectWhere(...args);
        return Promise.resolve(txSelectWhere.mock.results.at(-1)?.value ?? []);
      },
    }),
  }),
  insert: () => ({
    values: (values: unknown) => {
      insertValues(values);
      return {
        returning: (...args: unknown[]) => insertReturning(...args),
      };
    },
  }),
};

const pooledTransaction = vi.fn(async (callback: (tx: typeof mockTx) => Promise<unknown>) => callback(mockTx));

vi.mock("@/lib/auth", () => ({
  requireCurrentUser: (...args: unknown[]) => requireCurrentUser(...args),
}));

vi.mock("@/lib/db/client", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: (...args: unknown[]) => {
          selectWhere(...args);
          const result = selectWhere.mock.results.at(-1)?.value ?? [];
          return Object.assign(Promise.resolve(result), {
            limit: (...limitArgs: unknown[]) => selectLimit(...limitArgs),
            orderBy: () => Promise.resolve(result),
          });
        },
      }),
    }),
    update: () => ({
      set: (values: unknown) => {
        updateSet(values);
        return {
          where: () => ({
            returning: (...args: unknown[]) => updateReturning(...args),
          }),
        };
      },
    }),
  }),
}));

vi.mock("@/lib/db/client-pooled", () => ({
  getPooledDb: () => ({
    transaction: pooledTransaction,
  }),
}));

import { DELETE, PATCH } from "@/app/api/v1/developer/keys/[id]/route";
import { GET as GET_KEYS, POST } from "@/app/api/v1/developer/keys/route";
import { GET as GET_STATS } from "@/app/api/v1/developer/stats/route";
import { GET as GET_USAGE } from "@/app/api/v1/developer/usage/route";

const OWNER = {
  id: "user_owner",
  clerkUserId: "clerk_owner",
  role: "contributor",
  bannedAt: null,
  bannedUntil: null,
};

const BANNED_OWNER = {
  ...OWNER,
  bannedAt: new Date("2027-01-01T00:00:00Z"),
  bannedUntil: null,
  banReason: "account_deleted",
};

function makeJsonRequest(method: string, url: string, body?: unknown): NextRequest {
  return new Request(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  }) as unknown as NextRequest;
}

describe("PATCH /api/v1/developer/keys/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireCurrentUser.mockResolvedValue(OWNER);
    selectLimit.mockResolvedValue([
      {
        id: "key_1",
        userId: OWNER.id,
        name: "My Key",
        keyPrefix: "cg_12345678",
        keyHash: "sha256_secret_hash",
        scopes: ["*:read"],
        isActive: true,
      },
    ]);
  });

  it.each([
    ["*:*"],
    ["cache:revalidate"],
    ["cache:*"],
    ["*:revalidate"],
    ["utilities:write"],
    ["utilities:read", "*:*"],
  ])("rejects privileged scope escalation attempt %j with 400 and never updates DB", async (...scopes) => {
    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", {
      scopes,
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error.code).toBe("VALIDATION_ERROR");
    expect(json.error.details).toEqual({ field: "scopes" });
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("rejects non-string scopes and empty arrays", async () => {
    for (const badScopes of [[], [null], [42], "*:read"]) {
      const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", {
        scopes: badScopes,
      });
      const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
      expect(res.status).toBe(400);
      expect(updateSet).not.toHaveBeenCalled();
    }
  });

  it("accepts valid read-only scopes, deduplicates them, and omits keyHash", async () => {
    updateReturning.mockResolvedValue([
      {
        id: "key_1",
        name: "My Key",
        keyHash: "sha256_secret_hash",
        keyPrefix: "cg_12345678",
        scopes: ["utilities:read", "programs:read"],
        tier: "registered",
        appName: "My App",
        appUrl: null,
        useCase: "research",
        description: "Studying US utility service territories.",
        isActive: true,
        lastUsedAt: null,
        lastUsedEndpoint: null,
        expiresAt: null,
        createdAt: new Date("2027-01-01T00:00:00Z"),
      },
    ]);

    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", {
      scopes: ["utilities:read", "programs:read", "utilities:read"],
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(updateSet).toHaveBeenCalledWith({ scopes: ["utilities:read", "programs:read"] });
    expect(json.data.scopes).toEqual(["utilities:read", "programs:read"]);
    expect(json.data.keyHash).toBeUndefined();
  });

  it("allows updating name without scopes", async () => {
    updateReturning.mockResolvedValue([
      {
        id: "key_1",
        name: "Renamed Key",
        keyHash: "sha256_secret_hash",
        keyPrefix: "cg_12345678",
        scopes: ["*:read"],
        tier: "registered",
        appName: "My App",
        appUrl: null,
        useCase: "research",
        description: "Studying US utility service territories.",
        isActive: true,
        lastUsedAt: null,
        lastUsedEndpoint: null,
        expiresAt: null,
        createdAt: new Date("2027-01-01T00:00:00Z"),
      },
    ]);

    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", {
      name: "  Renamed Key  ",
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
    expect(res.status).toBe(200);
    expect(updateSet).toHaveBeenCalledWith({ name: "Renamed Key" });
  });

  it("returns 400 on malformed JSON body", async () => {
    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", "{not json");

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json.error.code).toBe("BAD_REQUEST");
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("rejects updating another user's key with 403", async () => {
    selectLimit.mockResolvedValue([
      {
        id: "key_other",
        userId: "user_someone_else",
        name: "Other Key",
        scopes: ["*:read"],
        isActive: true,
      },
    ]);

    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_other", {
      name: "Hijack",
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_other" }) });
    expect(res.status).toBe(403);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("rejects updating a revoked key with 400", async () => {
    selectLimit.mockResolvedValue([
      {
        id: "key_revoked",
        userId: OWNER.id,
        name: "Old Key",
        scopes: ["*:read"],
        isActive: false,
      },
    ]);

    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_revoked", {
      scopes: ["utilities:read"],
    });

    const res = await PATCH(req, { params: Promise.resolve({ id: "key_revoked" }) });
    expect(res.status).toBe(400);
    expect(updateSet).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/developer/keys", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireCurrentUser.mockResolvedValue(OWNER);
    txExecute.mockResolvedValue(undefined);
    txSelectWhere.mockReturnValue([]);
  });

  it("rejects privileged scopes like *:* and cache:revalidate with 400", async () => {
    for (const scopes of [["*:*"], ["cache:revalidate"], ["utilities:write"]]) {
      const req = makeJsonRequest("POST", "https://commongrid.info/api/v1/developer/keys", {
        app_name: "Test App",
        use_case: "research",
        description: "Studying US utility service territories.",
        scopes,
      });

      const res = await POST(req);
      const json = await res.json();

      expect(res.status).toBe(400);
      expect(json.error.code).toBe("VALIDATION_ERROR");
      expect(insertValues).not.toHaveBeenCalled();
      expect(pooledTransaction).not.toHaveBeenCalled();
    }
  });

  it("acquires a per-user advisory lock inside a pooled transaction and creates the key", async () => {
    insertReturning.mockResolvedValue([
      {
        id: "key_new",
        name: "Test App key",
        keyHash: "sha256_secret_hash",
        keyPrefix: "cg_abcdef12",
        scopes: ["*:read"],
        tier: "registered",
        appName: "Test App",
        appUrl: null,
        useCase: "research",
        description: "Studying US utility service territories.",
        isActive: true,
        lastUsedAt: null,
        lastUsedEndpoint: null,
        expiresAt: null,
        createdAt: new Date("2027-01-01T00:00:00Z"),
      },
    ]);

    const req = makeJsonRequest("POST", "https://commongrid.info/api/v1/developer/keys", {
      app_name: "Test App",
      use_case: "research",
      description: "Studying US utility service territories.",
    });

    const res = await POST(req);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(pooledTransaction).toHaveBeenCalledTimes(1);
    expect(txExecute).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ scopes: ["*:read"] }));
    expect(json.data.key).toMatch(/^cg_/);
    expect(json.data.keyHash).toBeUndefined();
  });

  it("rejects key creation with 403 inside the transaction when 10 active keys already exist", async () => {
    txSelectWhere.mockReturnValue(Array.from({ length: 10 }, (_, i) => ({ id: `k_${i}` })));

    const req = makeJsonRequest("POST", "https://commongrid.info/api/v1/developer/keys", {
      app_name: "Eleventh App",
      use_case: "research",
      description: "Attempting to exceed the active key limit.",
    });

    const res = await POST(req);
    const json = await res.json();

    expect(res.status).toBe(403);
    expect(json.error.code).toBe("FORBIDDEN");
    expect(txExecute).toHaveBeenCalledTimes(1);
    expect(insertValues).not.toHaveBeenCalled();
  });
});

describe("Banned / soft-deleted users blocked on /api/v1/developer/*", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireCurrentUser.mockResolvedValue(BANNED_OWNER);
  });

  it("blocks GET /api/v1/developer/keys with 403", async () => {
    const res = await GET_KEYS(makeJsonRequest("GET", "https://commongrid.info/api/v1/developer/keys"));
    expect(res.status).toBe(403);
    expect(selectWhere).not.toHaveBeenCalled();
  });

  it("blocks POST /api/v1/developer/keys with 403", async () => {
    const req = makeJsonRequest("POST", "https://commongrid.info/api/v1/developer/keys", {
      app_name: "Blocked App",
      use_case: "research",
      description: "Should never succeed for a banned account.",
    });
    const res = await POST(req);
    expect(res.status).toBe(403);
    expect(pooledTransaction).not.toHaveBeenCalled();
  });

  it("blocks PATCH /api/v1/developer/keys/[id] with 403", async () => {
    const req = makeJsonRequest("PATCH", "https://commongrid.info/api/v1/developer/keys/key_1", {
      name: "Should Fail",
    });
    const res = await PATCH(req, { params: Promise.resolve({ id: "key_1" }) });
    expect(res.status).toBe(403);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("blocks DELETE /api/v1/developer/keys/[id] with 403", async () => {
    const req = makeJsonRequest("DELETE", "https://commongrid.info/api/v1/developer/keys/key_1");
    const res = await DELETE(req, { params: Promise.resolve({ id: "key_1" }) });
    expect(res.status).toBe(403);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it("blocks GET /api/v1/developer/stats with 403", async () => {
    const res = await GET_STATS(makeJsonRequest("GET", "https://commongrid.info/api/v1/developer/stats"));
    expect(res.status).toBe(403);
    expect(selectWhere).not.toHaveBeenCalled();
  });

  it("blocks GET /api/v1/developer/usage with 403", async () => {
    const res = await GET_USAGE(makeJsonRequest("GET", "https://commongrid.info/api/v1/developer/usage"));
    expect(res.status).toBe(403);
    expect(selectWhere).not.toHaveBeenCalled();
  });
});

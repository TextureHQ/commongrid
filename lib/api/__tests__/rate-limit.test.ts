import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RateLimitResult } from "../rate-limit";
import {
  BURST_LIMITS,
  checkRateLimit,
  rateLimitHeaders,
  rateLimitIdentifier,
  rateLimitResponse,
  resetRateLimitersForTests,
  resolveTier,
  TIER_LIMITS,
} from "../rate-limit";

describe("resolveTier", () => {
  it("returns 'anonymous' for unauthenticated read requests", () => {
    expect(resolveTier({ isAuthenticated: false, isWrite: false, isBulk: false })).toBe("anonymous");
  });

  it("returns 'registered' for authenticated read requests", () => {
    expect(resolveTier({ isAuthenticated: true, isWrite: false, isBulk: false })).toBe("registered");
  });

  it("returns 'bulk' for authenticated bulk requests with bulk tier key", () => {
    expect(resolveTier({ isAuthenticated: true, isWrite: false, isBulk: true, keyTier: "bulk" })).toBe("bulk");
  });

  it("returns 'registered' for authenticated bulk requests without bulk tier key", () => {
    expect(resolveTier({ isAuthenticated: true, isWrite: false, isBulk: true, keyTier: "registered" })).toBe(
      "registered"
    );
  });

  it("returns 'write' for any write request", () => {
    expect(resolveTier({ isAuthenticated: true, isWrite: true, isBulk: false })).toBe("write");
    expect(resolveTier({ isAuthenticated: false, isWrite: true, isBulk: false })).toBe("write");
  });

  it("returns 'bulk' for authenticated read with bulk key tier (no isBulk flag)", () => {
    expect(resolveTier({ isAuthenticated: true, isWrite: false, isBulk: false, keyTier: "bulk" })).toBe("bulk");
  });
});

describe("rateLimitIdentifier", () => {
  it("buckets user-owned keys by userId so multiple keys share one tier budget", () => {
    const keyA = rateLimitIdentifier({
      isAuthenticated: true,
      apiKeyId: "key_1",
      userId: "user_42",
      ip: "1.2.3.4",
    });
    const keyB = rateLimitIdentifier({
      isAuthenticated: true,
      apiKeyId: "key_2",
      userId: "user_42",
      ip: "5.6.7.8",
    });
    expect(keyA).toBe("auth:user:user_42");
    expect(keyB).toBe("auth:user:user_42");
  });

  it("buckets server-provisioned keys (without userId) by api key id", () => {
    expect(rateLimitIdentifier({ isAuthenticated: true, apiKeyId: "key_abc", userId: null, ip: "1.2.3.4" })).toBe(
      "auth:key:key_abc"
    );
    expect(rateLimitIdentifier({ isAuthenticated: true, apiKeyId: "key_abc", ip: "1.2.3.4" })).toBe("auth:key:key_abc");
  });

  it("buckets anonymous callers by IP (never elevates without a userId or keyId)", () => {
    expect(rateLimitIdentifier({ isAuthenticated: false, apiKeyId: null, ip: "1.2.3.4" })).toBe("ip:1.2.3.4");
    expect(rateLimitIdentifier({ isAuthenticated: true, apiKeyId: null, userId: null, ip: "1.2.3.4" })).toBe(
      "ip:1.2.3.4"
    );
  });
});

describe("rateLimitHeaders", () => {
  it("includes X-RateLimit-Tier header", () => {
    const result: RateLimitResult = {
      success: true,
      remaining: 50,
      reset: 1713400000,
      limit: 60,
      tier: "anonymous",
    };
    const headers = rateLimitHeaders(result);
    expect(headers["X-RateLimit-Tier"]).toBe("anonymous");
    expect(headers["X-RateLimit-Limit"]).toBe("60");
    expect(headers["X-RateLimit-Remaining"]).toBe("50");
  });

  it("adds registration nudge when anonymous user is at 80%+ of hourly budget", () => {
    const result: RateLimitResult = {
      success: true,
      remaining: 10, // 50 used out of 60 = 83%
      reset: 1713400000,
      limit: 60,
      tier: "anonymous",
    };
    const headers = rateLimitHeaders(result);
    expect(headers["X-CommonGrid-Register"]).toBeDefined();
    expect(headers["X-CommonGrid-Register"]).toContain("5,000 req/hr");
  });

  it("does NOT add nudge when anonymous user is below 80%", () => {
    const result: RateLimitResult = {
      success: true,
      remaining: 40, // 20 used out of 60 = 33%
      reset: 1713400000,
      limit: 60,
      tier: "anonymous",
    };
    const headers = rateLimitHeaders(result);
    expect(headers["X-CommonGrid-Register"]).toBeUndefined();
  });

  it("does NOT add nudge for registered tier", () => {
    const result: RateLimitResult = {
      success: true,
      remaining: 100,
      reset: 1713400000,
      limit: 5000,
      tier: "registered",
    };
    const headers = rateLimitHeaders(result);
    expect(headers["X-CommonGrid-Register"]).toBeUndefined();
  });

  it("does NOT add nudge on anonymous 429 responses", () => {
    const result: RateLimitResult = {
      success: false,
      remaining: 0,
      reset: 1713400000,
      limit: TIER_LIMITS.anonymous.limit,
      tier: "anonymous",
    };
    const headers = rateLimitHeaders(result);
    expect(headers["X-CommonGrid-Register"]).toBeUndefined();
  });
});

describe("rateLimitResponse", () => {
  it("returns a 429 response with PRD-aligned body and Retry-After", async () => {
    const result: RateLimitResult = {
      success: false,
      remaining: 0,
      reset: Math.floor(Date.now() / 1000) + 60,
      limit: 60,
      tier: "anonymous",
    };
    const response = rateLimitResponse(result, "req_test123");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeTruthy();
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(response.headers.get("X-RateLimit-Limit")).toBe("60");
    expect(response.headers.get("X-RateLimit-Remaining")).toBe("0");
    expect(response.headers.get("X-RateLimit-Tier")).toBe("anonymous");
    expect(response.headers.get("X-RateLimit-Reset")).toBeTruthy();
    expect(response.headers.get("X-RateLimit-Limit")).not.toBe("999");

    const body = await response.json();
    expect(body.error.code).toBe("RATE_LIMITED");
    expect(body.error.currentTier).toBe("anonymous");
    expect(body.error.currentLimit).toBe(60);
    expect(body.error.docs).toBe("https://commongrid.info/docs/api/rate-limits");
    expect(body.error.retryAfter).toBeGreaterThan(0);
    expect(body.error.upgrade).toBeDefined();
  });

  it("does not include upgrade message for registered tier", async () => {
    const result: RateLimitResult = {
      success: false,
      remaining: 0,
      reset: Math.floor(Date.now() / 1000) + 60,
      limit: 5000,
      tier: "registered",
    };
    const response = rateLimitResponse(result, "req_test456");
    const body = await response.json();
    expect(body.error.upgrade).toBeUndefined();
    expect(body.error.currentTier).toBe("registered");
  });
});

describe("checkRateLimit enforcement (in-process fallback)", () => {
  beforeEach(() => {
    // Force memory path — clear any Upstash env that might be present.
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    resetRateLimitersForTests();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    resetRateLimitersForTests();
  });

  it("keeps browser and anonymous budgets separate on the same IP", async () => {
    for (let i = 0; i < 60; i++) await checkRateLimit("ip:shared-browser", false, false, false);
    expect((await checkRateLimit("ip:shared-browser", false, false, false)).success).toBe(false);
    const browser = await checkRateLimit("ip:shared-browser", false, false, false, undefined, true);
    expect(browser).toMatchObject({ success: true, tier: "browser", limit: 5000, remaining: 4999 });
    expect((await checkRateLimit("ip:shared-browser", false, false, false)).success).toBe(false);
  });

  it("bounds even forged browser hints by the per-IP burst limit", async () => {
    vi.useFakeTimers();
    for (let i = 0; i < BURST_LIMITS.browser.limit; i++) {
      expect((await checkRateLimit("ip:browser-burst", false, false, false, undefined, true)).success).toBe(true);
    }
    const blocked = await checkRateLimit("ip:browser-burst", false, false, false, undefined, true);
    expect(blocked).toMatchObject({ success: false, tier: "browser", limit: 120 });
    expect(rateLimitResponse(blocked, "browser-test").status).toBe(429);
    vi.advanceTimersByTime(60_001);
    expect((await checkRateLimit("ip:browser-burst", false, false, false, undefined, true)).success).toBe(true);
  });

  it("also enforces the browser hourly ceiling below the burst rate", async () => {
    vi.useFakeTimers();
    for (let i = 0; i < TIER_LIMITS.browser.limit; i++) {
      expect((await checkRateLimit("ip:browser-hour", false, false, false, undefined, true)).success).toBe(true);
      vi.advanceTimersByTime(600);
    }
    expect(await checkRateLimit("ip:browser-hour", false, false, false, undefined, true)).toMatchObject({
      success: false,
      tier: "browser",
      limit: 5000,
    });
  });

  it("browser hints never override write, keyed or bulk-request tiers", async () => {
    expect((await checkRateLimit("ip:b", false, true, false, undefined, true)).tier).toBe("write");
    expect((await checkRateLimit("auth:user:b", true, false, false, "registered", true)).tier).toBe("registered");
    expect((await checkRateLimit("auth:user:c", true, false, true, "bulk", true)).tier).toBe("bulk");
    expect((await checkRateLimit("ip:b", false, false, true, undefined, true)).tier).toBe("anonymous");
  });

  it("never returns placeholder 999 limits", async () => {
    const result = await checkRateLimit("ip:10.0.0.1", false, false, false);
    expect(result.limit).toBe(TIER_LIMITS.anonymous.limit);
    expect(result.remaining).toBeLessThan(TIER_LIMITS.anonymous.limit);
    expect(result.limit).not.toBe(999);
    expect(result.remaining).not.toBe(999);
    expect(result.tier).toBe("anonymous");
  });

  it("returns registered hourly budget for authenticated callers", async () => {
    const result = await checkRateLimit("auth:user:user_1", true, false, false, "registered");
    expect(result.success).toBe(true);
    expect(result.tier).toBe("registered");
    expect(result.limit).toBe(TIER_LIMITS.registered.limit);
  });

  it("shares one registered burst budget across multiple keys belonging to the same user", async () => {
    const idKey1 = rateLimitIdentifier({ isAuthenticated: true, apiKeyId: "k1", userId: "u_shared", ip: "1.1.1.1" });
    const idKey2 = rateLimitIdentifier({ isAuthenticated: true, apiKeyId: "k2", userId: "u_shared", ip: "2.2.2.2" });

    for (let i = 0; i < BURST_LIMITS.registered.limit; i++) {
      const id = i % 2 === 0 ? idKey1 : idKey2;
      const ok = await checkRateLimit(id, true, false, false, "registered");
      expect(ok.success).toBe(true);
    }

    const blocked = await checkRateLimit(idKey2, true, false, false, "registered");
    expect(blocked.success).toBe(false);
    expect(blocked.limit).toBe(BURST_LIMITS.registered.limit);
  });

  it("anonymous has no burst — rapid fire reaches the hourly ceiling", async () => {
    const id = "ip:no-burst-anon";
    for (let i = 0; i < TIER_LIMITS.anonymous.limit; i++) {
      const ok = await checkRateLimit(id, false, false, false);
      expect(ok.success).toBe(true);
      expect(ok.limit).toBe(TIER_LIMITS.anonymous.limit);
    }

    const blocked = await checkRateLimit(id, false, false, false);
    expect(blocked.success).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.limit).toBe(TIER_LIMITS.anonymous.limit);
    expect(blocked.tier).toBe("anonymous");

    const response = rateLimitResponse(blocked, "req_anon_hourly");
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(3000);
  });

  it("trips anonymous hourly budget (60/hr)", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    const id = "ip:hourly-test";
    for (let i = 0; i < TIER_LIMITS.anonymous.limit; i++) {
      const ok = await checkRateLimit(id, false, false, false);
      expect(ok.success).toBe(true);
      expect(ok.limit).toBe(TIER_LIMITS.anonymous.limit);
      vi.advanceTimersByTime(2_000);
    }

    const blocked = await checkRateLimit(id, false, false, false);
    expect(blocked.success).toBe(false);
    expect(blocked.limit).toBe(TIER_LIMITS.anonymous.limit);
    expect(blocked.tier).toBe("anonymous");

    const response = rateLimitResponse(blocked, "req_hourly");
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("isolates counters: auth user bucket ≠ IP bucket", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));

    // Exhaust anonymous IP budget.
    for (let i = 0; i < TIER_LIMITS.anonymous.limit; i++) {
      await checkRateLimit("ip:shared", false, false, false);
      vi.advanceTimersByTime(6_000);
    }
    const anonBlocked = await checkRateLimit("ip:shared", false, false, false);
    expect(anonBlocked.success).toBe(false);

    // Same wall clock, different identity → registered still allowed.
    const registered = await checkRateLimit("auth:user:user_ok", true, false, false, "registered");
    expect(registered.success).toBe(true);
    expect(registered.tier).toBe("registered");
    expect(registered.limit).toBe(TIER_LIMITS.registered.limit);
  });

  it("isolates counters across distinct users", async () => {
    const a = await checkRateLimit("auth:user:user_a", true, false, false, "registered");
    const b = await checkRateLimit("auth:user:user_b", true, false, false, "registered");
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
    // Each user has their own remaining count (independent buckets).
    expect(a.remaining).toBe(TIER_LIMITS.registered.limit - 1);
    expect(b.remaining).toBe(TIER_LIMITS.registered.limit - 1);
  });

  it("trips registered burst (100/min) before the hourly ceiling", async () => {
    const id = "auth:user:user_reg_burst";
    for (let i = 0; i < BURST_LIMITS.registered.limit; i++) {
      const ok = await checkRateLimit(id, true, false, false, "registered");
      expect(ok.success).toBe(true);
    }

    const blocked = await checkRateLimit(id, true, false, false, "registered");
    expect(blocked.success).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.limit).toBe(BURST_LIMITS.registered.limit);
    expect(blocked.tier).toBe("registered");

    const response = rateLimitResponse(blocked, "req_reg_burst");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeDefined();
  });

  it("returns bulk hourly budget for bulk-tier keys", async () => {
    const result = await checkRateLimit("auth:key:key_bulk", true, false, false, "bulk");
    expect(result.success).toBe(true);
    expect(result.tier).toBe("bulk");
    expect(result.limit).toBe(TIER_LIMITS.bulk.limit);
    expect(result.remaining).toBe(TIER_LIMITS.bulk.limit - 1);
  });

  it("trips bulk burst (500/min) with Retry-After — binding limit for bulk keys", async () => {
    // Burst 500/min caps sustained throughput at ~30k/hr, below the 50k hourly
    // budget, so bulk enforcement is exercised via burst (hourly cannot trip
    // while burst is respected).
    const id = "auth:key:key_bulk_burst";
    for (let i = 0; i < BURST_LIMITS.bulk.limit; i++) {
      const ok = await checkRateLimit(id, true, false, false, "bulk");
      expect(ok.success).toBe(true);
    }

    const blocked = await checkRateLimit(id, true, false, false, "bulk");
    expect(blocked.success).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.limit).toBe(BURST_LIMITS.bulk.limit);
    expect(blocked.tier).toBe("bulk");

    const response = rateLimitResponse(blocked, "req_bulk_burst");
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBeDefined();
  });

  it("keeps bulk and registered key buckets independent", async () => {
    const bulk = await checkRateLimit("auth:key:key_bulk_iso", true, false, false, "bulk");
    const registered = await checkRateLimit("auth:user:user_reg_iso", true, false, false, "registered");
    expect(bulk.success).toBe(true);
    expect(registered.success).toBe(true);
    expect(bulk.limit).toBe(TIER_LIMITS.bulk.limit);
    expect(registered.limit).toBe(TIER_LIMITS.registered.limit);
    expect(bulk.remaining).toBe(TIER_LIMITS.bulk.limit - 1);
    expect(registered.remaining).toBe(TIER_LIMITS.registered.limit - 1);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isCronAuthorized, verifyCronAuth } from "../cron-auth";

const withCronMonitor = vi.fn(async (_opts: unknown, job: () => Promise<Response>) => job());
const flushTelemetry = vi.fn();
const reportError = vi.fn();

vi.mock("@/lib/observability", () => ({
  withCronMonitor: (...args: unknown[]) => withCronMonitor(...(args as [unknown, () => Promise<Response>])),
  flushTelemetry: (...args: unknown[]) => flushTelemetry(...args),
  reportError: (...args: unknown[]) => reportError(...args),
}));

vi.mock("@/lib/knock/client", () => ({
  isKnockConfigured: () => false,
  getKnockClient: vi.fn(),
}));

import { GET as getKeepAlive } from "@/app/api/cron/keep-alive/route";
import { GET as getKnockReconcile } from "@/app/api/cron/knock-user-reconcile/route";
import { GET as getNotificationRetry } from "@/app/api/cron/notification-retry/route";
import { GET as getSyncSubstations } from "@/app/api/cron/sync-substations/route";

function cronRequest(path: string, authHeader?: string): Request {
  const headers = new Headers();
  if (authHeader !== undefined) {
    headers.set("Authorization", authHeader);
  }
  return new Request(`https://commongrid.info${path}`, { headers });
}

describe("isCronAuthorized / verifyCronAuth", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails closed when CRON_SECRET is unset or blank", () => {
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer anything"), undefined)).toBe(false);
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer "), "")).toBe(false);
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer   "), "   ")).toBe(false);
  });

  it("rejects missing Authorization header", () => {
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive"), "super-secret-token")).toBe(false);
  });

  it("rejects non-Bearer schemes and raw tokens", () => {
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "Basic super-secret-token"), "super-secret-token")
    ).toBe(false);
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive", "super-secret-token"), "super-secret-token")).toBe(
      false
    );
  });

  it("rejects trailing characters after the real secret (no prefix matching)", () => {
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer super-secret-token-extra"), "super-secret-token")
    ).toBe(false);
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer super-secret-token garbage"), "super-secret-token")
    ).toBe(false);
  });

  it("rejects wrong secrets of equal or different length", () => {
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer super-secret-tokeX"), "super-secret-token")
    ).toBe(false);
    expect(isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer short"), "super-secret-token")).toBe(false);
  });

  it("accepts exact Bearer token (case-insensitive scheme)", () => {
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "Bearer super-secret-token"), "super-secret-token")
    ).toBe(true);
    expect(
      isCronAuthorized(cronRequest("/api/cron/keep-alive", "bearer super-secret-token"), "super-secret-token")
    ).toBe(true);
  });

  it("verifyCronAuth returns 401 response when unauthorized and null when authorized", async () => {
    vi.stubEnv("CRON_SECRET", "prod-cron-secret");

    const denied = verifyCronAuth(cronRequest("/api/cron/keep-alive"));
    expect(denied).not.toBeNull();
    expect(denied?.status).toBe(401);
    await expect(denied?.json()).resolves.toEqual({ status: "error", error: "Unauthorized" });

    const allowed = verifyCronAuth(cronRequest("/api/cron/keep-alive", "Bearer prod-cron-secret"));
    expect(allowed).toBeNull();
  });
});

describe("All /api/cron/* routes require valid CRON_SECRET before entering withCronMonitor", () => {
  const routes = [
    { name: "keep-alive", path: "/api/cron/keep-alive", handler: getKeepAlive },
    { name: "notification-retry", path: "/api/cron/notification-retry", handler: getNotificationRetry },
    { name: "knock-user-reconcile", path: "/api/cron/knock-user-reconcile", handler: getKnockReconcile },
    { name: "sync-substations", path: "/api/cron/sync-substations", handler: getSyncSubstations },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret-value");
    vi.stubEnv("DATABASE_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(routes)(
    "$name rejects unauthenticated requests with 401 and skips withCronMonitor",
    async ({ path, handler }) => {
      const res = await handler(cronRequest(path));
      expect(res.status).toBe(401);
      expect(withCronMonitor).not.toHaveBeenCalled();
    }
  );

  it.each(routes)(
    "$name rejects prefix+trailing garbage with 401 and skips withCronMonitor",
    async ({ path, handler }) => {
      const res = await handler(cronRequest(path, "Bearer cron-secret-value-trailing"));
      expect(res.status).toBe(401);
      expect(withCronMonitor).not.toHaveBeenCalled();
    }
  );

  it.each(routes)("$name fails closed with 401 when CRON_SECRET is unset", async ({ path, handler }) => {
    vi.stubEnv("CRON_SECRET", "");
    const res = await handler(cronRequest(path, "Bearer anything"));
    expect(res.status).toBe(401);
    expect(withCronMonitor).not.toHaveBeenCalled();
  });

  it.each(routes.slice(0, 3))(
    "$name enters withCronMonitor when valid Bearer CRON_SECRET is provided",
    async ({ path, handler }) => {
      const res = await handler(cronRequest(path, "Bearer cron-secret-value"));
      expect(res.status).toBe(200);
      expect(withCronMonitor).toHaveBeenCalledTimes(1);
    }
  );

  it("sync-substations enters withCronMonitor when valid Bearer CRON_SECRET is provided", async () => {
    const res = await getSyncSubstations(cronRequest("/api/cron/sync-substations", "Bearer cron-secret-value"));
    // DATABASE_URL is stubbed empty so it cleanly hits the 503 catch after passing auth.
    expect(res.status).toBe(503);
    expect(withCronMonitor).toHaveBeenCalledTimes(1);
  });
});

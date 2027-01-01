/**
 * Authentication helper for scheduled `/api/cron/*` endpoints.
 *
 * Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET`
 * is configured in the project environment. We verify the token with
 * constant-time SHA-256 comparison so both mismatched content and mismatched
 * lengths fail closed without timing leaks or prefix-matching bugs.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { parseBearerToken } from "./auth";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Returns true if the request carries an exact Bearer token matching
 * `expectedSecret` (defaults to `process.env.CRON_SECRET`).
 *
 * Always fails closed when `CRON_SECRET` is unset or blank.
 */
export function isCronAuthorized(
  request: Request,
  expectedSecret: string | undefined = process.env.CRON_SECRET
): boolean {
  if (!expectedSecret || expectedSecret.trim().length === 0) {
    return false;
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader) {
    return false;
  }

  const token = parseBearerToken(authHeader);
  if (!token) {
    return false;
  }

  return timingSafeEqual(sha256(token), sha256(expectedSecret));
}

/**
 * Verify cron endpoint authentication. Returns a `401` JSON response when
 * unauthorized, or `null` when authorized.
 *
 * Call this before entering `withCronMonitor` so unauthenticated external
 * requests do not emit Sentry cron check-ins.
 */
export function verifyCronAuth(request: Request): Response | null {
  if (isCronAuthorized(request)) {
    return null;
  }

  return Response.json({ status: "error", error: "Unauthorized" }, { status: 401 });
}

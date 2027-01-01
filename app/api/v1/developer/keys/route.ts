/**
 * GET  /api/v1/developer/keys — List current user's API keys
 * POST /api/v1/developer/keys — Create a new API key
 *
 * Both endpoints require Clerk authentication.
 *
 * See LDR-63: Enhanced API keys — CRUD endpoints for developer API key management
 */

import { randomUUID } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { hashApiKey, isUserBanned } from "@/lib/api/auth";
import { corsHeaders } from "@/lib/api/cors";
import { validateDeveloperScopes } from "@/lib/api/developer-scopes";
import { ApiError } from "@/lib/api/errors";
import { generateRequestId, withErrorHandling, withRequestId, withTiming } from "@/lib/api/middleware";
import { jsonResponse } from "@/lib/api/response";
import type { RouteContext } from "@/lib/api/types";
import { requireCurrentUser } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { getPooledDb } from "@/lib/db/client-pooled";
import { type ApiKeySelect, apiKeys } from "@/lib/db/schema/api-keys";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_ACTIVE_KEYS_PER_USER = 10;

const VALID_USE_CASES = [
  "research",
  "commercial",
  "nonprofit",
  "government",
  "education",
  "personal",
  "other",
] as const;

function toPublicApiKey(row: ApiKeySelect) {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes: row.scopes,
    tier: row.tier,
    appName: row.appName,
    appUrl: row.appUrl,
    useCase: row.useCase,
    description: row.description,
    isActive: row.isActive,
    lastUsedAt: row.lastUsedAt,
    lastUsedEndpoint: row.lastUsedEndpoint,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// GET /api/v1/developer/keys — List user's API keys
// ---------------------------------------------------------------------------

async function handleGet(_req: Request, ctx: RouteContext) {
  const user = await requireCurrentUser();
  if (isUserBanned(user)) {
    throw new ApiError("FORBIDDEN", "Your account is currently suspended and cannot manage API keys.");
  }

  const db = getDb();

  const keys = await db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      scopes: apiKeys.scopes,
      tier: apiKeys.tier,
      appName: apiKeys.appName,
      appUrl: apiKeys.appUrl,
      useCase: apiKeys.useCase,
      description: apiKeys.description,
      isActive: apiKeys.isActive,
      lastUsedAt: apiKeys.lastUsedAt,
      lastUsedEndpoint: apiKeys.lastUsedEndpoint,
      expiresAt: apiKeys.expiresAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .where(eq(apiKeys.userId, user.id))
    .orderBy(desc(apiKeys.createdAt));

  return jsonResponse({ data: keys }, 200, { ...corsHeaders(), "X-Request-Id": ctx.requestId });
}

// ---------------------------------------------------------------------------
// POST /api/v1/developer/keys — Create a new API key
// ---------------------------------------------------------------------------

async function handlePost(req: Request, ctx: RouteContext) {
  const user = await requireCurrentUser();
  if (isUserBanned(user)) {
    throw new ApiError("FORBIDDEN", "Your account is currently suspended and cannot manage API keys.");
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new ApiError("BAD_REQUEST", "Request body must be a JSON object.");
    }
    body = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("BAD_REQUEST", "Request body must be valid JSON.");
  }

  const { name, app_name, app_url, use_case, description, scopes: requestedScopes, expires_in_days } = body;

  // --- Validation ---

  if (!app_name || typeof app_name !== "string" || app_name.trim().length === 0) {
    throw new ApiError("VALIDATION_ERROR", "app_name is required.", { field: "app_name" });
  }

  if (typeof use_case !== "string" || !VALID_USE_CASES.includes(use_case as (typeof VALID_USE_CASES)[number])) {
    throw new ApiError("VALIDATION_ERROR", `use_case must be one of: ${VALID_USE_CASES.join(", ")}`, {
      field: "use_case",
    });
  }

  if (!description || typeof description !== "string" || description.trim().length < 10) {
    throw new ApiError("VALIDATION_ERROR", "description is required and must be at least 10 characters.", {
      field: "description",
    });
  }

  // Validate scopes against the read-only self-service allowlist
  const scopes = validateDeveloperScopes(requestedScopes ?? ["*:read"]);

  // --- Generate key ---

  const rawKey = `cg_${randomUUID()}`;
  const keyHash = hashApiKey(rawKey);
  const keyPrefix = rawKey.slice(0, 11); // "cg_" + first 8 UUID chars

  const keyName = typeof name === "string" ? name : `${app_name.trim()} key`;

  let expiresAt: Date | null = null;
  if (typeof expires_in_days === "number" && Number.isFinite(expires_in_days) && expires_in_days > 0) {
    expiresAt = new Date(Date.now() + expires_in_days * 24 * 60 * 60 * 1000);
  }

  // Enforce the per-user active key cap atomically inside a pooled transaction
  // serialized by a per-user advisory lock so concurrent POSTs cannot race
  // past MAX_ACTIVE_KEYS_PER_USER.
  const pooledDb = getPooledDb();
  const created = await pooledDb.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('developer-keys'), hashtext(${user.id}))`);

    const activeKeys = await tx
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(eq(apiKeys.userId, user.id), eq(apiKeys.isActive, true)));

    if (activeKeys.length >= MAX_ACTIVE_KEYS_PER_USER) {
      throw new ApiError(
        "FORBIDDEN",
        `Maximum of ${MAX_ACTIVE_KEYS_PER_USER} active API keys per user. Revoke an existing key first.`
      );
    }

    const [row] = await tx
      .insert(apiKeys)
      .values({
        name: keyName,
        keyHash,
        keyPrefix,
        scopes,
        createdBy: user.id,
        userId: user.id,
        tier: "registered",
        appName: app_name.trim(),
        appUrl: typeof app_url === "string" ? app_url.trim() || null : null,
        useCase: use_case,
        description: description.trim(),
        expiresAt,
      })
      .returning();

    return row;
  });

  return jsonResponse(
    {
      data: {
        ...toPublicApiKey(created),
        // The full key is returned ONCE at creation time — never stored or returned again
        key: rawKey,
      },
      _warning: "Store this API key securely. It will not be shown again.",
    },
    201,
    { ...corsHeaders(), "X-Request-Id": ctx.requestId }
  );
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

const getHandler = withRequestId(withErrorHandling(withTiming(handleGet)));
const postHandler = withRequestId(withErrorHandling(withTiming(handlePost)));

export async function GET(req: NextRequest) {
  return getHandler(req, { requestId: generateRequestId() });
}

export async function POST(req: NextRequest) {
  return postHandler(req, { requestId: generateRequestId() });
}

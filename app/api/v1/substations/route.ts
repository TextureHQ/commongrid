/**
 * GET /api/v1/substations
 *
 * List substations with filtering, sorting, cursor pagination, and sparse
 * field projection. Mirrors the pattern used for power-plants.
 */

import { z } from "zod";

import {
  ApiError,
  type CursorV1,
  decodeCursor,
  encodeCursor,
  jsonResponse,
  paginatedResponse,
  withApiMiddleware,
} from "@/lib/api";
import { stripInternal } from "@/lib/api/public-response";
import { countSubstations, loadSubstations } from "@/lib/data/substations-api";
import { cursorFor } from "@/lib/db/keyset";
import type { SubstationRecord } from "@/types/substations";

// ---------------------------------------------------------------------------
// Validation schema
// ---------------------------------------------------------------------------

const querySchema = z.object({
  state: z.string().optional(),
  substationType: z.enum(["transmission", "distribution", "hybrid", "unknown"]).optional(),
  status: z.enum(["in_service", "out_of_service", "planned", "retired", "unknown"]).optional(),
  source: z.enum(["eia", "osm", "manual", "hybrid"]).optional(),
  ownerUtilityId: z.string().optional(),
  minMaxVoltageKv: z.coerce.number().int().min(0).optional(),
  search: z.string().min(2).max(200).optional(),
  fields: z.string().optional(),
  sort: z.enum(["name", "state", "maxVoltageKv"]).default("name"),
  order: z.enum(["asc", "desc"]).default("asc"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

function tryEncodeCursor(data: CursorV1): string | null {
  try {
    return encodeCursor(data);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Field projection
// ---------------------------------------------------------------------------

const ALL_FIELDS = new Set<string>([
  "id",
  "slug",
  "name",
  "ownerName",
  "state",
  "county",
  "latitude",
  "longitude",
  "minVoltageKv",
  "maxVoltageKv",
  "voltageBand",
  "substationType",
  "status",
  "source",
  "sourceUrl",
  "eiaId",
  "osmId",
  "hifldLegacyId",
]);

function projectFields(row: SubstationRecord, fields: string[]): Partial<SubstationRecord> {
  const out: Partial<SubstationRecord> = {};
  for (const field of fields) {
    if (ALL_FIELDS.has(field)) {
      (out as Record<string, unknown>)[field] = (row as unknown as Record<string, unknown>)[field];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

async function handler(req: Request): Promise<Response> {
  const { searchParams } = new URL(req.url);

  const parsed = querySchema.safeParse(Object.fromEntries(searchParams));
  if (!parsed.success) {
    throw new ApiError("VALIDATION_ERROR", "Invalid query parameters", {
      issues: parsed.error.issues,
    });
  }

  const {
    state,
    substationType,
    status,
    source,
    ownerUtilityId,
    minMaxVoltageKv,
    search,
    fields,
    sort,
    order,
    limit,
    cursor: rawCursor,
  } = parsed.data;

  let cursor: CursorV1 | null = null;
  if (rawCursor) cursor = decodeCursor(rawCursor);

  const filters = {
    state,
    substationType,
    status,
    source,
    ownerUtilityId,
    minMaxVoltageKv,
    search,
  };

  // Keyset pagination in SQL: every page reads at most `limit + 1` rows (CG-382).
  const [results, count] = await Promise.all([
    loadSubstations({ filters, sort, order, limit: limit + 1, cursor }),
    countSubstations(filters),
  ]);

  const hasMore = results.length > limit;
  const items = hasMore ? results.slice(0, limit) : results;

  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    nextCursor = tryEncodeCursor(cursorFor(last, sort, "name"));
  }

  const requestedFields = fields
    ? fields
        .split(",")
        .map((f) => f.trim())
        .filter((f) => ALL_FIELDS.has(f))
    : null;

  const data = requestedFields ? items.map((r) => projectFields(r, requestedFields)) : items;

  const envelope = paginatedResponse(stripInternal(data), count, nextCursor, limit);

  return jsonResponse(envelope, 200, {
    "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    "Cache-Tag": "substations",
    "Vercel-Cache-Tag": "substations",
  });
}

export async function GET(req: Request): Promise<Response> {
  return withApiMiddleware(handler)(req, {
    requestId: "",
  });
}

/**
 * GET /api/v1/power-plants
 *
 * List power plants with filtering, sorting, cursor pagination, and sparse
 * field projection.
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
import { countPowerPlants, loadPowerPlants } from "@/lib/data/power-plants-api";
import { cursorFor } from "@/lib/db/keyset";
import type { PowerPlant } from "@/types/entities";

// ---------------------------------------------------------------------------
// Validation schema
// ---------------------------------------------------------------------------

const querySchema = z.object({
  state: z.string().optional(),
  fuelCategory: z.string().optional(),
  status: z.string().optional(),
  utilityId: z.string().optional(),
  baId: z.string().optional(),
  search: z.string().min(2).max(200).optional(),
  fields: z.string().optional(),
  sort: z.enum(["name", "totalCapacityMw", "state"]).default("name"),
  order: z.enum(["asc", "desc"]).default("asc"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Cursor helpers
// ---------------------------------------------------------------------------

/** Encode cursor, returning null if CURSOR_SECRET is not set (dev degraded mode). */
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
  "version",
  "plantCode",
  "utilityId",
  "utilityName",
  "balancingAuthorityId",
  "baCode",
  "state",
  "county",
  "latitude",
  "longitude",
  "nercRegion",
  "sector",
  "primaryFuel",
  "fuelCategory",
  "technologies",
  "energySources",
  "totalCapacityMw",
  "generatorCount",
  "operatingYear",
  "gridVoltageKv",
  "status",
  "proposedCapacityMw",
  "proposedOnlineYear",
]);

function projectFields(plant: PowerPlant, fields: string[]): Partial<PowerPlant> {
  const result: Partial<PowerPlant> = {};
  for (const field of fields) {
    if (ALL_FIELDS.has(field)) {
      (result as Record<string, unknown>)[field] = (plant as unknown as Record<string, unknown>)[field];
    }
  }
  return result;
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
    fuelCategory,
    status,
    utilityId,
    baId,
    search,
    fields,
    sort,
    order,
    limit,
    cursor: rawCursor,
  } = parsed.data;

  // Decode cursor if provided
  let cursor: CursorV1 | null = null;
  if (rawCursor) {
    cursor = decodeCursor(rawCursor);
  }

  const filters = { state, fuelCategory, status, utilityId, baId, search };

  // Keyset pagination in SQL: every page reads at most `limit + 1` rows (CG-382).
  const [results, count] = await Promise.all([
    loadPowerPlants({ filters, sort, order, limit: limit + 1, cursor }),
    countPowerPlants(filters),
  ]);

  const hasMore = results.length > limit;
  const items = hasMore ? results.slice(0, limit) : results;

  // Encode next cursor from last item on this page
  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    nextCursor = tryEncodeCursor(cursorFor(last, sort, "name"));
  }

  // Field projection
  const requestedFields = fields
    ? fields
        .split(",")
        .map((f) => f.trim())
        .filter((f) => ALL_FIELDS.has(f))
    : null;

  const data = requestedFields ? items.map((p) => projectFields(p, requestedFields)) : items;

  const envelope = paginatedResponse(stripInternal(data), count, nextCursor, limit);

  return jsonResponse(envelope, 200, {
    "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    "Cache-Tag": "power-plants",
    "Vercel-Cache-Tag": "power-plants",
  });
}

export async function GET(req: Request): Promise<Response> {
  return withApiMiddleware(handler)(req, {
    requestId: "",
  });
}

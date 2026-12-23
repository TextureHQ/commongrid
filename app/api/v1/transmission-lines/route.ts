/**
 * GET /api/v1/transmission-lines
 *
 * List transmission lines with filtering, sorting, cursor pagination, and sparse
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
import { countTransmissionLines, loadTransmissionLines } from "@/lib/data/transmission-lines";
import { cursorFor } from "@/lib/db/keyset";
import type { TransmissionLine } from "@/types/transmission-lines";

// ---------------------------------------------------------------------------
// Validation schema
// ---------------------------------------------------------------------------

const querySchema = z.object({
  voltageClass: z.string().optional(),
  owner: z.string().optional(),
  status: z.string().optional(),
  search: z.string().min(2).max(200).optional(),
  fields: z.string().optional(),
  sort: z.enum(["owner", "voltageClass", "lengthMiles"]).default("owner"),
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
  "objectId",
  "id",
  "type",
  "status",
  "owner",
  "voltage",
  "voltClass",
  "voltageClass",
  "sub1",
  "sub2",
  "lengthMiles",
  "naicsCode",
  "source",
]);

function projectFields(line: TransmissionLine, fields: string[]): Partial<TransmissionLine> {
  const result: Partial<TransmissionLine> = {};
  for (const field of fields) {
    if (ALL_FIELDS.has(field)) {
      (result as Record<string, unknown>)[field] = (line as unknown as Record<string, unknown>)[field];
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

  const { voltageClass, owner, status, search, fields, sort, order, limit, cursor: rawCursor } = parsed.data;

  // Decode cursor if provided
  let cursor: CursorV1 | null = null;
  if (rawCursor) {
    cursor = decodeCursor(rawCursor);
  }

  const filters = { voltageClass, owner, status, search };

  // Keyset pagination in SQL: every page reads at most `limit + 1` rows (CG-382).
  const [results, count] = await Promise.all([
    loadTransmissionLines({ filters, sort, order, limit: limit + 1, cursor }),
    countTransmissionLines(filters),
  ]);

  const hasMore = results.length > limit;
  const items = hasMore ? results.slice(0, limit) : results;

  // Encode next cursor from last item on this page
  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const last = items[items.length - 1];
    nextCursor = tryEncodeCursor(cursorFor(last, sort, "owner"));
  }

  // Field projection
  const requestedFields = fields
    ? fields
        .split(",")
        .map((f) => f.trim())
        .filter((f) => ALL_FIELDS.has(f))
    : null;

  const data = requestedFields ? items.map((l) => projectFields(l, requestedFields)) : items;

  const envelope = paginatedResponse(stripInternal(data), count, nextCursor, limit);

  return jsonResponse(envelope, 200, {
    "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    "Cache-Tag": "transmission-lines",
    "Vercel-Cache-Tag": "transmission-lines",
  });
}

export async function GET(req: Request): Promise<Response> {
  return withApiMiddleware(handler)(req, {
    requestId: "",
  });
}

/**
 * GET /api/v1/programs/:slug
 *
 * Fetch a single program by slug. Returns 404 if not found.
 */

import {
  ApiError,
  jsonResponse,
  parseAtParam,
  pointInTimeJsonResponse,
  type RouteContext,
  withApiMiddleware,
} from "@/lib/api";
import { stripInternal } from "@/lib/api/public-response";
import { cacheTagHeaders, ENTITY_DETAIL_CACHE_CONTROL } from "@/lib/cache/entity-cache";
import { dbRowToProgram, loadProgramBySlug } from "@/lib/data/programs";

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;

  return withApiMiddleware(async (r: Request, _ctx: RouteContext) => {
    const at = parseAtParam(new URL(r.url).searchParams);
    const program = await loadProgramBySlug(slug);

    if (!program) {
      throw new ApiError("NOT_FOUND", `Program '${slug}' not found`);
    }

    const headers = {
      "Cache-Control": ENTITY_DETAIL_CACHE_CONTROL,
      ...cacheTagHeaders(`program:${slug}`, [`program:${program.id}`, "programs"]),
    };

    if (at) {
      return pointInTimeJsonResponse({
        entityType: "program",
        entityId: program.id,
        at,
        label: "Program",
        slug,
        headers,
        transform: dbRowToProgram,
      });
    }

    return jsonResponse({ data: stripInternal(program) }, 200, headers);
  })(req, { requestId: "" });
}

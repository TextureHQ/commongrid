/**
 * GET /api/v1/substations/:slug
 *
 * Fetch a single substation by slug. Returns 404 if not found.
 */

import { ApiError, jsonResponse, type RouteContext, withApiMiddleware } from "@/lib/api";
import { stripInternal } from "@/lib/api/public-response";
import { cacheTagHeaders, ENTITY_DETAIL_CACHE_CONTROL } from "@/lib/cache/entity-cache";
import { loadSubstationBySlug } from "@/lib/data/substations-api";

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;

  return withApiMiddleware(async (_r: Request, _ctx: RouteContext) => {
    const row = await loadSubstationBySlug(slug);

    if (!row) {
      throw new ApiError("NOT_FOUND", `Substation '${slug}' not found`);
    }

    return jsonResponse({ data: stripInternal(row) }, 200, {
      "Cache-Control": ENTITY_DETAIL_CACHE_CONTROL,
      ...cacheTagHeaders(`substation:${slug}`, ["substations"]),
    });
  })(req, { requestId: "" });
}

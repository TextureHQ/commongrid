/**
 * GET /api/v1/rates/:slug
 *
 * Fetch a single rate structure by its CommonGrid slug. Returns 404 when
 * the slug does not exist or has been soft-deleted.
 */

import type { NextRequest } from "next/server";
import { ApiError, jsonResponse, withApiMiddleware } from "@/lib/api";
import { stripInternal } from "@/lib/api/public-response";
import { cacheTagHeaders, ENTITY_DETAIL_CACHE_CONTROL } from "@/lib/cache/entity-cache";
import { loadRateBySlug } from "@/lib/data/rate-structures";

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;

  return withApiMiddleware(async () => {
    const rate = await loadRateBySlug(slug);

    if (!rate) {
      throw new ApiError("NOT_FOUND", `Rate '${slug}' not found`);
    }

    return jsonResponse({ data: stripInternal(rate) }, 200, {
      "Cache-Control": ENTITY_DETAIL_CACHE_CONTROL,
      ...cacheTagHeaders(`rate:${rate.slug}`, [`rate:${rate.id}`, "rates"]),
    });
  })(req, { requestId: "" });
}

/**
 * GET /api/v1/pricing-nodes/:slug
 *
 * Fetch a single pricing node by slug. Returns 404 if not found.
 */

import {
  ApiError,
  corsHeaders,
  jsonResponse,
  parseAtParam,
  pointInTimeJsonResponse,
  type RouteContext,
  withApiMiddleware,
} from "@/lib/api";
import { stripInternal } from "@/lib/api/public-response";
import { cacheTagHeaders, ENTITY_DETAIL_CACHE_CONTROL } from "@/lib/cache/entity-cache";
import { dbRowToPricingNode, loadPricingNodeBySlug } from "@/lib/data/pricing-nodes";

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;

  return withApiMiddleware(async (r: Request, _ctx: RouteContext) => {
    const at = parseAtParam(new URL(r.url).searchParams);
    const node = await loadPricingNodeBySlug(slug);

    if (!node) {
      throw new ApiError("NOT_FOUND", `Pricing node '${slug}' not found`);
    }

    const headers = {
      "Cache-Control": ENTITY_DETAIL_CACHE_CONTROL,
      ...cacheTagHeaders(`pricing-node:${slug}`, [`pricing-node:${node.id}`, "pricing-nodes"]),
      ...corsHeaders(),
    };

    if (at) {
      return pointInTimeJsonResponse({
        entityType: "pricing_node",
        entityId: node.id,
        at,
        label: "Pricing node",
        slug,
        headers,
        transform: dbRowToPricingNode,
      });
    }

    return jsonResponse({ data: stripInternal(node) }, 200, headers);
  })(req, { requestId: "" });
}

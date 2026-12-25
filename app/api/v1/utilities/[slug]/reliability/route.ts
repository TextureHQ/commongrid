/**
 * GET /api/v1/utilities/[slug]/reliability
 *
 * List the reliability indices (SAIDI, SAIFI, CAIDI) a utility reported on the
 * EIA-861 Reliability schedule, newest year first. One entry per state, data
 * year and reporting standard.
 */

import { ApiError, jsonResponse, type RouteContext, withApiMiddleware } from "@/lib/api";
import { loadUtilityReliabilityBySlug } from "@/lib/data/utilities";

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await params;

  return withApiMiddleware(async (_r: Request, _ctx: RouteContext) => {
    const result = await loadUtilityReliabilityBySlug(slug);

    if (!result) {
      throw new ApiError("NOT_FOUND", `Utility '${slug}' not found`);
    }

    return jsonResponse({ data: result.reliability }, 200, {
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=600",
      "Cache-Tag": `utility:${slug}:reliability`,
    });
  })(req, { requestId: "" });
}

/**
 * GET /api/v1/mod/batches/[id] — Review Batch Details
 *
 * Returns complete batch metadata, proposed changes, current status, and receipt.
 * Requires moderator or admin role.
 */

import type { NextRequest } from "next/server";
import { corsHeaders } from "@/lib/api/cors";
import { ApiError } from "@/lib/api/errors";
import { generateRequestId, withErrorHandling, withRequestId, withTiming } from "@/lib/api/middleware";
import { jsonResponse } from "@/lib/api/response";
import type { RouteContext } from "@/lib/api/types";
import { requireModerator } from "@/lib/mod/require-moderator";
import { getBatchById } from "@/lib/mod/review-batches";

async function handleGet(req: Request, ctx: RouteContext) {
  await requireModerator();

  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  // /api/v1/mod/batches/[id] -> id is the last segment
  const id = decodeURIComponent(segments[segments.length - 1]);

  if (!id) {
    throw new ApiError("VALIDATION_ERROR", "Batch ID is required", { field: "id" });
  }

  const batch = await getBatchById(id);
  if (!batch) {
    throw new ApiError("NOT_FOUND", `Review batch '${id}' not found`);
  }

  return jsonResponse(
    {
      data: {
        id: batch.id,
        title: batch.title,
        description: batch.description ?? null,
        entity_type: batch.entityType,
        created_at: batch.createdAt,
        digest: batch.digest,
        status: batch.status,
        rows: batch.rows,
        receipt: batch.receipt
          ? {
              reviewer_id: batch.receipt.reviewerId,
              reviewer_name: batch.receipt.reviewerName ?? null,
              decision: batch.receipt.decision,
              completed_at: batch.receipt.completedAt ?? null,
              report: batch.receipt.report,
            }
          : null,
      },
    },
    200,
    {
      ...corsHeaders(),
      "X-Request-Id": ctx.requestId,
      "Cache-Control": "private, no-cache",
    }
  );
}

const getHandler = withRequestId(withErrorHandling(withTiming(handleGet)));

export async function GET(req: NextRequest) {
  return getHandler(req, { requestId: generateRequestId() });
}

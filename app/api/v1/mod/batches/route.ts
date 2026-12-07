/**
 * GET /api/v1/mod/batches — Review Batches Queue
 *
 * Lists bulk review batches (pending and historical) for the moderation UI.
 * Requires moderator or admin role.
 *
 * Query parameters:
 *   status — 'pending' | 'approved' | 'rejected' | 'reviewed' | 'all' (default: 'all')
 */

import type { NextRequest } from "next/server";
import { corsHeaders } from "@/lib/api/cors";
import { ApiError } from "@/lib/api/errors";
import { generateRequestId, withErrorHandling, withRequestId, withTiming } from "@/lib/api/middleware";
import { jsonResponse } from "@/lib/api/response";
import type { RouteContext } from "@/lib/api/types";
import { requireModerator } from "@/lib/mod/require-moderator";
import { listReviewBatches } from "@/lib/mod/review-batches";

const VALID_STATUSES = ["pending", "approved", "rejected", "reviewed", "all"] as const;

async function handleGet(req: Request, ctx: RouteContext) {
  await requireModerator();

  const url = new URL(req.url);
  const statusParam = url.searchParams.get("status") ?? "all";

  if (!VALID_STATUSES.includes(statusParam as (typeof VALID_STATUSES)[number])) {
    throw new ApiError("VALIDATION_ERROR", `status must be one of: ${VALID_STATUSES.join(", ")}`, {
      field: "status",
    });
  }

  const status = statusParam as (typeof VALID_STATUSES)[number];
  const batches = await listReviewBatches({ status });

  const data = batches.map((b) => ({
    id: b.id,
    title: b.title,
    description: b.description ?? null,
    entity_type: b.entityType,
    created_at: b.createdAt,
    proposal_count: b.rows.length,
    digest: b.digest,
    status: b.status,
    receipt: b.receipt
      ? {
          reviewer_id: b.receipt.reviewerId,
          reviewer_name: b.receipt.reviewerName ?? null,
          decision: b.receipt.decision,
          completed_at: b.receipt.completedAt ?? null,
          report: b.receipt.report
            ? {
                batch_id: b.receipt.report.batchId,
                total: b.rows.length,
                updated: b.receipt.report.updated,
                unchanged: b.receipt.report.unchanged,
                skipped_count: b.receipt.report.skips.length + b.receipt.report.deferrals.length,
              }
            : null,
        }
      : null,
  }));

  return jsonResponse(
    {
      data,
      total: data.length,
    },
    200,
    {
      ...corsHeaders(),
      "X-Request-Id": ctx.requestId,
      "Cache-Control": "private, max-age=10",
    }
  );
}

const getHandler = withRequestId(withErrorHandling(withTiming(handleGet)));

export async function GET(req: NextRequest) {
  return getHandler(req, { requestId: generateRequestId() });
}

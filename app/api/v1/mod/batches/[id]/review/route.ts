/**
 * POST /api/v1/mod/batches/[id]/review — Review Batch Decision
 *
 * Approves or rejects a bulk review batch.
 * Requires moderator or admin role.
 *
 * Body:
 *   - digest: string (required, sha256 checksum of proposed rows)
 *   - decision: 'approve' | 'reject' (required)
 *   - comment: string (optional)
 */

import { revalidatePath } from "next/cache";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { corsHeaders } from "@/lib/api/cors";
import { ApiError } from "@/lib/api/errors";
import { generateRequestId, withErrorHandling, withRequestId, withTiming } from "@/lib/api/middleware";
import { jsonResponse } from "@/lib/api/response";
import type { RouteContext } from "@/lib/api/types";
import { purgeCacheTags } from "@/lib/cache/entity-cache";
import { requireModerator } from "@/lib/mod/require-moderator";
import { decideBatch, getBatchById } from "@/lib/mod/review-batches";

const reviewSchema = z.strictObject({
  digest: z.string().min(1),
  decision: z.enum(["approve", "reject"]),
  comment: z.string().max(1000).optional(),
});

async function handlePost(req: Request, ctx: RouteContext) {
  const reviewer = await requireModerator();

  const url = new URL(req.url);
  const segments = url.pathname.split("/");
  // /api/v1/mod/batches/[id]/review -> [id] is 2nd from the end
  const id = decodeURIComponent(segments[segments.length - 2]);

  if (!id) {
    throw new ApiError("VALIDATION_ERROR", "Batch ID is required", { field: "id" });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError("BAD_REQUEST", "Request body must be valid JSON");
  }

  const parseResult = reviewSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError("VALIDATION_ERROR", "Invalid review parameters", {
      details: parseResult.error.format(),
    });
  }

  const { digest, decision, comment } = parseResult.data;

  const outcome = await decideBatch(id, reviewer.id, digest, decision, comment);

  if (outcome === "not_found") {
    throw new ApiError("NOT_FOUND", `Review batch '${id}' not found`);
  }
  if (outcome === "stale") {
    throw new ApiError(
      "CONFLICT",
      "The batch proposals have changed since you loaded them. Please refresh and review again."
    );
  }
  if (outcome === "already_reviewed") {
    throw new ApiError("CONFLICT", "This batch has already been reviewed.");
  }

  if (decision === "approve") {
    await purgeCacheTags(["utilities", "changelog", "search"]);
    try {
      revalidatePath("/changelog");
    } catch {
      // Ignore outside Next.js request context (e.g. test runner)
    }
  }

  const updatedBatch = await getBatchById(id);

  return jsonResponse(
    {
      data: {
        id,
        decision,
        status: updatedBatch?.status ?? (decision === "approve" ? "approved" : "rejected"),
        receipt: updatedBatch?.receipt ?? null,
      },
    },
    200,
    {
      ...corsHeaders(),
      "X-Request-Id": ctx.requestId,
    }
  );
}

const postHandler = withRequestId(withErrorHandling(withTiming(handlePost)));

export async function POST(req: NextRequest) {
  return postHandler(req, { requestId: generateRequestId() });
}

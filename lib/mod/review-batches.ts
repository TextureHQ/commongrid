import { createHash } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import batch1Data from "@/data/utility-website-corrections/2026-11.json";
import batch2Data from "@/data/utility-website-corrections/2026-11-batch-2.json";
import { getPooledDb } from "@/lib/db/client-pooled";
import { bulkOperations, moderationActions, users } from "@/lib/db/schema";
import { type ApplySyncReport, applySync } from "@/lib/sync/apply-sync";

const https = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && /\.[a-z]{2,}$/i.test(url.hostname) && !url.username && !url.password && !url.port;
});

export const batchProposalRowSchema = z.strictObject({
  utilityId: z.string().uuid(),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  utility: z.string().min(1),
  field: z.literal("website"),
  oldValue: z.string().regex(/^https?:\/\//),
  newValue: https,
  sourceUrl: https,
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  evidence: z.string().min(1),
});

export type BatchProposalRow = z.infer<typeof batchProposalRowSchema>;

export function parseWebsiteDiff(input: unknown): BatchProposalRow[] {
  const rows = z.array(batchProposalRowSchema).min(1).max(500).parse(input);
  if (
    new Set(rows.map((r) => r.utilityId)).size !== rows.length ||
    new Set(rows.map((r) => r.slug)).size !== rows.length ||
    rows.some((r) => r.newValue === r.oldValue)
  ) {
    throw new Error("Repeated or unchanged proposal");
  }
  return rows;
}

export interface ReviewBatchDefinition {
  id: string;
  title: string;
  description?: string;
  entityType: string;
  createdAt: string;
  dataFile: string;
  rows: BatchProposalRow[];
  digest: string;
}

export interface BatchReceipt {
  reviewerId: string;
  reviewerName?: string | null;
  digest: string;
  decision: "approve" | "reject";
  completedAt?: string | null;
  report: ApplySyncReport | null;
}

export interface ReviewBatch extends ReviewBatchDefinition {
  status: "pending" | "approved" | "rejected";
  receipt?: BatchReceipt | null;
}

// Static definition registry for file-based batch audits
const BATCH_DEFINITIONS: Record<string, ReviewBatchDefinition> = {
  "review:utility-websites:2026-11": (() => {
    const rows = parseWebsiteDiff(batch1Data);
    return {
      id: "review:utility-websites:2026-11",
      title: "Utility website corrections — November 2026 (Batch 1)",
      description: "114 utility website domain and protocol corrections.",
      entityType: "utility",
      createdAt: "2026-11-19T00:00:00.000Z",
      dataFile: "data/utility-website-corrections/2026-11.json",
      rows,
      digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    };
  })(),
  "review:utility-websites:2026-11-batch-2": (() => {
    const rows = parseWebsiteDiff(batch2Data);
    return {
      id: "review:utility-websites:2026-11-batch-2",
      title: "Utility website corrections — November 2026 (Batch 2)",
      description: "66 utility website corrections from public filings and domain resolution.",
      entityType: "utility",
      createdAt: "2026-11-24T00:00:00.000Z",
      dataFile: "data/utility-website-corrections/2026-11-batch-2.json",
      rows,
      digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
    };
  })(),
};

export async function readBatchReceipt(id: string): Promise<BatchReceipt | undefined> {
  const [row] = await getPooledDb().select().from(bulkOperations).where(eq(bulkOperations.idempotencyKey, id));
  if (!row?.result) return undefined;
  const res = row.result as BatchReceipt;
  return {
    ...res,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export async function getBatchById(id: string): Promise<ReviewBatch | null> {
  const def = BATCH_DEFINITIONS[id];
  if (!def) return null;

  const [dbRow] = await getPooledDb().select().from(bulkOperations).where(eq(bulkOperations.idempotencyKey, id));

  if (!dbRow || dbRow.status !== "completed") {
    return {
      ...def,
      status: "pending",
      receipt: null,
    };
  }

  const rawReceipt = dbRow.result as BatchReceipt | undefined;
  let reviewerName: string | null = null;
  if (rawReceipt?.reviewerId) {
    const [userRow] = await getPooledDb().select().from(users).where(eq(users.id, rawReceipt.reviewerId));
    reviewerName = userRow?.displayName ?? null;
  }

  const receipt: BatchReceipt | null = rawReceipt
    ? {
        ...rawReceipt,
        reviewerName,
        completedAt: dbRow.completedAt ? dbRow.completedAt.toISOString() : null,
      }
    : null;

  const status = receipt?.decision === "approve" ? "approved" : "rejected";

  return {
    ...def,
    status,
    receipt,
  };
}

export async function listReviewBatches(filter?: {
  status?: "pending" | "approved" | "rejected" | "reviewed" | "all";
}): Promise<ReviewBatch[]> {
  const ids = Object.keys(BATCH_DEFINITIONS);
  if (ids.length === 0) return [];

  const dbRows = await getPooledDb()
    .select()
    .from(bulkOperations)
    .where(inArray(bulkOperations.idempotencyKey, ids));

  const dbMap = new Map(dbRows.map((r) => [r.idempotencyKey, r]));

  // Look up reviewer names
  const reviewerIds = Array.from(
    new Set(
      dbRows
        .map((r) => (r.result as BatchReceipt | undefined)?.reviewerId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const reviewerMap = new Map<string, string>();
  if (reviewerIds.length > 0) {
    const userRows = await getPooledDb()
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, reviewerIds));
    for (const u of userRows) {
      if (u.displayName) reviewerMap.set(u.id, u.displayName);
    }
  }

  const batches: ReviewBatch[] = [];

  for (const id of ids) {
    const def = BATCH_DEFINITIONS[id];
    const dbRow = dbMap.get(id);

    let status: "pending" | "approved" | "rejected" = "pending";
    let receipt: BatchReceipt | null = null;

    if (dbRow && dbRow.status === "completed") {
      const rawReceipt = dbRow.result as BatchReceipt | undefined;
      if (rawReceipt) {
        receipt = {
          ...rawReceipt,
          reviewerName: rawReceipt.reviewerId ? reviewerMap.get(rawReceipt.reviewerId) ?? null : null,
          completedAt: dbRow.completedAt ? dbRow.completedAt.toISOString() : null,
        };
        status = receipt.decision === "approve" ? "approved" : "rejected";
      }
    }

    if (filter?.status) {
      if (filter.status === "pending" && status !== "pending") continue;
      if (filter.status === "approved" && status !== "approved") continue;
      if (filter.status === "rejected" && status !== "rejected") continue;
      if (filter.status === "reviewed" && status === "pending") continue;
    }

    batches.push({
      ...def,
      status,
      receipt,
    });
  }

  // Sort batches: pending first (newest to oldest), then reviewed (newest completed to oldest)
  return batches.sort((a, b) => {
    if (a.status === "pending" && b.status !== "pending") return -1;
    if (a.status !== "pending" && b.status === "pending") return 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });
}

export async function getPendingBatchesCount(): Promise<number> {
  const batches = await listReviewBatches({ status: "pending" });
  return batches.length;
}

export async function decideBatch(
  id: string,
  reviewerId: string,
  digest: string,
  decision: "approve" | "reject",
  comment?: string
): Promise<"reviewed" | "stale" | "already_reviewed" | "not_found"> {
  const batch = BATCH_DEFINITIONS[id];
  if (!batch) return "not_found";
  if (digest !== batch.digest) return "stale";

  return getPooledDb().transaction(async (tx) => {
    // Unique claim serializes decisions
    const [claim] = await tx
      .insert(bulkOperations)
      .values({ idempotencyKey: batch.id })
      .onConflictDoNothing()
      .returning({ id: bulkOperations.idempotencyKey });

    if (!claim) return "already_reviewed" as const;

    const sha = process.env.VERCEL_GIT_COMMIT_SHA;
    const ref = sha && /^[a-f0-9]{40}$/.test(sha) ? sha : "main";

    const report =
      decision === "approve"
        ? await applySync(
            [...batch.rows]
              .sort((a, b) => a.utilityId.localeCompare(b.utilityId))
              .map((r) => ({
                entityId: r.utilityId,
                sourceId: "manual",
                asOf: null,
                fields: { website: r.newValue },
                expectedCurrent: { website: r.oldValue, slug: r.slug },
              })),
            {
              tx,
              entityType: "utility",
              initiatedBy: "sync:utility-website-corrections",
              batchTitle: batch.title,
              batchDescription: `Reviewed sources: https://github.com/TextureHQ/commongrid/blob/${ref}/${batch.dataFile} (SHA-256: ${batch.digest})`,
            }
          )
        : null;

    const receipt: BatchReceipt = { reviewerId, digest, decision, report };

    await tx
      .update(bulkOperations)
      .set({ status: "completed", completedAt: new Date(), result: receipt })
      .where(eq(bulkOperations.idempotencyKey, batch.id));

    // Audit log in moderation_actions
    await tx.insert(moderationActions).values({
      moderatorId: reviewerId,
      actionType: decision === "approve" ? "approve" : "return",
      targetType: "batch",
      targetId: batch.id,
      comment: comment ?? null,
      internalNote: `Bulk review: ${batch.title} (${batch.rows.length} proposals)`,
      metadata: {
        title: batch.title,
        digest: batch.digest,
        proposalCount: batch.rows.length,
        appliedCount: report?.updated ?? 0,
        skippedCount: report ? report.skips.length + report.deferrals.length : 0,
        batchId: report?.batchId ?? null,
      },
    });

    return "reviewed" as const;
  });
}

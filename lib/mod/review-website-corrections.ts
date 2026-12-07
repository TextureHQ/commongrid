import { createHash } from "node:crypto";
import batch2Data from "@/data/utility-website-corrections/2026-11-batch-2.json";
import { decideBatch, parseWebsiteDiff, readBatchReceipt } from "./review-batches";

export { parseWebsiteDiff } from "./review-batches";

export function getWebsiteBatch() {
  const rows = parseWebsiteDiff(batch2Data);
  return {
    id: "review:utility-websites:2026-11-batch-2",
    title: "Utility website corrections — November 2026 (Batch 2)",
    rows,
    digest: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
  };
}

export async function readReceipt(id: string) {
  return readBatchReceipt(id);
}

export async function decideWebsiteBatch(reviewerId: string, digest: string, decision: "approve" | "reject") {
  return decideBatch("review:utility-websites:2026-11-batch-2", reviewerId, digest, decision);
}

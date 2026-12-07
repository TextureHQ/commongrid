"use client";

import { Badge, Button, Card, Icon } from "@texturehq/edges";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useFormStatus } from "react-dom";
import type { ReviewBatch } from "@/lib/mod/review-batches";
import { submitBatchDecision } from "./actions";

interface BatchReviewClientProps {
  batch: ReviewBatch;
  hasChangedWarning?: boolean;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function SubmitButton({ decision, children }: { decision: "approve" | "reject"; children: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button
      isDisabled={pending}
      type="submit"
      name="decision"
      value={decision}
      variant={decision === "reject" ? "secondary" : "primary"}
    >
      {pending ? "Processing…" : children}
    </Button>
  );
}

export function BatchReviewClient({ batch, hasChangedWarning }: BatchReviewClientProps) {
  const [search, setSearch] = useState("");
  const [filterState, setFilterState] = useState<"all" | "applied" | "skipped">("all");

  const receipt = batch.receipt;
  const report = receipt?.report;

  // Build lookup of skipped utility IDs
  const skippedMap = useMemo(() => {
    const map = new Map<string, string>();
    if (report) {
      for (const s of report.skips) {
        map.set(s.entityId, s.reason);
      }
      for (const d of report.deferrals) {
        map.set(d.entityId, "Field is locked against bulk changes");
      }
    }
    return map;
  }, [report]);

  const filteredRows = useMemo(() => {
    return batch.rows.filter((row) => {
      // Search filter
      if (search.trim()) {
        const q = search.toLowerCase();
        const match =
          row.utility.toLowerCase().includes(q) ||
          row.slug.toLowerCase().includes(q) ||
          row.newValue.toLowerCase().includes(q) ||
          row.oldValue.toLowerCase().includes(q) ||
          row.evidence.toLowerCase().includes(q);
        if (!match) return false;
      }

      // Review state filter
      if (filterState === "applied") {
        return !skippedMap.has(row.utilityId);
      }
      if (filterState === "skipped") {
        return skippedMap.has(row.utilityId);
      }

      return true;
    });
  }, [batch.rows, search, filterState, skippedMap]);

  const skippedCount = skippedMap.size;
  const appliedCount = report ? report.updated : 0;

  return (
    <div className="space-y-6">
      {hasChangedWarning && (
        <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-700 p-4 text-sm text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2 font-semibold">
            <Icon name="Warning" size={16} />
            The proposal digest changed
          </div>
          <p className="mt-1">
            The proposal file was updated since you opened this page. Please review the updated proposals below before
            deciding.
          </p>
        </div>
      )}

      {/* Batch Overview & Decision Bar */}
      <Card>
        <div className="p-6 space-y-4">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                {batch.status === "pending" && (
                  <Badge size="sm" shape="pill" variant="warning">
                    Awaiting Review
                  </Badge>
                )}
                {batch.status === "approved" && (
                  <Badge size="sm" shape="pill" variant="success">
                    Approved
                  </Badge>
                )}
                {batch.status === "rejected" && (
                  <Badge size="sm" shape="pill" variant="error">
                    Rejected
                  </Badge>
                )}
                <Badge size="sm" shape="pill" variant="neutral">
                  {batch.rows.length} proposals
                </Badge>
                <span className="text-xs text-text-muted">Digest: {batch.digest.slice(0, 12)}…</span>
              </div>
              <h2 className="text-xl font-bold text-text-heading">{batch.title}</h2>
              {batch.description && <p className="text-sm text-text-muted">{batch.description}</p>}
            </div>

            {batch.status === "pending" && (
              <form action={submitBatchDecision} className="flex items-center gap-2 flex-wrap">
                <input type="hidden" name="id" value={batch.id} />
                <input type="hidden" name="digest" value={batch.digest} />
                <SubmitButton decision="approve">Approve and apply {batch.rows.length} proposals</SubmitButton>
                <SubmitButton decision="reject">Reject batch</SubmitButton>
              </form>
            )}
          </div>

          {/* Post-Approval Confirmation Banner */}
          {receipt && (
            <div className="mt-4 pt-4 border-t border-border-default space-y-2">
              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="text-sm text-text-muted">
                  <span className="font-medium text-text-heading">
                    {receipt.decision === "approve" ? "Approved" : "Rejected"}
                  </span>
                  {receipt.reviewerName ? ` by ${receipt.reviewerName}` : ""}
                  {receipt.completedAt ? ` on ${formatDate(receipt.completedAt)}` : ""}
                </div>

                {receipt.decision === "approve" && (
                  <Link
                    href="/changelog"
                    className="text-sm font-medium text-brand-primary underline hover:text-brand-primary-hover flex items-center gap-1"
                  >
                    <Icon name="ArrowSquareOut" size={14} />
                    View in Changelog
                  </Link>
                )}
              </div>

              {report && (
                <div className="flex items-center gap-4 text-xs text-text-muted flex-wrap">
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">✓ {report.updated} applied</span>
                  <span>• {report.unchanged - report.deferrals.length} already current</span>
                  {skippedCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400 font-medium">• {skippedCount} skipped</span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Filter and Search controls */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <input
            type="text"
            placeholder="Search proposals by utility, domain, evidence…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-72 sm:w-80 rounded-md border border-border-default bg-card px-3 py-1.5 text-sm text-text-heading placeholder:text-text-muted focus:outline-none focus:border-brand-primary"
          />
          {search && (
            <Button variant="secondary" size="sm" onPress={() => setSearch("")}>
              Clear
            </Button>
          )}
        </div>

        {report && (
          <div className="flex items-center gap-1">
            <Button
              variant={filterState === "all" ? "primary" : "secondary"}
              size="sm"
              onPress={() => setFilterState("all")}
            >
              All ({batch.rows.length})
            </Button>
            <Button
              variant={filterState === "applied" ? "primary" : "secondary"}
              size="sm"
              onPress={() => setFilterState("applied")}
            >
              Applied ({appliedCount})
            </Button>
            {skippedCount > 0 && (
              <Button
                variant={filterState === "skipped" ? "primary" : "secondary"}
                size="sm"
                onPress={() => setFilterState("skipped")}
              >
                Skipped ({skippedCount})
              </Button>
            )}
          </div>
        )}
      </div>

      {/* Row List */}
      <div className="space-y-3">
        {filteredRows.length === 0 ? (
          <Card variant="outlined">
            <div className="p-8 text-center text-text-muted">No proposals match your search or filter criteria.</div>
          </Card>
        ) : (
          filteredRows.map((row) => {
            const isSkipped = skippedMap.has(row.utilityId);
            const skipReason = skippedMap.get(row.utilityId);

            return (
              <Card key={row.utilityId}>
                <div className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-4 flex-wrap">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge size="sm" shape="pill" variant="neutral">
                          Utility
                        </Badge>
                        <Link
                          href={`/explore/utilities/${row.slug}`}
                          className="font-semibold text-text-heading hover:text-brand-primary underline"
                          target="_blank"
                        >
                          {row.utility}
                        </Link>
                      </div>
                      <div className="text-xs text-text-muted font-mono">{row.slug}</div>
                    </div>

                    {isSkipped && (
                      <Badge size="sm" shape="pill" variant="warning">
                        Skipped: {skipReason}
                      </Badge>
                    )}
                    {!isSkipped && report && (
                      <Badge size="sm" shape="pill" variant="success">
                        Applied
                      </Badge>
                    )}
                  </div>

                  {/* Diff Box */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm p-3 rounded-md bg-muted/40 dark:bg-muted/10 border border-border-subtle">
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-text-muted uppercase tracking-wider">
                        Current / Old Website
                      </div>
                      <div className="font-mono text-xs text-red-700 dark:text-red-400 break-all">{row.oldValue}</div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-text-muted uppercase tracking-wider">
                        Proposed New Website
                      </div>
                      <div className="font-mono text-xs text-emerald-700 dark:text-emerald-400 break-all font-semibold">
                        {row.newValue}
                      </div>
                    </div>
                  </div>

                  {/* Evidence & Citation */}
                  <div className="text-xs text-text-muted flex items-start justify-between gap-4 flex-wrap pt-1">
                    <div className="space-y-0.5">
                      <span className="font-medium text-text-subtle">Evidence:</span> {row.evidence}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span>Source:</span>
                      <a
                        href={row.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-brand-primary underline hover:text-brand-primary-hover inline-flex items-center gap-0.5"
                      >
                        {new URL(row.sourceUrl).hostname}
                        <Icon name="ArrowSquareOut" size={12} />
                      </a>
                      <span>· {row.checkedOn}</span>
                    </div>
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}

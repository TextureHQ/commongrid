"use client";

import { SignInButton, useUser } from "@clerk/nextjs";
import { Badge, Button, Card, Icon, Loader, SegmentedControl } from "@texturehq/edges";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ContentPage } from "@/components/ContentPage";
import { useCurrentUser } from "@/hooks/useCurrentUser";

interface BatchReceiptSummary {
  reviewer_id: string;
  reviewer_name: string | null;
  decision: "approve" | "reject";
  completed_at: string | null;
  report: {
    batch_id: string | null;
    total: number;
    updated: number;
    unchanged: number;
    skipped_count: number;
  } | null;
}

interface ReviewBatchItem {
  id: string;
  title: string;
  description: string | null;
  entity_type: string;
  created_at: string;
  proposal_count: number;
  digest: string;
  status: "pending" | "approved" | "rejected";
  receipt: BatchReceiptSummary | null;
}

interface BatchesApiResponse {
  data: ReviewBatchItem[];
  total: number;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return formatDate(iso);
}

function statusBadge(status: "pending" | "approved" | "rejected") {
  switch (status) {
    case "pending":
      return (
        <Badge size="sm" shape="pill" variant="warning">
          Awaiting Review
        </Badge>
      );
    case "approved":
      return (
        <Badge size="sm" shape="pill" variant="success">
          Approved
        </Badge>
      );
    case "rejected":
      return (
        <Badge size="sm" shape="pill" variant="error">
          Rejected
        </Badge>
      );
  }
}

export default function ModerationBatchesPage() {
  const { user: clerkUser, isLoaded: clerkLoaded } = useUser();
  const { user, isLoading: userLoading } = useCurrentUser();
  const [filter, setFilter] = useState<"pending" | "reviewed" | "all">("all");
  const [batches, setBatches] = useState<ReviewBatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadBatches = useCallback(() => {
    setLoading(true);
    setError(null);
    const param = filter === "all" ? "" : `?status=${filter}`;
    fetch(`/api/v1/mod/batches${param}`, { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load review batches");
        return res.json() as Promise<BatchesApiResponse>;
      })
      .then((json) => {
        setBatches(json.data ?? []);
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, [filter]);

  useEffect(() => {
    if (!user) return;
    loadBatches();
  }, [user, loadBatches]);

  const userLoaded = clerkLoaded && !userLoading;

  if (!userLoaded) {
    return (
      <ContentPage>
        <div className="flex items-center justify-center py-24">
          <Loader size={32} />
        </div>
      </ContentPage>
    );
  }

  if (!clerkUser) {
    return (
      <ContentPage>
        <ContentPage.Header
          title="Bulk Review Batches"
          breadcrumbs={[{ label: "Moderation", href: "/mod" }, { label: "Batches" }]}
        />
        <ContentPage.Body>
          <div className="px-4 sm:px-6 py-12">
            <Card variant="outlined">
              <Card.Content className="py-16 text-center">
                <Icon name="ShieldCheck" size={48} className="text-text-muted mx-auto mb-4" />
                <div className="text-lg font-semibold text-text-heading mb-2">Authentication Required</div>
                <p className="text-text-muted mb-6 max-w-md mx-auto">Please sign in to access bulk review batches.</p>
                <SignInButton mode="modal">
                  <Button variant="brand" size="lg">
                    Sign In
                  </Button>
                </SignInButton>
              </Card.Content>
            </Card>
          </div>
        </ContentPage.Body>
      </ContentPage>
    );
  }

  if (user && user.role !== "admin" && user.role !== "moderator") {
    return (
      <ContentPage>
        <ContentPage.Header
          title="Bulk Review Batches"
          breadcrumbs={[{ label: "Moderation", href: "/mod" }, { label: "Batches" }]}
        />
        <ContentPage.Body>
          <div className="px-4 sm:px-6 py-12">
            <Card variant="outlined">
              <Card.Content className="py-16 text-center">
                <Icon name="ShieldSlash" size={48} className="text-text-muted mx-auto mb-4" />
                <div className="text-lg font-semibold text-text-heading mb-2">Access Denied</div>
                <p className="text-text-muted mb-6 max-w-md mx-auto">
                  You need moderator or admin privileges to access this page.
                </p>
                <Button variant="brand" size="lg" href="/">
                  Go Home
                </Button>
              </Card.Content>
            </Card>
          </div>
        </ContentPage.Body>
      </ContentPage>
    );
  }

  return (
    <ContentPage>
      <ContentPage.Header
        title="Bulk Review Batches"
        breadcrumbs={[{ label: "Moderation", href: "/mod" }, { label: "Batches" }]}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" href="/mod">
              Moderation Dashboard
            </Button>
            <Button variant="secondary" icon="ArrowsClockwise" size="sm" onPress={loadBatches}>
              Refresh
            </Button>
          </div>
        }
      />

      <ContentPage.Body>
        <div className="px-4 sm:px-6 space-y-4 pb-8">
          <div className="flex items-center justify-between gap-4">
            <SegmentedControl
              value={filter}
              onChange={(val) => setFilter(val as "pending" | "reviewed" | "all")}
              options={[
                { id: "all", label: "All Batches" },
                { id: "pending", label: "Pending Review" },
                { id: "reviewed", label: "Reviewed / History" },
              ]}
            />
            <span className="text-sm text-text-muted hidden sm:inline">{batches.length} batches</span>
          </div>

          {loading && batches.length === 0 && (
            <div className="flex items-center justify-center py-12">
              <Loader size={24} />
            </div>
          )}

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>
          )}

          {!loading && !error && batches.length === 0 && (
            <Card variant="outlined">
              <Card.Content className="py-16 text-center">
                <Icon name="CheckCircle" size={48} className="text-text-muted mx-auto mb-4" />
                <div className="text-lg font-semibold text-text-heading mb-2">No batches found</div>
                <p className="text-text-muted mb-6 max-w-md mx-auto">
                  {filter === "pending"
                    ? "No bulk batches are currently awaiting review."
                    : filter === "reviewed"
                      ? "No reviewed batches found."
                      : "No bulk review batches registered."}
                </p>
                <Button variant="secondary" size="sm" href="/mod">
                  Back to Dashboard
                </Button>
              </Card.Content>
            </Card>
          )}

          {!error && batches.length > 0 && (
            <div className="space-y-3">
              {batches.map((batch) => (
                <div
                  key={batch.id}
                  className={`block p-5 rounded-lg border transition-colors ${
                    batch.status === "pending"
                      ? "border-amber-300 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/20 hover:border-amber-500"
                      : "border-border-default hover:border-border-strong bg-card"
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 space-y-2 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        {statusBadge(batch.status)}
                        <Badge size="sm" shape="pill" variant="neutral">
                          {batch.proposal_count} proposals
                        </Badge>
                        <span className="text-xs text-text-muted">#{batch.id.replace("review:", "")}</span>
                      </div>
                      <h3 className="text-lg font-semibold text-text-heading">
                        <Link
                          href={`/mod/batches/${encodeURIComponent(batch.id)}`}
                          className="underline hover:text-brand-primary"
                        >
                          {batch.title}
                        </Link>
                      </h3>
                      {batch.description && <p className="text-sm text-text-muted">{batch.description}</p>}
                      {batch.receipt && (
                        <div className="text-xs text-text-muted pt-1 flex items-center gap-3 flex-wrap">
                          <span>
                            {batch.receipt.decision === "approve" ? "Approved" : "Rejected"}
                            {batch.receipt.reviewer_name ? ` by ${batch.receipt.reviewer_name}` : ""}
                            {batch.receipt.completed_at ? ` on ${formatDate(batch.receipt.completed_at)}` : ""}
                          </span>
                          {batch.receipt.report && (
                            <span className="text-text-subtle font-medium">
                              ({batch.receipt.report.updated} applied, {batch.receipt.report.skipped_count} skipped)
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="flex flex-col items-end gap-3 shrink-0">
                      <span className="text-xs text-text-muted">{formatRelativeTime(batch.created_at)}</span>
                      <Button
                        variant={batch.status === "pending" ? "primary" : "secondary"}
                        size="sm"
                        href={`/mod/batches/${encodeURIComponent(batch.id)}`}
                      >
                        {batch.status === "pending" ? "Review Batch" : "View Details"}
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </ContentPage.Body>
    </ContentPage>
  );
}

"use client";

import { SignInButton, useUser } from "@clerk/nextjs";
import { Badge, Button, Card, Icon, Loader } from "@texturehq/edges";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ContentPage } from "@/components/ContentPage";
import { ContributionEntityContext } from "@/components/contributions/ContributionEntityContext";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ContributionEntityContext as EntityContext } from "@/lib/mod/contribution-context";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ModStats {
  pending_count: number;
  pending_contributions_count: number;
  pending_batches_count: number;
  flagged_count: number;
  reviewed_today: number;
  reviewed_this_week: number;
  average_review_time_hours: number;
}

interface Contribution {
  entityContext?: EntityContext;
  id: string;
  entityType: string;
  entitySlug: string;
  entityId: string;
  editSummary: string;
  status: string;
  createdAt: string;
  contributor: {
    display_name: string;
    contribution_count: number;
    role: string;
  } | null;
}

interface ReviewBatchSummary {
  id: string;
  title: string;
  description: string | null;
  entity_type: string;
  created_at: string;
  proposal_count: number;
  digest: string;
  status: "pending" | "approved" | "rejected";
}

interface ContributionsResponse {
  data: Contribution[];
  pagination: {
    cursor: string | null;
    total: number;
    hasMore: boolean;
  };
}

interface BatchesResponse {
  data: ReviewBatchSummary[];
  total: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

function entityTypeLabel(et: string): string {
  const labels: Record<string, string> = {
    utility: "Utility",
    power_plant: "Power Plant",
    ev_station: "EV Station",
    territory: "Territory",
    transmission_line: "Transmission Line",
    pricing_node: "Pricing Node",
    iso: "ISO",
    rto: "RTO",
    balancing_authority: "Balancing Authority",
    region: "Region",
    program: "Program",
  };
  return labels[et] ?? et;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ModerationDashboardPage() {
  const { user: clerkUser, isLoaded: clerkLoaded } = useUser();
  const { user, isLoading: userLoading } = useCurrentUser();
  const [stats, setStats] = useState<ModStats | null>(null);
  const [contributions, setContributions] = useState<Contribution[]>([]);
  const [pendingBatches, setPendingBatches] = useState<ReviewBatchSummary[]>([]);
  const [statsLoading, setStatsLoading] = useState(true);
  const [queueLoading, setQueueLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);

  const loadDashboard = useCallback(() => {
    // Fetch stats
    fetch("/api/v1/mod/stats", { cache: "no-store" })
      .then((res) => {
        if (!res.ok) throw new Error("Failed to fetch stats");
        return res.json();
      })
      .then((json) => {
        setStats(json.data);
        setStatsError(null);
        setStatsLoading(false);
      })
      .catch((err) => {
        setStatsError(err.message);
        setStatsLoading(false);
      });

    // Fetch pending contributions and pending batches in parallel
    Promise.all([
      fetch("/api/v1/mod/contributions?status=pending&limit=20", { cache: "no-store" }).then((res) => {
        if (!res.ok) throw new Error("Failed to fetch contributions");
        return res.json() as Promise<ContributionsResponse>;
      }),
      fetch("/api/v1/mod/batches?status=pending", { cache: "no-store" }).then((res) => {
        if (!res.ok) throw new Error("Failed to fetch batches");
        return res.json() as Promise<BatchesResponse>;
      }),
    ])
      .then(([contribJson, batchJson]) => {
        setContributions(contribJson.data ?? []);
        setPendingBatches(batchJson.data ?? []);
        setQueueError(null);
        setQueueLoading(false);
      })
      .catch((err) => {
        setQueueError(err.message);
        setQueueLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!user) return;
    loadDashboard();

    const refetchOnVisible = () => {
      if (document.visibilityState === "visible") loadDashboard();
    };
    window.addEventListener("focus", refetchOnVisible);
    document.addEventListener("visibilitychange", refetchOnVisible);
    return () => {
      window.removeEventListener("focus", refetchOnVisible);
      document.removeEventListener("visibilitychange", refetchOnVisible);
    };
  }, [user, loadDashboard]);

  // Show loader while user is loading
  if (!clerkLoaded || (clerkUser && userLoading)) {
    return (
      <ContentPage>
        <div className="flex items-center justify-center py-24">
          <Loader size={32} />
        </div>
      </ContentPage>
    );
  }

  // Show sign-in prompt if not authenticated via Clerk
  if (!clerkUser) {
    return (
      <ContentPage>
        <ContentPage.Header title="Moderation Dashboard" breadcrumbs={[{ label: "Moderation" }]} />
        <ContentPage.Body>
          <div className="px-4 sm:px-6 py-12">
            <Card variant="outlined">
              <Card.Content className="py-16 text-center">
                <Icon name="ShieldCheck" size={48} className="text-text-muted mx-auto mb-4" />
                <div className="text-lg font-semibold text-text-heading mb-2">Authentication Required</div>
                <p className="text-text-muted mb-6 max-w-md mx-auto">
                  Please sign in to access the moderation dashboard.
                </p>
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

  // Show loader if Clerk user exists but app user not loaded yet
  if (clerkUser && !user) {
    return (
      <ContentPage>
        <div className="flex items-center justify-center py-24">
          <Loader size={32} />
        </div>
      </ContentPage>
    );
  }

  // Show access denied if app user loaded but not admin/moderator
  if (user && user.role !== "admin" && user.role !== "moderator") {
    return (
      <ContentPage>
        <ContentPage.Header title="Moderation Dashboard" breadcrumbs={[{ label: "Moderation" }]} />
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

  if (!user) return null;

  const pendingBatchCount = stats?.pending_batches_count ?? pendingBatches.length;
  const hasQueueItems = pendingBatches.length > 0 || contributions.length > 0;

  return (
    <ContentPage>
      <ContentPage.Header
        title="Moderation Dashboard"
        breadcrumbs={[{ label: "Moderation" }]}
        actions={
          <div className="flex items-center gap-2">
            <Badge size="sm" shape="pill" variant={user.role === "admin" ? "error" : "info"}>
              {user.role === "admin" ? "Admin" : "Moderator"}
            </Badge>
            {user.role === "admin" && (
              <Button variant="secondary" size="sm" href="/mod/users">
                <Icon name="Users" size={14} />
                Manage Users
              </Button>
            )}
            <Button variant="secondary" size="sm" href="/mod/batches">
              <Icon name="Stack" size={14} />
              Bulk Batches
              {pendingBatchCount > 0 && (
                <Badge size="sm" shape="pill" variant="warning" className="ml-1">
                  {pendingBatchCount}
                </Badge>
              )}
            </Button>
            <Button variant="secondary" size="sm" href="/contributions">
              View All Contributions
            </Button>
          </div>
        }
      />
      <ContentPage.Body>
        <div className="px-4 sm:px-6 space-y-6">
          {/* Stats Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card>
              <div className="p-4 space-y-1">
                <div className="text-sm text-text-muted">Pending Review</div>
                {statsLoading ? (
                  <Loader />
                ) : statsError ? (
                  <div className="text-sm text-text-error">{statsError}</div>
                ) : (
                  <div className="flex items-baseline gap-2">
                    <div className="text-3xl font-semibold text-text-heading">{stats?.pending_count ?? 0}</div>
                    {stats && stats.pending_batches_count > 0 && (
                      <span className="text-xs text-text-muted">
                        ({stats.pending_contributions_count} single, {stats.pending_batches_count} bulk)
                      </span>
                    )}
                  </div>
                )}
              </div>
            </Card>

            <Card>
              <div className="p-4 space-y-1">
                <div className="text-sm text-text-muted">Flagged Contributions</div>
                {statsLoading ? (
                  <Loader />
                ) : statsError ? (
                  <div className="text-sm text-text-error">{statsError}</div>
                ) : (
                  <div className="text-3xl font-semibold text-text-heading">{stats?.flagged_count ?? 0}</div>
                )}
              </div>
            </Card>

            <Card>
              <div className="p-4 space-y-1">
                <div className="text-sm text-text-muted">Reviewed This Week</div>
                {statsLoading ? (
                  <Loader />
                ) : statsError ? (
                  <div className="text-sm text-text-error">{statsError}</div>
                ) : (
                  <div className="text-3xl font-semibold text-text-heading">{stats?.reviewed_this_week ?? 0}</div>
                )}
              </div>
            </Card>

            <Card>
              <div className="p-4 space-y-1">
                <div className="text-sm text-text-muted">Avg Review Time</div>
                {statsLoading ? (
                  <Loader />
                ) : statsError ? (
                  <div className="text-sm text-text-error">{statsError}</div>
                ) : (
                  <div className="text-3xl font-semibold text-text-heading">
                    {stats?.average_review_time_hours.toFixed(1) ?? "0"}h
                  </div>
                )}
              </div>
            </Card>
          </div>

          {/* Unified Pending Review Queue */}
          <Card>
            <div className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-semibold text-text-heading">Pending Review Queue</h2>
                <div className="flex items-center gap-2">
                  <Button variant="secondary" href="/mod/batches" size="sm">
                    Batches ({pendingBatches.length})
                  </Button>
                  <Button variant="secondary" href="/mod/contributions?status=pending" size="sm">
                    Contributions ({contributions.length})
                  </Button>
                </div>
              </div>

              {queueLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader />
                </div>
              ) : queueError ? (
                <div className="text-sm text-text-error py-8 text-center">{queueError}</div>
              ) : !hasQueueItems ? (
                <div className="text-center py-8 text-text-muted">
                  <Icon name="CheckCircle" size={40} className="mx-auto mb-2" />
                  <p>No pending contributions or bulk batches. Great work!</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Pending Bulk Review Batches */}
                  {pendingBatches.map((batch) => (
                    <div
                      key={batch.id}
                      className="block p-4 rounded-lg border-2 border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/20 hover:border-amber-500 transition-colors"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Badge size="sm" shape="pill" variant="warning">
                              Bulk Review · {batch.proposal_count} items
                            </Badge>
                            <Badge size="sm" shape="pill" variant="neutral">
                              {entityTypeLabel(batch.entity_type)}
                            </Badge>
                            <span className="text-sm text-text-muted">#{batch.id.replace("review:", "")}</span>
                          </div>
                          <div className="text-base font-semibold text-text-heading">
                            <Link
                              href={`/mod/batches/${encodeURIComponent(batch.id)}`}
                              className="underline hover:text-brand-primary"
                            >
                              {batch.title}
                            </Link>
                          </div>
                          {batch.description && <div className="text-sm text-text-muted">{batch.description}</div>}
                        </div>
                        <div className="flex flex-col items-end gap-2 shrink-0">
                          <div className="text-sm text-text-muted">{formatRelativeTime(batch.created_at)}</div>
                          <Button variant="primary" size="sm" href={`/mod/batches/${encodeURIComponent(batch.id)}`}>
                            Review Batch
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}

                  {/* Pending Single Contributions */}
                  {contributions.map((contrib) => (
                    <div
                      key={contrib.id}
                      className="block p-4 rounded-lg border border-border-default hover:border-border-strong transition-colors"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <Badge size="sm" shape="pill" variant="neutral">
                              {entityTypeLabel(contrib.entityType)}
                            </Badge>
                            <span className="text-sm text-text-muted">#{contrib.id.slice(0, 8)}</span>
                          </div>
                          <div className="text-base font-medium text-text-heading">
                            <ContributionEntityContext context={contrib.entityContext} />
                            <Link href={`/mod/contributions/${contrib.id}`} className="underline">
                              {contrib.editSummary || "Review contribution"}
                            </Link>
                          </div>
                          {contrib.contributor && (
                            <div className="text-sm text-text-muted">
                              Submitted by {contrib.contributor.display_name} ({contrib.contributor.contribution_count}{" "}
                              contributions)
                            </div>
                          )}
                        </div>
                        <div className="text-sm text-text-muted shrink-0">{formatRelativeTime(contrib.createdAt)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      </ContentPage.Body>
    </ContentPage>
  );
}

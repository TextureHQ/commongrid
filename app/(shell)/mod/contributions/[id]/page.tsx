"use client";

import { SignInButton } from "@clerk/nextjs";
import { Badge, Button, Card, Icon, Loader, PageLayout, TextArea } from "@texturehq/edges";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ContributionEntityContext } from "@/components/contributions/ContributionEntityContext";
import { ContributionValue } from "@/components/contributions/ContributionValue";
import { EntityReviewContextPanel } from "@/components/contributions/EntityReviewContextPanel";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import type { ContributionEntityContext as EntityContext } from "@/lib/mod/contribution-context";
import {
  type ContributionReviewContext,
  groupContributionChanges,
  isSafeHttpUrl,
  type ReviewContributor,
  type ReviewPreflightWarning,
} from "@/lib/mod/contribution-review-utils";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Contribution {
  entityContext?: EntityContext;
  reviewContext?: ContributionReviewContext;
  id: string;
  entityType: string;
  entitySlug: string;
  entityId: string;
  entityVersion: number;
  changeType: string | null;
  editSummary: string;
  status: string;
  sourceType: string;
  sourceUrl: string | null;
  sourceDate: string | null;
  autoFlagged?: boolean;
  flagReasons?: string[] | null;
  changes: Record<string, { old: unknown; new: unknown }>;
  createdAt: string;
  reviewedAt: string | null;
  moderatorComment: string | null;
  userId: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatSourceDate(dateStr: string): string {
  // Postgres `date` arrives as YYYY-MM-DD; parse as UTC noon so timezone offsets
  // never shift the displayed calendar day.
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  const d = match
    ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12))
    : new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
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

function sourceTypeLabel(sourceType: string): string {
  const labels: Record<string, string> = {
    eia_filing: "EIA Filing",
    utility_website: "Utility Website",
    state_puc: "State PUC",
    sec_filing: "SEC Filing",
    ferc_filing: "FERC Filing",
    news_article: "News Article",
    academic_paper: "Academic Paper",
    government_db: "Government Database",
    personal_observation: "Personal Observation",
    other: "Other",
  };
  return labels[sourceType] ?? sourceType.replace(/_/g, " ");
}

function changeTypeBadge(changeType: "create" | "update" | "delete") {
  switch (changeType) {
    case "create":
      return (
        <Badge size="sm" shape="pill" variant="info">
          New Record
        </Badge>
      );
    case "delete":
      return (
        <Badge size="sm" shape="pill" variant="error">
          Deletion Request
        </Badge>
      );
    default:
      return (
        <Badge size="sm" shape="pill" variant="neutral">
          Edit
        </Badge>
      );
  }
}

function statusBadge(status: string) {
  const config: Record<string, { variant: "success" | "warning" | "error" | "info" | "neutral"; label: string }> = {
    pending: { variant: "warning", label: "Pending" },
    approved: { variant: "success", label: "Approved" },
    auto_approved: { variant: "success", label: "Auto-Approved" },
    returned: { variant: "error", label: "Returned" },
    changes_requested: { variant: "info", label: "Changes Requested" },
    version_conflict: { variant: "neutral", label: "Version Conflict" },
    withdrawn: { variant: "neutral", label: "Withdrawn" },
  };
  const c = config[status] ?? { variant: "neutral" as const, label: status };
  return (
    <Badge size="sm" shape="pill" variant={c.variant}>
      {c.label}
    </Badge>
  );
}

function contributorRoleBadge(role: string) {
  switch (role) {
    case "admin":
      return (
        <Badge size="sm" shape="pill" variant="error">
          Admin
        </Badge>
      );
    case "moderator":
      return (
        <Badge size="sm" shape="pill" variant="info">
          Moderator
        </Badge>
      );
    case "trusted_contributor":
      return (
        <Badge size="sm" shape="pill" variant="success">
          Trusted Contributor
        </Badge>
      );
    default:
      return (
        <Badge size="sm" shape="pill" variant="neutral">
          Contributor
        </Badge>
      );
  }
}

function PreflightWarningsBanner({ warnings }: { warnings: ReviewPreflightWarning[] }) {
  if (warnings.length === 0) return null;

  return (
    <section className="space-y-2.5" aria-label="Preflight review warnings">
      {warnings.map((warning) => {
        const isError = warning.severity === "error";
        return (
          <div
            key={`${warning.code}-${warning.title}`}
            className={`rounded-lg border p-4 text-sm flex items-start gap-3 ${
              isError
                ? "bg-red-50 dark:bg-red-950/35 border-red-300 dark:border-red-800 text-red-950 dark:text-red-100"
                : "bg-amber-50 dark:bg-amber-950/35 border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100"
            }`}
          >
            <Icon
              name={isError ? "XCircle" : "Warning"}
              size={18}
              className={`shrink-0 mt-0.5 ${
                isError ? "text-red-600 dark:text-red-400" : "text-amber-600 dark:text-amber-400"
              }`}
            />
            <div className="min-w-0 space-y-1 flex-1">
              <div className="font-semibold">{warning.title}</div>
              <p className="text-sm opacity-90 break-words">{warning.message}</p>
              {warning.href && (
                <div className="pt-0.5">
                  <Link
                    href={warning.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium underline inline-flex items-center gap-1 hover:opacity-80"
                  >
                    <span>View {warning.linkLabel ?? "existing record"}</span>
                    <Icon name="ArrowSquareOut" size={13} />
                  </Link>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}

function ContributorSummary({
  contributor,
  isSelfSubmission,
}: {
  contributor: ReviewContributor | null;
  isSelfSubmission: boolean;
}) {
  if (!contributor) {
    return <div className="text-sm text-text-muted">Submitted by an unknown or deleted account</div>;
  }

  const totalTrackRecord =
    contributor.contributionCount > 0 || contributor.approvedCount > 0 || contributor.returnedCount > 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <Icon name="UserCircle" size={18} className="text-text-muted shrink-0" />
        <span className="text-base font-medium text-text-heading">{contributor.displayName}</span>
        {contributorRoleBadge(contributor.role)}
        {isSelfSubmission && (
          <Badge size="sm" shape="pill" variant="warning">
            Your submission
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap text-xs text-text-muted">
        {contributor.affiliation && (
          <>
            <span>{contributor.affiliation}</span>
            <span>·</span>
          </>
        )}
        {totalTrackRecord ? (
          <span>
            {contributor.approvedCount} approved · {contributor.returnedCount} returned ·{" "}
            {contributor.contributionCount} total contributions
          </span>
        ) : (
          <span>First contribution</span>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function ModerationReviewPage() {
  const params = useParams();
  const router = useRouter();
  const id = params?.id as string;
  const { user, isLoading: userLoading } = useCurrentUser();

  const [contribution, setContribution] = useState<Contribution | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const fetchContribution = useCallback(
    async (isRefresh = false) => {
      if (!id) return;
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const res = await fetch(`/api/v1/contributions/${id}`, { cache: "no-store" });
        if (!res.ok) {
          if (res.status === 404) throw new Error("Contribution not found");
          throw new Error("Failed to fetch contribution");
        }
        const json = await res.json();
        setContribution(json.data);
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [id]
  );

  useEffect(() => {
    fetchContribution(false);
  }, [fetchContribution]);

  const effectiveChangeType: "create" | "update" | "delete" = useMemo(() => {
    if (contribution?.reviewContext?.changeType) return contribution.reviewContext.changeType;
    if (contribution?.changeType === "create" || contribution?.changeType === "delete") {
      return contribution.changeType;
    }
    return "update";
  }, [contribution]);

  const groupedSections = useMemo(() => {
    if (!contribution) return [];
    return groupContributionChanges(contribution.entityType, contribution.changes ?? {});
  }, [contribution]);

  const resolvedOrganizationsById = useMemo(() => {
    const detail = contribution?.reviewContext?.entityDetail;
    return detail?.kind === "program" ? detail.resolvedOrganizationsById : undefined;
  }, [contribution]);

  const handleAction = async (action: "approve" | "return" | "request_changes") => {
    if (!contribution) return;

    // Validate comment requirements
    if ((action === "return" || action === "request_changes") && !comment.trim()) {
      setActionError(`A comment is required for '${action}' actions.`);
      return;
    }

    setActionLoading(action);
    setActionError(null);

    try {
      const res = await fetch(`/api/v1/mod/contributions/${contribution.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          comment: comment.trim() || undefined,
        }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: { message: res.statusText } }));
        throw new Error(errorData.error?.message || "Failed to submit review");
      }

      const json = await res.json();
      setContribution(json.data);
      setComment("");

      // Redirect back to dashboard after successful action.
      // router.refresh() invalidates the client-side Router Cache so the
      // dashboard remounts and refetches the queue instead of restoring the
      // stale pre-approval list (an approved item lingered until a manual hard
      // refresh — CG-243).
      router.refresh();
      router.push("/mod");
    } catch (err) {
      setActionError((err as Error).message);
    } finally {
      setActionLoading(null);
    }
  };

  // Show loader while user is loading
  if (userLoading || loading) {
    return (
      <PageLayout maxWidth={896}>
        <div className="flex items-center justify-center min-h-[60vh]">
          <Loader />
        </div>
      </PageLayout>
    );
  }

  // Show sign-in prompt if not authenticated
  if (!user) {
    return (
      <PageLayout maxWidth={896}>
        <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
          <Icon name="ShieldCheck" size={48} className="text-text-muted" />
          <h1 className="text-2xl font-semibold text-text-heading">Authentication Required</h1>
          <p className="text-text-muted">Please sign in to access this page.</p>
          <SignInButton mode="modal">
            <Button variant="primary">Sign In</Button>
          </SignInButton>
        </div>
      </PageLayout>
    );
  }

  // Show access denied if not admin/moderator
  if (user.role !== "admin" && user.role !== "moderator") {
    return (
      <PageLayout maxWidth={896}>
        <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
          <Icon name="ShieldSlash" size={48} className="text-text-muted" />
          <h1 className="text-2xl font-semibold text-text-heading">Access Denied</h1>
          <p className="text-text-muted">You need moderator or admin privileges to access this page.</p>
          <Button variant="secondary" href="/">
            Go Home
          </Button>
        </div>
      </PageLayout>
    );
  }

  // Show error state
  if (error || !contribution) {
    return (
      <PageLayout maxWidth={896}>
        <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
          <Icon name="XCircle" size={48} className="text-text-error" />
          <h1 className="text-2xl font-semibold text-text-heading">Error</h1>
          <p className="text-text-muted">{error || "Contribution not found"}</p>
          <Button variant="secondary" href="/mod">
            Back to Dashboard
          </Button>
        </div>
      </PageLayout>
    );
  }

  const canReview = contribution.status === "pending" || contribution.status === "changes_requested";
  const isSelfSubmission = Boolean(contribution.userId && user.id === contribution.userId);
  const preflightWarnings = contribution.reviewContext?.preflightWarnings ?? [];
  const blockingConflict = preflightWarnings.find(
    (w) =>
      w.severity === "error" && (w.code === "slug_conflict" || w.code === "id_conflict" || w.code === "entity_missing")
  );
  const approveDisabledReason = isSelfSubmission
    ? "You cannot approve your own contribution. Another moderator must review it."
    : blockingConflict
      ? blockingConflict.message
      : null;

  const deletionMeta =
    effectiveChangeType === "delete"
      ? ((contribution.changes?._deletion?.new ?? contribution.changes?._deletion) as
          | Record<string, unknown>
          | undefined)
      : undefined;

  return (
    <PageLayout maxWidth={896}>
      <div className="py-8 space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-2 min-w-0">
            <div className="flex items-center gap-2">
              <Button variant="icon" href="/mod" aria-label="Back to dashboard">
                <Icon name="ArrowLeft" size={20} />
              </Button>
              <h1 className="text-2xl sm:text-3xl font-semibold text-text-heading">Review Contribution</h1>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <Badge size="sm" shape="pill" variant="neutral">
                {entityTypeLabel(contribution.entityType)}
              </Badge>
              {changeTypeBadge(effectiveChangeType)}
              {statusBadge(contribution.status)}
              {contribution.autoFlagged && (
                <Badge size="sm" shape="pill" variant="warning">
                  Auto-Flagged
                </Badge>
              )}
              <span className="text-sm text-text-muted font-mono">#{contribution.id.slice(0, 8)}</span>
            </div>
          </div>

          <Button
            variant="secondary"
            size="sm"
            isDisabled={refreshing}
            onPress={() => fetchContribution(true)}
            className="flex items-center gap-1.5"
          >
            <Icon name="ArrowsClockwise" size={14} />
            <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
          </Button>
        </div>

        <ContributionEntityContext context={contribution.entityContext} />

        {/* Preflight Warnings & Conflicts */}
        <PreflightWarningsBanner warnings={preflightWarnings} />

        {/* Entity-Specific Context (e.g. Linked Utility & Existing Programs for Programs) */}
        <EntityReviewContextPanel detail={contribution.reviewContext?.entityDetail} />

        {/* Submission Summary, Contributor & Citation */}
        <Card>
          <div className="p-6 space-y-5">
            <div>
              <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1">Edit Summary</div>
              <div className="text-base text-text-body break-words">
                {contribution.editSummary || "No summary provided"}
              </div>
            </div>

            {contribution.autoFlagged && contribution.flagReasons && contribution.flagReasons.length > 0 && (
              <div className="rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700 p-3 text-sm text-amber-950 dark:text-amber-100">
                <div className="font-semibold mb-1">Auto-moderation flags</div>
                <ul className="list-disc pl-5 space-y-0.5 text-xs">
                  {contribution.flagReasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="pt-4 border-t border-border-default">
              <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1.5">Submitted By</div>
              <ContributorSummary
                contributor={contribution.reviewContext?.contributor ?? null}
                isSelfSubmission={isSelfSubmission}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-border-default">
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1">Source Type</div>
                <div className="text-sm text-text-body">{sourceTypeLabel(contribution.sourceType)}</div>
              </div>
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1">Source Date</div>
                <div className="text-sm text-text-body">
                  {contribution.sourceDate ? (
                    formatSourceDate(contribution.sourceDate)
                  ) : (
                    <span className="text-text-muted">Not specified</span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1">Submitted</div>
                <div className="text-sm text-text-body">{formatDate(contribution.createdAt)}</div>
              </div>
            </div>

            <div className="pt-4 border-t border-border-default">
              <div className="text-xs font-medium uppercase tracking-wider text-text-muted mb-1">Source URL</div>
              {isSafeHttpUrl(contribution.sourceUrl) ? (
                <a
                  href={contribution.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-brand-primary underline break-all inline-flex items-center gap-1 hover:opacity-80"
                >
                  <span>{contribution.sourceUrl}</span>
                  <Icon name="ArrowSquareOut" size={14} className="shrink-0" />
                </a>
              ) : contribution.sourceUrl ? (
                <div className="text-sm text-text-body break-all">{contribution.sourceUrl}</div>
              ) : (
                <div className="text-sm text-text-muted">No source URL provided</div>
              )}
            </div>
          </div>
        </Card>

        {/* Proposed Record / Changes */}
        <Card>
          <div className="p-6 space-y-6">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-xl font-semibold text-text-heading">
                {effectiveChangeType === "create"
                  ? `Proposed New ${entityTypeLabel(contribution.entityType)}`
                  : effectiveChangeType === "delete"
                    ? `Deletion Request`
                    : "Proposed Changes"}
              </h2>
              {effectiveChangeType === "create" && contribution.entitySlug && (
                <span className="text-xs font-mono text-text-muted break-all">slug: {contribution.entitySlug}</span>
              )}
            </div>

            {effectiveChangeType === "delete" ? (
              <div className="rounded-md border border-red-200 dark:border-red-800 bg-red-50/60 dark:bg-red-950/30 p-4 space-y-2 text-sm">
                <div className="font-semibold text-red-900 dark:text-red-200">
                  Soft-delete {entityTypeLabel(contribution.entityType)}
                </div>
                {deletionMeta ? (
                  <ContributionValue field="_deletion" value={deletionMeta} />
                ) : (
                  <p className="text-text-muted">No additional deletion details provided.</p>
                )}
              </div>
            ) : effectiveChangeType === "create" ? (
              <div className="space-y-6">
                {groupedSections.map((group) => (
                  <div key={group.section} className="space-y-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted border-b border-border-default pb-1.5">
                      {group.label}
                    </h3>
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {group.fields.map((item) => (
                        <div
                          key={item.field}
                          className="rounded-md border border-border-default bg-[var(--color-background-subtle)] p-3 space-y-1.5 min-w-0"
                        >
                          <dt className="flex items-center justify-between gap-2 text-xs font-medium text-text-muted">
                            <span>{item.displayName}</span>
                            {item.isCritical && (
                              <Badge size="sm" shape="pill" variant="warning">
                                Critical
                              </Badge>
                            )}
                          </dt>
                          <dd className="text-sm text-text-body min-w-0 break-words">
                            <ContributionValue
                              field={item.field}
                              value={item.new}
                              resolvedOrganizationsById={resolvedOrganizationsById}
                            />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-6">
                {groupedSections.map((group) => (
                  <div key={group.section} className="space-y-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted border-b border-border-default pb-1.5">
                      {group.label}
                    </h3>
                    <div className="space-y-4">
                      {group.fields.map((item) => (
                        <div key={item.field} className="border-l-4 border-border-brand pl-4">
                          <div className="flex items-center gap-2 mb-2 flex-wrap">
                            <span className="text-sm font-medium text-text-heading">{item.displayName}</span>
                            {item.isCritical && (
                              <Badge size="sm" shape="pill" variant="warning">
                                Critical
                              </Badge>
                            )}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-text-muted mb-1">Old Value</div>
                              <div className="text-sm text-text-body p-2.5 bg-[var(--color-background-subtle)] rounded border border-border-default break-words">
                                <ContributionValue
                                  field={item.field}
                                  value={item.old}
                                  resolvedOrganizationsById={resolvedOrganizationsById}
                                />
                              </div>
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-medium text-text-muted mb-1">New Value</div>
                              <div className="text-sm text-text-body p-2.5 bg-[var(--color-background-subtle)] rounded border border-border-brand break-words">
                                <ContributionValue
                                  field={item.field}
                                  value={item.new}
                                  resolvedOrganizationsById={resolvedOrganizationsById}
                                />
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>

        {/* Review Actions */}
        {canReview && (
          <Card>
            <div className="p-6 space-y-4">
              <h2 className="text-xl font-semibold text-text-heading">Moderator Review</h2>

              {approveDisabledReason && (
                <div className="p-3 rounded-md bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700 text-amber-950 dark:text-amber-100 text-sm">
                  {approveDisabledReason}
                </div>
              )}

              <TextArea
                id="comment"
                label={`Comment ${contribution.status === "changes_requested" ? "(required for return/reject)" : ""}`.trim()}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Add a comment explaining your decision..."
                rows={4}
              />

              {actionError && (
                <div className="p-3 rounded-md bg-[var(--color-background-error)] border border-[var(--color-border-error)] text-[var(--color-text-error)] text-sm">
                  {actionError}
                </div>
              )}

              <div className="flex items-center gap-3 flex-wrap">
                <Button
                  variant="primary"
                  onPress={() => handleAction("approve")}
                  isDisabled={Boolean(actionLoading) || Boolean(approveDisabledReason)}
                  className="flex items-center gap-2"
                >
                  {actionLoading === "approve" ? <Loader size={16} /> : <Icon name="CheckCircle" size={16} />}
                  Approve
                </Button>

                <Button
                  variant="secondary"
                  onPress={() => handleAction("request_changes")}
                  isDisabled={Boolean(actionLoading)}
                  className="flex items-center gap-2"
                >
                  {actionLoading === "request_changes" ? (
                    <Loader size={16} />
                  ) : (
                    <Icon name="ArrowBendUpLeft" size={16} />
                  )}
                  Request Changes
                </Button>

                <Button
                  variant="destructive"
                  onPress={() => handleAction("return")}
                  isDisabled={Boolean(actionLoading)}
                  className="flex items-center gap-2"
                >
                  {actionLoading === "return" ? <Loader size={16} /> : <Icon name="XCircle" size={16} />}
                  Reject
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/* Already Reviewed */}
        {!canReview && contribution.reviewedAt && (
          <Card>
            <div className="p-6 space-y-2">
              <div className="flex items-center gap-2">
                <Icon name="CheckCircle" size={20} className="text-text-success" />
                <h2 className="text-xl font-semibold text-text-heading">Already Reviewed</h2>
              </div>
              <div className="text-sm text-text-muted">Reviewed on {formatDate(contribution.reviewedAt)}</div>
              {contribution.moderatorComment && (
                <div className="mt-4 p-3 bg-[var(--color-background-subtle)] rounded border border-border-default">
                  <div className="text-sm font-medium text-text-heading mb-1">Moderator Comment</div>
                  <div className="text-sm text-text-body">{contribution.moderatorComment}</div>
                </div>
              )}
            </div>
          </Card>
        )}
      </div>
    </PageLayout>
  );
}

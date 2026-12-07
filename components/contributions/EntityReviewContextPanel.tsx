"use client";

import { Badge, Button, Card, Icon } from "@texturehq/edges";
import Link from "next/link";
import { useState } from "react";
import { formatCustomerCount, getSegmentLabel } from "@/lib/formatting";
import {
  type EntityReviewDetail,
  isSafeHttpUrl,
  type LinkedExistingProgram,
  type ProgramDuplicateMatchReason,
  type ProgramEntityReviewDetail,
  type ResolvedLinkedOrganization,
} from "@/lib/mod/contribution-review-utils";
import { ProgramOrganizationRoleLabel, ProgramStatusLabel } from "@/types/programs";

// ---------------------------------------------------------------------------
// Constants & Helpers
// ---------------------------------------------------------------------------

const INITIAL_PROGRAMS_SHOWN = 8;

function duplicateBadge(reason: ProgramDuplicateMatchReason) {
  switch (reason) {
    case "exact_slug":
      return (
        <Badge size="sm" shape="pill" variant="error">
          Slug collision
        </Badge>
      );
    case "exact_name":
      return (
        <Badge size="sm" shape="pill" variant="error">
          Exact name match
        </Badge>
      );
    case "same_website":
      return (
        <Badge size="sm" shape="pill" variant="warning">
          Same website
        </Badge>
      );
    case "similar_name":
      return (
        <Badge size="sm" shape="pill" variant="warning">
          Similar name
        </Badge>
      );
  }
}

function programStatusVariant(status: string): "success" | "warning" | "neutral" | "error" {
  switch (status) {
    case "ACTIVE":
      return "success";
    case "PAUSED":
    case "FULL":
    case "DRAFT":
      return "warning";
    case "ARCHIVED":
      return "neutral";
    default:
      return "neutral";
  }
}

function organizationRoleLabel(role: string): string {
  return (
    ProgramOrganizationRoleLabel[role as keyof typeof ProgramOrganizationRoleLabel] ??
    role
      .split("_")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ")
  );
}

function entityTypeBadgeLabel(entityType: ResolvedLinkedOrganization["entityType"]): string {
  switch (entityType) {
    case "utility":
      return "Utility";
    case "iso":
      return "ISO";
    case "rto":
      return "RTO";
    case "balancing_authority":
      return "Balancing Authority";
    default:
      return "Organization";
  }
}

function formatHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Program Context Panel
// ---------------------------------------------------------------------------

function LinkedOrganizationCard({ org }: { org: ResolvedLinkedOrganization }) {
  if (!org.resolved) {
    return (
      <div className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/30 p-4 space-y-1.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Icon name="Warning" size={16} className="text-amber-700 dark:text-amber-300 shrink-0" />
          <span className="font-mono text-sm font-medium text-text-heading break-all">{org.entityId}</span>
          <Badge size="sm" shape="pill" variant="info">
            {organizationRoleLabel(org.role)}
          </Badge>
          <Badge size="sm" shape="pill" variant="warning">
            Unresolved
          </Badge>
        </div>
        <p className="text-xs text-amber-900 dark:text-amber-200">
          No matching utility or grid operator was found for identifier{" "}
          <span className="font-mono">{org.entityId}</span>.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-md border border-border-default bg-[var(--color-background-subtle)] p-4 space-y-2.5">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            {org.href ? (
              <Link
                href={org.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-base font-semibold text-brand-primary underline hover:opacity-80 inline-flex items-center gap-1 break-words"
              >
                <span>{org.name}</span>
                <Icon name="ArrowSquareOut" size={14} className="shrink-0" />
              </Link>
            ) : (
              <span className="text-base font-semibold text-text-heading break-words">{org.name}</span>
            )}
            <Badge size="sm" shape="pill" variant="info">
              {organizationRoleLabel(org.role)}
            </Badge>
            <Badge size="sm" shape="pill" variant="neutral">
              {entityTypeBadgeLabel(org.entityType)}
            </Badge>
            {org.status && org.status !== "ACTIVE" && (
              <Badge size="sm" shape="pill" variant="warning">
                {org.status}
              </Badge>
            )}
          </div>
          {org.slug && <div className="text-xs font-mono text-text-muted break-all">{org.slug}</div>}
        </div>

        {isSafeHttpUrl(org.website) && (
          <a
            href={org.website}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-brand-primary underline hover:opacity-80 inline-flex items-center gap-1 shrink-0"
          >
            <span>{formatHostname(org.website)}</span>
            <Icon name="ArrowSquareOut" size={12} />
          </a>
        )}
      </div>

      {/* Key metadata grid for utilities */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-border-default text-xs">
        <div>
          <div className="text-text-muted">Jurisdiction</div>
          <div className="font-medium text-text-heading mt-0.5">{org.jurisdiction || "—"}</div>
        </div>
        <div>
          <div className="text-text-muted">Segment</div>
          <div className="font-medium text-text-heading mt-0.5">{org.segment ? getSegmentLabel(org.segment) : "—"}</div>
        </div>
        <div>
          <div className="text-text-muted">EIA ID</div>
          <div className="font-medium text-text-heading font-mono mt-0.5">{org.eiaId || "—"}</div>
        </div>
        <div>
          <div className="text-text-muted">Customers</div>
          <div className="font-medium text-text-heading mt-0.5">{formatCustomerCount(org.customerCount)}</div>
        </div>
      </div>
    </div>
  );
}

function ExistingProgramsList({ programs, total }: { programs: LinkedExistingProgram[]; total: number }) {
  const [expanded, setExpanded] = useState(false);

  const duplicateCount = programs.filter((p) => p.matchReason !== null).length;
  const visiblePrograms = expanded ? programs : programs.slice(0, INITIAL_PROGRAMS_SHOWN);
  const hiddenCount = programs.length - visiblePrograms.length;

  return (
    <div className="space-y-3 pt-4 border-t border-border-default">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-sm font-semibold text-text-heading">
            Existing Programs on Linked Organization{total === 1 ? "" : "s"}
          </h3>
          <Badge size="sm" shape="pill" variant="neutral">
            {total}
          </Badge>
          {duplicateCount > 0 && (
            <Badge size="sm" shape="pill" variant="warning">
              {duplicateCount} potential {duplicateCount === 1 ? "duplicate" : "duplicates"}
            </Badge>
          )}
        </div>
      </div>

      {programs.length === 0 ? (
        <p className="text-sm text-text-muted">
          No other active programs are currently linked to this organization in CommonGrid.
        </p>
      ) : (
        <>
          <ul className="divide-y divide-border-default rounded-md border border-border-default overflow-hidden">
            {visiblePrograms.map((program) => {
              const isMatch = program.matchReason !== null;
              return (
                <li
                  key={program.id}
                  className={`p-3 flex items-start justify-between gap-3 flex-wrap ${
                    isMatch ? "bg-amber-50/70 dark:bg-amber-950/30" : "bg-background-body"
                  }`}
                >
                  <div className="min-w-0 space-y-1 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      {program.href ? (
                        <Link
                          href={program.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-sm font-medium text-brand-primary underline hover:opacity-80 inline-flex items-center gap-1 break-words"
                        >
                          <span>{program.name}</span>
                          <Icon name="ArrowSquareOut" size={12} className="shrink-0" />
                        </Link>
                      ) : (
                        <span className="text-sm font-medium text-text-heading break-words">{program.name}</span>
                      )}
                      {program.matchReason && duplicateBadge(program.matchReason)}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-xs text-text-muted">
                      <span className="font-mono break-all">{program.slug}</span>
                      {isSafeHttpUrl(program.programWebsite) && (
                        <>
                          <span>·</span>
                          <a
                            href={program.programWebsite}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline hover:text-text-body break-all"
                          >
                            {formatHostname(program.programWebsite)}
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                  <Badge size="sm" shape="pill" variant={programStatusVariant(program.status)}>
                    {ProgramStatusLabel[program.status as keyof typeof ProgramStatusLabel] ?? program.status}
                  </Badge>
                </li>
              );
            })}
          </ul>

          {programs.length > INITIAL_PROGRAMS_SHOWN && (
            <div>
              <Button variant="secondary" size="sm" onPress={() => setExpanded((prev) => !prev)}>
                {expanded ? "Show fewer programs" : `Show ${hiddenCount} more program${hiddenCount === 1 ? "" : "s"}`}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ProgramReviewContextCard({ detail }: { detail: ProgramEntityReviewDetail }) {
  return (
    <Card>
      <div className="p-6 space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-lg font-semibold text-text-heading">Linked Utility &amp; Existing Programs</h2>
          {detail.hasAdministrator ? (
            <Badge size="sm" shape="pill" variant="success">
              Administrator linked
            </Badge>
          ) : (
            <Badge size="sm" shape="pill" variant="warning">
              Missing Administrator Utility
            </Badge>
          )}
        </div>

        {detail.organizations.length === 0 ? (
          <div className="rounded-md border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 p-4 text-sm text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <Icon name="Warning" size={18} className="shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">No utility or organization linked</div>
              <p className="mt-0.5 text-xs">
                This program submission does not link to an administering utility. Request changes so the contributor
                links the administering utility before approval.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {detail.organizations.map((org) => (
              <LinkedOrganizationCard key={`${org.entityId}-${org.role}`} org={org} />
            ))}
          </div>
        )}

        {detail.organizations.length > 0 && (
          <ExistingProgramsList programs={detail.existingPrograms} total={detail.totalExistingPrograms} />
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Extensible Panel Dispatcher
// ---------------------------------------------------------------------------

export function EntityReviewContextPanel({ detail }: { detail?: EntityReviewDetail | null }) {
  if (!detail) return null;

  switch (detail.kind) {
    case "program":
      return <ProgramReviewContextCard detail={detail} />;
    default:
      return null;
  }
}

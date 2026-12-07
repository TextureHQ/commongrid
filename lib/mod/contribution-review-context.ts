/**
 * Server-side hydration for the moderation review page (`/mod/contributions/[id]`).
 *
 * Composes:
 *  1. Contributor profile & track record (`users`).
 *  2. Generic preflight checks (slug/ID collisions on creates, missing entity
 *     or version conflicts on updates/deletes) before a moderator clicks Approve.
 *  3. An extensible entity-context registry (`ENTITY_REVIEW_HYDRATORS`) so each
 *     entity type can enrich the review screen with domain-specific context.
 */

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { balancingAuthorities, isos, programs, rtos, users, utilities } from "@/lib/db/schema";
import { resolveEntityHref } from "@/lib/entity-href";
import { getEntityTable, normalizeChanges } from "./apply-contribution";
import {
  type ContributionReviewContext,
  classifyProgramDuplicate,
  DUPLICATE_MATCH_PRIORITY,
  type EntityReviewDetail,
  type LinkedExistingProgram,
  normalizeOrganizationRefs,
  type ProgramEntityReviewDetail,
  type ResolvedLinkedOrganization,
  type ReviewContributor,
  type ReviewPreflightWarning,
} from "./contribution-review-utils";
import { detectChangeType } from "./detect-change-type";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ReviewableContributionRow {
  id: string;
  userId: string | null;
  entityType: string;
  entityId: string;
  entitySlug: string;
  entityVersion: number;
  changeType: string | null;
  status: string;
  changes: unknown;
}

interface EntityReviewHydrationInput {
  db: ReturnType<typeof getDb>;
  contribution: ReviewableContributionRow;
  changeType: "create" | "update" | "delete";
  normalizedChanges: Record<string, { old: unknown; new: unknown }>;
  // biome-ignore lint/suspicious/noExplicitAny: Entity row shape varies by entityType
  currentEntity: Record<string, any> | null;
  isReviewable: boolean;
}

type EntityReviewDetailHydrator = (input: EntityReviewHydrationInput) => Promise<{
  detail: EntityReviewDetail | null;
  warnings: ReviewPreflightWarning[];
}>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// biome-ignore lint/suspicious/noExplicitAny: Drizzle table shape varies per entity
function tableHasColumn(table: any, columnProp: string): boolean {
  return Boolean(table && typeof table === "object" && table[columnProp] !== undefined);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

async function hydrateContributor(
  db: ReturnType<typeof getDb>,
  userId: string | null
): Promise<ReviewContributor | null> {
  if (!userId) return null;

  const [row] = await db
    .select({
      id: users.id,
      displayName: users.displayName,
      role: users.role,
      avatarUrl: users.avatarUrl,
      affiliation: users.affiliation,
      contributionCount: users.contributionCount,
      approvedCount: users.approvedCount,
      returnedCount: users.returnedCount,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return row ?? null;
}

async function runGenericPreflightChecks(
  db: ReturnType<typeof getDb>,
  contribution: ReviewableContributionRow,
  changeType: "create" | "update" | "delete",
  // biome-ignore lint/suspicious/noExplicitAny: Entity row shape varies by entityType
  currentEntity: Record<string, any> | null,
  // biome-ignore lint/suspicious/noExplicitAny: Drizzle table shape varies per entity
  entityTable: any
): Promise<ReviewPreflightWarning[]> {
  const warnings: ReviewPreflightWarning[] = [];
  if (!entityTable) return warnings;

  if (changeType === "create") {
    if (currentEntity) {
      const href = resolveEntityHref(
        contribution.entityType,
        contribution.entityType === "transmission_line" ? currentEntity.id : currentEntity.slug
      );
      warnings.push({
        code: "id_conflict",
        severity: "error",
        title: "Entity ID already exists",
        message: `Cannot approve: a ${contribution.entityType.replace(/_/g, " ")} with ID "${contribution.entityId}" already exists.`,
        href,
        linkLabel: asNonEmptyString(currentEntity.name) ?? currentEntity.slug ?? currentEntity.id,
      });
    }

    // Check slug uniqueness across all rows (including soft-deleted ones, which
    // still hold the Postgres UNIQUE constraint on slug).
    if (tableHasColumn(entityTable, "slug") && contribution.entitySlug) {
      const [existingBySlug] = await db
        .select({
          id: entityTable.id,
          slug: entityTable.slug,
          name: tableHasColumn(entityTable, "name") ? entityTable.name : sql<string | null>`NULL`,
        })
        .from(entityTable)
        .where(eq(entityTable.slug, contribution.entitySlug))
        .limit(1);

      if (existingBySlug && existingBySlug.id !== contribution.entityId) {
        const href = resolveEntityHref(
          contribution.entityType,
          contribution.entityType === "transmission_line" ? existingBySlug.id : existingBySlug.slug
        );
        const existingName = asNonEmptyString(existingBySlug.name) ?? existingBySlug.slug;
        warnings.push({
          code: "slug_conflict",
          severity: "error",
          title: "Slug collision — approving will fail",
          message: `A ${contribution.entityType.replace(/_/g, " ")} with slug "${contribution.entitySlug}" already exists (${existingName}). Reject or request changes instead of approving.`,
          href,
          linkLabel: existingName,
        });
      }
    }
    return warnings;
  }

  // Update or delete
  if (!currentEntity) {
    warnings.push({
      code: "entity_missing",
      severity: "error",
      title: "Target entity not found",
      message: `Cannot approve: ${contribution.entityType.replace(/_/g, " ")} "${contribution.entityId}" no longer exists in the database.`,
    });
    return warnings;
  }

  if (tableHasColumn(entityTable, "version")) {
    const currentVersion = typeof currentEntity.version === "number" ? currentEntity.version : 0;
    if (currentVersion !== contribution.entityVersion) {
      warnings.push({
        code: "version_conflict",
        severity: "error",
        title: "Version conflict detected",
        message: `This entity is currently at v${currentVersion}, but the contribution was submitted against v${contribution.entityVersion}. Approving will mark it as a version conflict.`,
      });
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------------
// Program entity review hydrator
// ---------------------------------------------------------------------------

async function resolveOrganizations(
  db: ReturnType<typeof getDb>,
  refs: Array<{ entityId: string; role: string }>
): Promise<Map<string, Omit<ResolvedLinkedOrganization, "role" | "entityId">>> {
  const uniqueIds = [...new Set(refs.map((r) => r.entityId).filter(Boolean))];
  const resolved = new Map<string, Omit<ResolvedLinkedOrganization, "role" | "entityId">>();
  if (uniqueIds.length === 0) return resolved;

  // 1. Utilities (most common — matched by slug or id)
  const matchedUtilities = await db
    .select({
      id: utilities.id,
      slug: utilities.slug,
      name: utilities.name,
      jurisdiction: utilities.jurisdiction,
      segment: utilities.segment,
      status: utilities.status,
      eiaId: utilities.eiaId,
      customerCount: utilities.customerCount,
      website: utilities.website,
    })
    .from(utilities)
    .where(or(inArray(utilities.slug, uniqueIds), inArray(utilities.id, uniqueIds)));

  for (const u of matchedUtilities) {
    const entry: Omit<ResolvedLinkedOrganization, "role" | "entityId"> = {
      resolved: true,
      entityType: "utility",
      id: u.id,
      slug: u.slug,
      name: u.name,
      href: resolveEntityHref("utility", u.slug),
      jurisdiction: u.jurisdiction ?? null,
      segment: u.segment ?? null,
      status: u.status ?? null,
      eiaId: u.eiaId ?? null,
      customerCount: u.customerCount ?? null,
      website: u.website ?? null,
    };
    if (uniqueIds.includes(u.slug)) resolved.set(u.slug, entry);
    if (uniqueIds.includes(u.id)) resolved.set(u.id, entry);
  }

  // 2. Fallback to ISO / RTO / Balancing Authority for grid-operator-run programs
  const remaining = uniqueIds.filter((id) => !resolved.has(id));
  if (remaining.length > 0) {
    const [matchedIsos, matchedRtos, matchedBas] = await Promise.all([
      db
        .select({ id: isos.id, slug: isos.slug, name: isos.name, website: isos.website })
        .from(isos)
        .where(or(inArray(isos.slug, remaining), inArray(isos.id, remaining))),
      db
        .select({ id: rtos.id, slug: rtos.slug, name: rtos.name, website: rtos.website })
        .from(rtos)
        .where(or(inArray(rtos.slug, remaining), inArray(rtos.id, remaining))),
      db
        .select({
          id: balancingAuthorities.id,
          slug: balancingAuthorities.slug,
          name: balancingAuthorities.name,
          website: balancingAuthorities.website,
        })
        .from(balancingAuthorities)
        .where(or(inArray(balancingAuthorities.slug, remaining), inArray(balancingAuthorities.id, remaining))),
    ]);

    const registerOperators = (
      entityType: "iso" | "rto" | "balancing_authority",
      rows: Array<{ id: string; slug: string; name: string; website: string | null }>
    ) => {
      for (const row of rows) {
        const entry: Omit<ResolvedLinkedOrganization, "role" | "entityId"> = {
          resolved: true,
          entityType,
          id: row.id,
          slug: row.slug,
          name: row.name,
          href: resolveEntityHref(entityType, row.slug),
          jurisdiction: null,
          segment: null,
          status: null,
          eiaId: null,
          customerCount: null,
          website: row.website ?? null,
        };
        if (remaining.includes(row.slug) && !resolved.has(row.slug)) resolved.set(row.slug, entry);
        if (remaining.includes(row.id) && !resolved.has(row.id)) resolved.set(row.id, entry);
      }
    };

    registerOperators("iso", matchedIsos);
    registerOperators("rto", matchedRtos);
    registerOperators("balancing_authority", matchedBas);
  }

  return resolved;
}

async function hydrateProgramReviewDetail(input: EntityReviewHydrationInput): Promise<{
  detail: ProgramEntityReviewDetail;
  warnings: ReviewPreflightWarning[];
}> {
  const { db, contribution, changeType, normalizedChanges, currentEntity, isReviewable } = input;
  const warnings: ReviewPreflightWarning[] = [];

  // Active organizations for the program (proposed value if present, else existing row).
  const activeOrgRefs =
    normalizedChanges.organizations !== undefined
      ? normalizeOrganizationRefs(normalizedChanges.organizations.new)
      : normalizeOrganizationRefs(currentEntity?.organizations);

  // Also resolve any previous organizations so before/after diffs show linked names too.
  const oldOrgRefs =
    normalizedChanges.organizations !== undefined ? normalizeOrganizationRefs(normalizedChanges.organizations.old) : [];

  const resolvedMap = await resolveOrganizations(db, [...activeOrgRefs, ...oldOrgRefs]);

  const toResolvedOrg = (ref: { entityId: string; role: string }): ResolvedLinkedOrganization => {
    const match = resolvedMap.get(ref.entityId);
    if (match) {
      return { entityId: ref.entityId, role: ref.role, ...match };
    }
    return {
      entityId: ref.entityId,
      role: ref.role,
      resolved: false,
      entityType: null,
      id: null,
      slug: null,
      name: null,
      href: null,
      jurisdiction: null,
      segment: null,
      status: null,
      eiaId: null,
      customerCount: null,
      website: null,
    };
  };

  const organizations = activeOrgRefs.map(toResolvedOrg);
  const resolvedOrganizationsById: Record<string, ResolvedLinkedOrganization> = {};
  for (const ref of [...activeOrgRefs, ...oldOrgRefs]) {
    if (!resolvedOrganizationsById[ref.entityId]) {
      resolvedOrganizationsById[ref.entityId] = toResolvedOrg(ref);
    }
  }

  const hasAdministrator = organizations.some((o) => o.role === "ADMINISTRATOR");

  if (isReviewable && changeType !== "delete") {
    if (!hasAdministrator) {
      warnings.push({
        code: "missing_administrator_utility",
        severity: "warning",
        title: "No Administrator Utility linked",
        message:
          "Every program should be linked to an administering utility or grid operator. Request changes so the contributor links the administering utility.",
      });
    }

    for (const org of organizations) {
      if (!org.resolved) {
        warnings.push({
          code: "unresolved_organization",
          severity: "warning",
          title: "Unresolved organization reference",
          message: `Organization identifier "${org.entityId}" (${org.role}) does not match any existing utility or grid operator in CommonGrid.`,
        });
      }
    }
  }

  // Gather all keys (raw entityId + resolved slug + resolved id) to find existing
  // programs linked to any of these organizations.
  const orgQueryKeys = [
    ...new Set(organizations.flatMap((o) => [o.entityId, o.slug, o.id].filter((v): v is string => Boolean(v)))),
  ];

  let existingPrograms: LinkedExistingProgram[] = [];
  if (orgQueryKeys.length > 0) {
    const orgPredicates = orgQueryKeys.map(
      (key) =>
        sql`(${programs.organizations} @> ${JSON.stringify([{ entityId: key }])}::jsonb OR ${programs.organizations} @> ${JSON.stringify([key])}::jsonb)`
    );

    const rows = await db
      .select({
        id: programs.id,
        slug: programs.slug,
        name: programs.name,
        status: programs.status,
        programWebsite: programs.programWebsite,
      })
      .from(programs)
      .where(and(isNull(programs.deletedAt), or(...orgPredicates)));

    const proposedName = asNonEmptyString(normalizedChanges.name?.new) ?? asNonEmptyString(currentEntity?.name);
    const proposedWebsite =
      asNonEmptyString(normalizedChanges.program_website?.new) ??
      asNonEmptyString(normalizedChanges.programWebsite?.new) ??
      asNonEmptyString(currentEntity?.programWebsite);
    const proposedSlug = changeType === "create" ? contribution.entitySlug : null;

    existingPrograms = rows
      .filter((row) => changeType === "create" || row.id !== contribution.entityId)
      .map((row): LinkedExistingProgram => {
        const matchReason = classifyProgramDuplicate(
          { name: proposedName, slug: proposedSlug, website: proposedWebsite },
          row
        );
        return {
          id: row.id,
          slug: row.slug,
          name: row.name,
          status: row.status,
          href: resolveEntityHref("program", row.slug),
          programWebsite: row.programWebsite ?? null,
          matchReason,
        };
      })
      .sort((a, b) => {
        const aPrio = a.matchReason ? DUPLICATE_MATCH_PRIORITY[a.matchReason] : 99;
        const bPrio = b.matchReason ? DUPLICATE_MATCH_PRIORITY[b.matchReason] : 99;
        if (aPrio !== bPrio) return aPrio - bPrio;
        return a.name.localeCompare(b.name);
      });

    if (isReviewable && changeType === "create") {
      const duplicates = existingPrograms.filter((p) => p.matchReason !== null);
      if (duplicates.length > 0) {
        const top = duplicates[0];
        const summaryNames = duplicates
          .slice(0, 3)
          .map((d) => `"${d.name}"`)
          .join(", ");
        warnings.push({
          code: "possible_duplicate_program",
          severity: "warning",
          title:
            duplicates.length === 1
              ? "Possible duplicate program on linked utility"
              : `${duplicates.length} possible duplicate programs on linked utility`,
          message: `The linked organization already has ${duplicates.length === 1 ? "a matching program" : "matching programs"}: ${summaryNames}. Check the existing programs below before approving.`,
          href: top.href,
          linkLabel: top.name,
        });
      }
    }
  }

  return {
    detail: {
      kind: "program",
      organizations,
      resolvedOrganizationsById,
      hasAdministrator,
      existingPrograms,
      totalExistingPrograms: existingPrograms.length,
    },
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Extensible Entity Review Hydrator Registry
// ---------------------------------------------------------------------------

const ENTITY_REVIEW_HYDRATORS: Partial<Record<string, EntityReviewDetailHydrator>> = {
  program: hydrateProgramReviewDetail,
};

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function buildContributionReviewContext(
  contribution: ReviewableContributionRow
): Promise<ContributionReviewContext> {
  const db = getDb();
  const changeType = detectChangeType(contribution);
  const normalizedChanges = normalizeChanges(contribution.changes);
  const isReviewable = contribution.status === "pending" || contribution.status === "changes_requested";

  const entityTable = getEntityTable(contribution.entityType);

  const [contributor, currentEntityRows] = await Promise.all([
    hydrateContributor(db, contribution.userId),
    entityTable
      ? db.select().from(entityTable).where(eq(entityTable.id, contribution.entityId)).limit(1)
      : Promise.resolve([]),
  ]);

  // biome-ignore lint/suspicious/noExplicitAny: Entity row shape varies by entityType
  const currentEntity = (currentEntityRows[0] as Record<string, any> | undefined) ?? null;

  const genericWarnings = isReviewable
    ? await runGenericPreflightChecks(db, contribution, changeType, currentEntity, entityTable)
    : [];

  const hydrator = ENTITY_REVIEW_HYDRATORS[contribution.entityType];
  let entityDetail: EntityReviewDetail | null = null;
  let entityWarnings: ReviewPreflightWarning[] = [];

  if (hydrator) {
    const hydrated = await hydrator({
      db,
      contribution,
      changeType,
      normalizedChanges,
      currentEntity,
      isReviewable,
    });
    entityDetail = hydrated.detail;
    entityWarnings = hydrated.warnings;
  }

  return {
    changeType,
    contributor,
    preflightWarnings: [...genericWarnings, ...entityWarnings],
    entityDetail,
  };
}

/**
 * Client-safe types and pure helpers for entity-aware contribution moderation review.
 *
 * Kept free of database/server imports so both API route hydrators and client
 * review components share one canonical contract for field ordering, section
 * grouping, URL safety, and duplicate detection.
 */

import { editableFieldDefinitions } from "@/lib/community-editable-fields/definitions";

// ---------------------------------------------------------------------------
// Shared Review Context Types
// ---------------------------------------------------------------------------

export interface ReviewContributor {
  id: string;
  displayName: string;
  role: string;
  avatarUrl: string | null;
  affiliation: string | null;
  contributionCount: number;
  approvedCount: number;
  returnedCount: number;
}

export type PreflightWarningCode =
  | "slug_conflict"
  | "id_conflict"
  | "version_conflict"
  | "entity_missing"
  | "missing_administrator_utility"
  | "possible_duplicate_program"
  | "unresolved_organization";

export interface ReviewPreflightWarning {
  code: PreflightWarningCode;
  severity: "error" | "warning";
  title: string;
  message: string;
  href?: string | null;
  linkLabel?: string | null;
}

export interface ResolvedLinkedOrganization {
  entityId: string;
  role: string;
  resolved: boolean;
  entityType: "utility" | "iso" | "rto" | "balancing_authority" | null;
  id: string | null;
  slug: string | null;
  name: string | null;
  href: string | null;
  jurisdiction: string | null;
  segment: string | null;
  status: string | null;
  eiaId: string | null;
  customerCount: number | null;
  website: string | null;
}

export type ProgramDuplicateMatchReason = "exact_slug" | "exact_name" | "same_website" | "similar_name";

export interface LinkedExistingProgram {
  id: string;
  slug: string;
  name: string;
  status: string;
  href: string | null;
  programWebsite: string | null;
  matchReason: ProgramDuplicateMatchReason | null;
}

export interface ProgramEntityReviewDetail {
  kind: "program";
  organizations: ResolvedLinkedOrganization[];
  resolvedOrganizationsById: Record<string, ResolvedLinkedOrganization>;
  hasAdministrator: boolean;
  existingPrograms: LinkedExistingProgram[];
  totalExistingPrograms: number;
}

/**
 * Discriminated union of entity-specific moderation context payloads.
 * Extend this union (and ENTITY_REVIEW_HYDRATORS + EntityReviewContextPanel)
 * as additional entity types gain custom moderation panels.
 */
export type EntityReviewDetail = ProgramEntityReviewDetail;

export interface ContributionReviewContext {
  changeType: "create" | "update" | "delete";
  contributor: ReviewContributor | null;
  preflightWarnings: ReviewPreflightWarning[];
  entityDetail: EntityReviewDetail | null;
}

// ---------------------------------------------------------------------------
// Organization normalization
// ---------------------------------------------------------------------------

export interface NormalizedOrganizationRef {
  entityId: string;
  role: string;
}

/**
 * Normalize `organizations` values from either structured `{ entityId, role }`
 * objects or legacy bare slug strings into a uniform array.
 */
export function normalizeOrganizationRefs(raw: unknown): NormalizedOrganizationRef[] {
  if (!Array.isArray(raw)) return [];

  const result: NormalizedOrganizationRef[] = [];
  for (const item of raw) {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const record = item as Record<string, unknown>;
      const entityId = typeof record.entityId === "string" ? record.entityId.trim() : "";
      const role = typeof record.role === "string" && record.role.trim() ? record.role.trim() : "ADMINISTRATOR";
      if (entityId) {
        result.push({ entityId, role });
      }
    } else if (typeof item === "string" && item.trim()) {
      result.push({ entityId: item.trim(), role: "ADMINISTRATOR" });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// URL helpers
// ---------------------------------------------------------------------------

/** True only for http(s) URLs so user-supplied citations cannot inject javascript: links. */
export function isSafeHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Normalize a URL for duplicate comparison (strip scheme, www., trailing slash, query/hash). */
export function normalizeUrlForMatch(url: string | null | undefined): string | null {
  if (!isSafeHttpUrl(url)) return null;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, "");
    return `${host}${path}`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Program duplicate detection
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set(["the", "and", "for", "of", "in", "to", "a", "an", "program"]);

function normalizeNameText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function singularizeWord(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function normalizedTokens(value: string): string[] {
  return normalizeNameText(value)
    .split(" ")
    .filter((token) => token.length > 0 && !STOP_WORDS.has(token))
    .map(singularizeWord);
}

/**
 * Classify how strongly an existing program matches a proposed program.
 * Ordered from strongest to weakest: exact_slug > exact_name > same_website > similar_name.
 */
export function classifyProgramDuplicate(
  proposed: { name?: string | null; slug?: string | null; website?: string | null },
  existing: { name: string; slug: string; programWebsite?: string | null }
): ProgramDuplicateMatchReason | null {
  const proposedSlug = proposed.slug?.trim().toLowerCase() || "";
  if (proposedSlug && existing.slug.trim().toLowerCase() === proposedSlug) {
    return "exact_slug";
  }

  const proposedNameNorm = proposed.name ? normalizeNameText(proposed.name) : "";
  const existingNameNorm = normalizeNameText(existing.name);

  if (proposedNameNorm && existingNameNorm && proposedNameNorm === existingNameNorm) {
    return "exact_name";
  }

  const proposedUrl = normalizeUrlForMatch(proposed.website);
  const existingUrl = normalizeUrlForMatch(existing.programWebsite);
  if (proposedUrl && existingUrl && proposedUrl === existingUrl) {
    return "same_website";
  }

  if (proposedNameNorm && existingNameNorm) {
    const proposedTokens = normalizedTokens(proposed.name ?? "");
    const existingTokens = normalizedTokens(existing.name);

    if (proposedTokens.length > 0 && existingTokens.length > 0) {
      // Exact match after singularization & stop-word stripping (e.g. "Peak Time Rebates" vs "Peak Time Rebate").
      if (proposedTokens.join(" ") === existingTokens.join(" ")) {
        return "similar_name";
      }

      // Substring containment for sufficiently descriptive names.
      const minLen = Math.min(proposedNameNorm.length, existingNameNorm.length);
      if (minLen >= 6 && (proposedNameNorm.includes(existingNameNorm) || existingNameNorm.includes(proposedNameNorm))) {
        return "similar_name";
      }

      // Token Jaccard similarity >= 0.65 catches slight wording variations.
      const proposedSet = new Set(proposedTokens);
      const existingSet = new Set(existingTokens);
      let intersection = 0;
      for (const token of proposedSet) {
        if (existingSet.has(token)) intersection += 1;
      }
      const union = proposedSet.size + existingSet.size - intersection;
      if (union > 0 && intersection / union >= 0.65) {
        return "similar_name";
      }
    }
  }

  return null;
}

export const DUPLICATE_MATCH_PRIORITY: Record<ProgramDuplicateMatchReason, number> = {
  exact_slug: 0,
  exact_name: 1,
  same_website: 2,
  similar_name: 3,
};

// ---------------------------------------------------------------------------
// Field sectioning & ordering
// ---------------------------------------------------------------------------

const SECTION_LABELS: Record<string, string> = {
  basic: "Basic Information",
  organizations: "Organizations & Associations",
  overview: "Overview & Notes",
  attributes: "Program Attributes",
  metrics: "Capacity & Metrics",
  dates: "Schedule & Dates",
  location: "Location",
  technical: "Technical Details",
  regulatory: "Regulatory",
  infrastructure: "Infrastructure",
  financials: "Financials",
  contact: "Links & Contact",
  other: "Other Fields",
};

const SECTION_ORDER: Record<string, number> = {
  basic: 0,
  organizations: 1,
  overview: 2,
  attributes: 3,
  metrics: 4,
  dates: 5,
  location: 6,
  technical: 7,
  regulatory: 8,
  infrastructure: 9,
  financials: 10,
  contact: 11,
  other: 99,
};

/** Supplemental labels/sections for fields not yet registered in community_editable_fields. */
const EXTRA_FIELD_META: Record<string, { displayName: string; section: string; isCritical?: boolean }> = {
  organizations: { displayName: "Linked Organizations", section: "organizations", isCritical: true },
  regions: { displayName: "Regions", section: "location" },
  compensation_tiers: { displayName: "Compensation Tiers", section: "attributes" },
  program_season: { displayName: "Program Season", section: "dates" },
  variants: { displayName: "Program Variants", section: "attributes" },
  parent_id: { displayName: "Parent Organization", section: "organizations", isCritical: true },
  successor_id: { displayName: "Successor Utility", section: "organizations", isCritical: true },
};

export interface GroupedContributionField {
  field: string;
  displayName: string;
  isCritical: boolean;
  old: unknown;
  new: unknown;
}

export interface GroupedContributionSection {
  section: string;
  label: string;
  fields: GroupedContributionField[];
}

function camelToSnake(value: string): string {
  return value.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

export function formatFallbackFieldName(field: string): string {
  return camelToSnake(field)
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Group and order a contribution's `changes` map according to the canonical
 * `editableFieldDefinitions` sections and field order, instead of arbitrary
 * Postgres JSONB key order.
 */
export function groupContributionChanges(
  entityType: string,
  changes: Record<string, { old: unknown; new: unknown }>
): GroupedContributionSection[] {
  const defs = editableFieldDefinitions.filter((d) => d.entityType === entityType);
  const metaByField = new Map<string, { displayName: string; section: string; isCritical: boolean; order: number }>();

  defs.forEach((def, index) => {
    metaByField.set(def.fieldName, {
      displayName: def.displayName,
      section: def.section ?? "other",
      isCritical: def.isCritical,
      order: index,
    });
  });

  const sections = new Map<string, Array<GroupedContributionField & { order: number }>>();

  for (const [field, change] of Object.entries(changes)) {
    const snakeField = camelToSnake(field);
    const defMeta = metaByField.get(field) ?? metaByField.get(snakeField);
    const extraMeta = EXTRA_FIELD_META[field] ?? EXTRA_FIELD_META[snakeField];

    const section = defMeta?.section ?? extraMeta?.section ?? "other";
    const displayName = defMeta?.displayName ?? extraMeta?.displayName ?? formatFallbackFieldName(field);
    const isCritical = defMeta?.isCritical ?? extraMeta?.isCritical ?? false;
    const order = defMeta?.order ?? (extraMeta ? 500 : 1000);

    const list = sections.get(section) ?? [];
    list.push({
      field,
      displayName,
      isCritical,
      old: change.old,
      new: change.new,
      order,
    });
    sections.set(section, list);
  }

  return [...sections.entries()]
    .sort(([a], [b]) => (SECTION_ORDER[a] ?? 50) - (SECTION_ORDER[b] ?? 50) || a.localeCompare(b))
    .map(([section, fields]) => ({
      section,
      label: SECTION_LABELS[section] ?? formatFallbackFieldName(section),
      fields: fields
        .sort((a, b) => a.order - b.order || a.displayName.localeCompare(b.displayName))
        .map(({ order: _order, ...rest }) => rest),
    }));
}

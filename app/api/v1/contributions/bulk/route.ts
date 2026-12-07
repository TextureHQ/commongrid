/**
 * POST /api/v1/contributions/bulk — Submit a bulk contribution / changeset
 *
 * Allows contributors and third-party systems to submit multiple entity edits
 * grouped together under a changeset for moderation review.
 *
 * Requires authentication (Clerk user or authenticated contributor).
 */

import { and, eq, or, sql } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { corsHeaders } from "@/lib/api/cors";
import { ApiError } from "@/lib/api/errors";
import { generateRequestId, withErrorHandling, withRequestId, withTiming } from "@/lib/api/middleware";
import { jsonResponse } from "@/lib/api/response";
import type { RouteContext } from "@/lib/api/types";
import { requireCurrentUser } from "@/lib/auth";
import { describeInvalidEnumValue, findInvalidEnumValues } from "@/lib/community-editable-fields/validate-enum-values";
import { absoluteUrl } from "@/lib/config/app-url";
import { getDb } from "@/lib/db/client";
import { changesets, contributions, entityLocks, users } from "@/lib/db/schema";
import { isKnockConfigured } from "@/lib/knock/client";
import { triggerContributionSubmitted, triggerModNewContribution } from "@/lib/knock/workflows";
import { EDIT_SUMMARY_MIN_LENGTH, getEntityTable } from "@/lib/mod/apply-contribution";

const VALID_ENTITY_TYPES = [
  "utility",
  "power_plant",
  "ev_station",
  "territory",
  "transmission_line",
  "pricing_node",
  "iso",
  "rto",
  "balancing_authority",
  "region",
  "program",
] as const;

const VALID_SOURCE_TYPES = [
  "eia_filing",
  "utility_website",
  "state_puc",
  "sec_filing",
  "ferc_filing",
  "news_article",
  "academic_paper",
  "government_db",
  "personal_observation",
  "other",
] as const;

type EntityType = (typeof VALID_ENTITY_TYPES)[number];

function tableHasSlugColumn(table: unknown): boolean {
  return !!table && typeof table === "object" && (table as Record<string, unknown>).slug !== undefined;
}

const bulkItemSchema = z.strictObject({
  entity_type: z.enum(VALID_ENTITY_TYPES),
  entity_id: z.string().min(1),
  entity_version: z.number().int(),
  edit_summary: z.string().optional(),
  source_type: z.enum(VALID_SOURCE_TYPES).optional(),
  source_url: z.string().url().optional().nullable(),
  source_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  changes: z.record(z.string(), z.unknown()),
  geometry_change_type: z.string().optional().nullable(),
  change_type: z.enum(["create", "update", "delete"]).optional().default("update"),
});

const bulkSubmissionSchema = z.strictObject({
  title: z.string().min(5).max(255).optional(),
  description: z.string().max(2000).optional().nullable(),
  edit_summary: z.string().min(EDIT_SUMMARY_MIN_LENGTH).optional(),
  source_type: z.enum(VALID_SOURCE_TYPES).optional(),
  source_url: z.string().url().optional().nullable(),
  source_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable(),
  items: z.array(bulkItemSchema).min(1).max(500),
});

interface ValidatedBulkItem {
  item: z.infer<typeof bulkItemSchema>;
  resolvedEntityId: string;
  entitySlug: string;
  entityState: string | null;
  normalizedChanges: Record<string, { old: unknown; new: unknown }>;
  summary: string;
  sourceType: string;
  sourceUrl?: string | null;
  sourceDate?: string | null;
}

async function handlePost(req: Request, ctx: RouteContext) {
  const user = await requireCurrentUser();

  // Check if user is banned
  if (user.bannedAt) {
    const now = new Date();
    if (!user.bannedUntil || user.bannedUntil > now) {
      throw new ApiError("FORBIDDEN", "Your account is currently suspended and cannot submit contributions.");
    }
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError("BAD_REQUEST", "Request body must be valid JSON");
  }

  const parseResult = bulkSubmissionSchema.safeParse(body);
  if (!parseResult.success) {
    throw new ApiError("VALIDATION_ERROR", "Invalid bulk submission payload", {
      details: parseResult.error.format(),
    });
  }

  const {
    title,
    description,
    edit_summary: defaultSummary,
    source_type: defaultSourceType,
    source_url: defaultSourceUrl,
    source_date: defaultSourceDate,
    items,
  } = parseResult.data;

  const db = getDb();

  // Validate each item
  const validatedItems: ValidatedBulkItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const summary = item.edit_summary?.trim() || defaultSummary?.trim();
    if (!summary || summary.length < EDIT_SUMMARY_MIN_LENGTH) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Item at index ${i} requires an edit_summary of at least ${EDIT_SUMMARY_MIN_LENGTH} characters.`,
        { field: `items[${i}].edit_summary` }
      );
    }

    const sourceType = item.source_type || defaultSourceType;
    if (!sourceType) {
      throw new ApiError("VALIDATION_ERROR", `Item at index ${i} requires a source_type.`, {
        field: `items[${i}].source_type`,
      });
    }

    const sourceUrl = item.source_url !== undefined ? item.source_url : defaultSourceUrl;
    const sourceDate = item.source_date !== undefined ? item.source_date : defaultSourceDate;

    // Check enum validity
    const invalidEnums = findInvalidEnumValues(item.entity_type, item.changes);
    if (invalidEnums.length > 0) {
      const [first] = invalidEnums;
      throw new ApiError("VALIDATION_ERROR", `Item at index ${i}: ${describeInvalidEnumValue(first)}`, {
        field: `items[${i}].changes.${first.field}`,
      });
    }

    // Entity existence and lock check
    const entityTable = getEntityTable(item.entity_type as EntityType);
    const isCreate = item.change_type === "create";
    let entity: Record<string, unknown> | null = null;
    let entitySlug: string;
    let entityState: string | null = null;
    let resolvedEntityId = item.entity_id;

    if (isCreate) {
      const nameField =
        item.changes.name ||
        (item.changes.name as { new?: unknown })?.new ||
        item.changes.stationName ||
        item.changes.station_name;
      if (!nameField || typeof nameField !== "string") {
        throw new ApiError("VALIDATION_ERROR", `Item at index ${i}: name is required for creating a new entity.`, {
          field: `items[${i}].changes.name`,
        });
      }
      const { slugify } = await import("@/lib/slugify");
      entitySlug = slugify(nameField);
      entityState = ((item.changes.state as { new?: unknown })?.new || item.changes.state || null) as string | null;
    } else {
      const matchesSlug = tableHasSlugColumn(entityTable);
      [entity] = await db
        .select()
        .from(entityTable)
        .where(
          matchesSlug
            ? or(eq(entityTable.id, item.entity_id), eq(entityTable.slug, item.entity_id))
            : eq(entityTable.id, item.entity_id)
        )
        .limit(1);

      if (!entity) {
        throw new ApiError("NOT_FOUND", `Item at index ${i}: Entity ${item.entity_type}/${item.entity_id} not found.`);
      }

      resolvedEntityId = (entity.id as string) ?? item.entity_id;
      entitySlug = (entity.slug as string) ?? (entity.id as string) ?? item.entity_id;
      entityState = (entity.state as string) ?? ((entity.jurisdiction as string)?.split(",")[0]?.trim() || null);

      // Lock check
      const [lock] = await db
        .select()
        .from(entityLocks)
        .where(
          and(
            eq(entityLocks.entityType, item.entity_type),
            resolvedEntityId === item.entity_id
              ? eq(entityLocks.entityId, resolvedEntityId)
              : or(eq(entityLocks.entityId, resolvedEntityId), eq(entityLocks.entityId, item.entity_id)),
            sql`(${entityLocks.expiresAt} IS NULL OR ${entityLocks.expiresAt} > NOW())`
          )
        )
        .limit(1);

      if (lock) {
        if (lock.lockLevel === "fully_locked") {
          throw new ApiError(
            "FORBIDDEN",
            `Item at index ${i}: This entity is locked and cannot be edited by community contributors.`
          );
        }
        if (lock.lockLevel === "semi_locked" && user.role === "contributor") {
          throw new ApiError(
            "FORBIDDEN",
            `Item at index ${i}: This entity is semi-locked. Only trusted contributors and moderators can edit it.`
          );
        }
      }
    }

    // Normalize changes
    const normalizedChanges: Record<string, { old: unknown; new: unknown }> = {};
    for (const [key, value] of Object.entries(item.changes)) {
      if (
        value !== null &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        "new" in (value as Record<string, unknown>)
      ) {
        normalizedChanges[key] = value as { old: unknown; new: unknown };
      } else {
        const oldValue = entity ? (entity[key] ?? null) : null;
        normalizedChanges[key] = { old: oldValue, new: value };
      }
    }

    validatedItems.push({
      item,
      resolvedEntityId,
      entitySlug,
      entityState,
      normalizedChanges,
      summary,
      sourceType,
      sourceUrl,
      sourceDate,
    });
  }

  const changesetTitle = title || defaultSummary || `Bulk update (${items.length} items)`;

  // Insert changeset and contributions inside transaction
  const result = await db.transaction(async (tx) => {
    const [changeset] = await tx
      .insert(changesets)
      .values({
        userId: user.id,
        title: changesetTitle,
        description: description ?? null,
        status: "submitted",
        contributionCount: validatedItems.length,
        submittedAt: new Date(),
      })
      .returning();

    const createdContributions = [];

    for (const v of validatedItems) {
      const [contribution] = await tx
        .insert(contributions)
        .values({
          userId: user.id,
          changesetId: changeset.id,
          entityType: v.item.entity_type,
          entityId: v.resolvedEntityId,
          entityVersion: v.item.entity_version,
          entitySlug: v.entitySlug,
          entityState: v.entityState,
          changes: v.normalizedChanges,
          geometryChangeType: v.item.geometry_change_type ?? null,
          editSummary: v.summary,
          sourceType: v.sourceType,
          sourceUrl: v.sourceUrl ?? null,
          sourceDate: v.sourceDate ? v.sourceDate : null,
          status: "pending",
          changeType: v.item.change_type ?? "update",
        })
        .returning();

      createdContributions.push(contribution);
    }

    return { changeset, contributions: createdContributions };
  });

  // Notification for moderators
  if (isKnockConfigured()) {
    const moderators = await db
      .select({ id: users.id })
      .from(users)
      .where(sql`${users.role} IN ('moderator', 'admin')`);

    const moderatorIds = moderators.map((m) => m.id);

    if (moderatorIds.length > 0 && result.contributions.length > 0) {
      const firstContrib = result.contributions[0];
      void triggerModNewContribution(
        moderatorIds,
        {
          contributionId: firstContrib.id,
          contributorId: user.id,
          contributorName: user.displayName,
          entityType: firstContrib.entityType,
          entitySlug: firstContrib.entitySlug,
          contributionUrl: absoluteUrl(`/mod/contributions/${firstContrib.id}`),
          changeType: "update",
          fieldSummary: `${changesetTitle} (${result.contributions.length} items)`,
        },
        firstContrib.id
      );
    }

    void triggerContributionSubmitted(
      user.id,
      {
        contributionId: result.changeset.id,
        entityType: "batch",
        entitySlug: result.changeset.id,
        entityUrl: absoluteUrl("/contributions"),
        contributionUrl: absoluteUrl("/contributions"),
      },
      `${result.changeset.id}-submitted`
    );
  }

  return jsonResponse(
    {
      data: {
        changeset: result.changeset,
        contributions: result.contributions,
        total: result.contributions.length,
      },
    },
    201,
    { ...corsHeaders(), "X-Request-Id": ctx.requestId }
  );
}

const postHandler = withRequestId(withErrorHandling(withTiming(handlePost)));

export async function POST(req: NextRequest) {
  return postHandler(req, { requestId: generateRequestId() });
}

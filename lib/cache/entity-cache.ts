/**
 * Entity API cache tagging and on-demand CDN + Next.js invalidation.
 *
 * Vercel's Edge CDN reads the `Vercel-Cache-Tag` response header (comma-
 * separated) and purges matching entries via `@vercel/functions`'s
 * `dangerouslyDeleteByTag` / `invalidateByTag`. Next.js's `revalidateTag` only
 * purges Next.js's Data Cache — it does not purge Route Handler responses
 * cached at the edge via `Cache-Control: s-maxage=...`.
 *
 * Every mutable entity detail/list endpoint should tag its responses with
 * {@link cacheTagHeaders}, and every write path that mutates entity rows
 * (contribution approvals, batch approvals, `/api/revalidate`) should call
 * {@link purgeEntityCache} or {@link purgeCacheTags}.
 */

import { dangerouslyDeleteByTag } from "@vercel/functions";
import { revalidatePath, revalidateTag } from "next/cache";

/**
 * Shared edge cache policy for mutable entity detail endpoints.
 *
 * 5-minute edge cache + 1-hour stale-while-revalidate balances read offload
 * with fast recovery even if an out-of-band DB update skips tag purging;
 * in-band contribution approvals purge immediately via `Vercel-Cache-Tag`.
 */
export const ENTITY_DETAIL_CACHE_CONTROL = "public, s-maxage=300, stale-while-revalidate=3600";

interface EntityTagSpec {
  singular: string;
  collection: string;
  hasVersions?: boolean;
}

const ENTITY_TAG_SPECS: Record<string, EntityTagSpec> = {
  utility: { singular: "utility", collection: "utilities", hasVersions: true },
  power_plant: { singular: "power-plant", collection: "power-plants", hasVersions: true },
  ev_station: { singular: "ev-station", collection: "ev-stations", hasVersions: true },
  program: { singular: "program", collection: "programs", hasVersions: true },
  pricing_node: { singular: "pricing-node", collection: "pricing-nodes", hasVersions: true },
  transmission_line: { singular: "transmission-line", collection: "transmission-lines" },
  rate_structure: { singular: "rate", collection: "rates" },
  substation: { singular: "substation", collection: "substations" },
  iso: { singular: "iso", collection: "isos", hasVersions: true },
  rto: { singular: "rto", collection: "rtos", hasVersions: true },
  balancing_authority: { singular: "balancing-authority", collection: "balancing-authorities", hasVersions: true },
  region: { singular: "region", collection: "regions", hasVersions: true },
  territory: { singular: "territory", collection: "territories" },
};

function normalizeTag(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const trimmed = tag.trim();
  // Vercel treats commas as tag delimiters in `Vercel-Cache-Tag`.
  if (!trimmed || trimmed.includes(",")) return null;
  return trimmed;
}

function dedupeTags(tags: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

/**
 * Build both `Cache-Tag` (preserved as the primary single tag for backwards
 * compatibility) and `Vercel-Cache-Tag` (comma-separated list read by Vercel's
 * Edge CDN for tag-based purging).
 */
export function cacheTagHeaders(
  primaryTag: string,
  extraTags: (string | null | undefined)[] = []
): Record<string, string> {
  const allTags = dedupeTags([primaryTag, ...extraTags]);
  if (allTags.length === 0) return {};
  return {
    "Cache-Tag": allTags[0],
    "Vercel-Cache-Tag": allTags.join(","),
  };
}

/**
 * Compute all CDN / Next.js cache tags affected when an entity changes.
 */
export function entityCacheTags(
  entityType: string,
  slugOrId?: string | null,
  extraIds: (string | null | undefined)[] = []
): string[] {
  const spec = ENTITY_TAG_SPECS[entityType];
  const tags: string[] = ["changelog", "search"];

  if (!spec) {
    return tags;
  }

  tags.push(spec.collection);

  const identifiers = dedupeTags([slugOrId, ...extraIds]);
  for (const id of identifiers) {
    tags.push(`${spec.singular}:${id}`);
    if (spec.hasVersions) {
      tags.push(`${spec.singular}:${id}:versions`);
    }
  }

  return dedupeTags(tags);
}

/**
 * Purge one or more cache tags across both Vercel's Edge CDN (foreground
 * delete so the next request fetches fresh data immediately) and Next.js's
 * Data Cache. Never throws: cache purge failures are logged so an already-
 * committed database write never surfaces as a 500.
 */
export async function purgeCacheTags(tags: string | string[]): Promise<void> {
  const list = dedupeTags(Array.isArray(tags) ? tags : [tags]);
  if (list.length === 0) return;

  try {
    await dangerouslyDeleteByTag(list);
  } catch (err) {
    console.error("[cache] Vercel CDN tag deletion failed:", list, err);
  }

  for (const tag of list) {
    try {
      revalidateTag(tag);
    } catch {
      // Outside Next.js request context (e.g. unit tests or standalone scripts).
    }
  }
}

/**
 * Purge all cached API responses and derived views affected by a mutation to
 * one entity row (e.g. contribution approval).
 */
export async function purgeEntityCache(
  entityType: string,
  slugOrId?: string | null,
  extraIds: (string | null | undefined)[] = []
): Promise<void> {
  const tags = entityCacheTags(entityType, slugOrId, extraIds);
  await purgeCacheTags(tags);

  try {
    revalidatePath("/changelog");
  } catch {
    // Outside Next.js request context (e.g. unit tests).
  }
}

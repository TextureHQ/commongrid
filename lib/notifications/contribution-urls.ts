/**
 * Canonical URL builders for contribution and entity notification emails.
 *
 * Historically, submission/review notification code interpolated
 * `/${entityType}s/${slug}` (producing dead links like `/utilitys/...`) and
 * `/contributions/${id}` (a route that does not exist — the contributor
 * dashboard lives at `/contributions`), and passed relative paths straight to
 * Knock email templates.
 *
 * Every outbound notification URL passes through these helpers so emails
 * always contain valid, absolute links to live routes — including retries of
 * previously persisted notification rows.
 */

import { absoluteUrl } from "@/lib/config/app-url";
import { resolveEntityHref } from "@/lib/entity-href";

export const CONTRIBUTIONS_DASHBOARD_PATH = "/contributions";

/**
 * Relative path for a linkable entity, or `null` if the entity has no detail
 * page (e.g. territories, regions).
 */
export function resolveNotificationEntityPath(
  entityType: string | null | undefined,
  entitySlugOrId: string | null | undefined
): string | null {
  if (!entityType || !entitySlugOrId) return null;
  return resolveEntityHref(entityType, entitySlugOrId);
}

/**
 * Absolute URL for an entity in an email/notification. Falls back to the
 * contributions dashboard when the entity has no standalone detail route.
 */
export function resolveContributionEntityUrl(
  entityType: string | null | undefined,
  entitySlugOrId: string | null | undefined,
  fallbackUrl?: string | null
): string {
  const canonicalPath = resolveNotificationEntityPath(entityType, entitySlugOrId);
  if (canonicalPath) {
    return absoluteUrl(canonicalPath);
  }
  if (fallbackUrl?.trim()) {
    return absoluteUrl(fallbackUrl);
  }
  return absoluteUrl(CONTRIBUTIONS_DASHBOARD_PATH);
}

/**
 * Absolute URL for a contributor's contribution view.
 *
 * Moderator review links (`/mod/contributions/...`) are preserved and
 * absolutized; dead `/contributions/<id>` links are normalized to
 * `/contributions`.
 */
export function resolveContributorContributionUrl(rawUrl?: string | null): string {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return absoluteUrl(CONTRIBUTIONS_DASHBOARD_PATH);
  }

  // Extract pathname if an absolute URL was supplied so legacy
  // `https://.../contributions/<id>` values are normalized too.
  let pathname = trimmed;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      pathname = new URL(trimmed).pathname;
    } catch {
      return absoluteUrl(CONTRIBUTIONS_DASHBOARD_PATH);
    }
  }

  // `/contributions/<id>` does not exist; send contributors to their dashboard.
  if (/^\/contributions\/[^/]+\/?$/.test(pathname)) {
    return absoluteUrl(CONTRIBUTIONS_DASHBOARD_PATH);
  }

  return absoluteUrl(trimmed);
}

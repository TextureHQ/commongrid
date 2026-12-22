/**
 * Canonical application URL resolution.
 *
 * Production was emitting links like `undefined/contributions/<id>` because
 * `process.env.NEXT_PUBLIC_APP_URL` is not set in Vercel. This helper provides
 * a guaranteed-absolute fallback chain so notification and email URLs are never
 * relative and never contain the literal string "undefined".
 */

/**
 * Returns the canonical absolute base URL for the CommonGrid deployment.
 *
 * Precedence:
 * 1. `process.env.NEXT_PUBLIC_APP_URL` (trimmed, trailing slashes stripped,
 *    must start with `http://` or `https://`).
 * 2. In production (`VERCEL_ENV === "production"`), prefer
 *    `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` when valid, else
 *    `https://commongrid.info` — never the ephemeral deployment-hash
 *    `VERCEL_URL` (which can sit behind deployment protection).
 * 3. Outside production (previews), `https://${process.env.VERCEL_URL}` when
 *    set and sane.
 * 4. Hardcoded fallback `https://commongrid.info`.
 */
export function getAppUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (raw && (raw.startsWith("http://") || raw.startsWith("https://"))) {
    return raw.replace(/\/+$/, "");
  }

  if (process.env.VERCEL_ENV === "production") {
    const prodUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
    if (prodUrl && !prodUrl.includes("undefined") && !prodUrl.startsWith("http")) {
      return `https://${prodUrl.replace(/\/+$/, "")}`;
    }
    return "https://commongrid.info";
  }

  const vercelUrl = process.env.VERCEL_URL?.trim();
  if (vercelUrl && !vercelUrl.includes("undefined") && !vercelUrl.startsWith("http")) {
    return `https://${vercelUrl.replace(/\/+$/, "")}`;
  }

  return "https://commongrid.info";
}

/**
 * Joins the canonical base URL with a path, normalizing leading slashes.
 * Already-absolute `http://` / `https://` URLs are returned unchanged.
 */
export function absoluteUrl(path: string): string {
  const trimmed = path.trim();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  const base = getAppUrl();
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return `${base}${normalized}`;
}

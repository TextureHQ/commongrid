/**
 * Self-service developer API key scope allowlist and validation.
 *
 * Self-service developer keys (created via POST /api/v1/developer/keys or
 * updated via PATCH /api/v1/developer/keys/:id) are strictly read-only.
 * Privileged scopes such as `cache:revalidate` or `*:*` must never be
 * assignable through self-service endpoints — they are provisioned
 * server-side only.
 */

import { ApiError } from "./errors";

export const VALID_DEVELOPER_SCOPES = [
  "utilities:read",
  "power_plants:read",
  "ev_stations:read",
  "territories:read",
  "transmission_lines:read",
  "pricing_nodes:read",
  "programs:read",
  "*:read",
] as const;

export type DeveloperScope = (typeof VALID_DEVELOPER_SCOPES)[number];

const VALID_DEVELOPER_SCOPE_SET = new Set<string>(VALID_DEVELOPER_SCOPES);

export function isValidDeveloperScope(scope: unknown): scope is DeveloperScope {
  return typeof scope === "string" && VALID_DEVELOPER_SCOPE_SET.has(scope);
}

/**
 * Validate and deduplicate a self-service developer API key scopes payload.
 * Throws `ApiError("VALIDATION_ERROR", ...)` if `scopes` is not a non-empty
 * array or contains any value outside `VALID_DEVELOPER_SCOPES`.
 */
export function validateDeveloperScopes(scopes: unknown): DeveloperScope[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new ApiError("VALIDATION_ERROR", "scopes must be a non-empty array.", { field: "scopes" });
  }

  const normalized: DeveloperScope[] = [];
  const seen = new Set<DeveloperScope>();

  for (const scope of scopes) {
    if (!isValidDeveloperScope(scope)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Invalid scope "${String(scope)}". Valid scopes: ${VALID_DEVELOPER_SCOPES.join(", ")}`,
        { field: "scopes" }
      );
    }
    if (!seen.has(scope)) {
      seen.add(scope);
      normalized.push(scope);
    }
  }

  return normalized;
}

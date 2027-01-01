import { describe, expect, it } from "vitest";

import { hasScope } from "../auth";
import { isValidDeveloperScope, VALID_DEVELOPER_SCOPES, validateDeveloperScopes } from "../developer-scopes";
import { ApiError } from "../errors";

describe("VALID_DEVELOPER_SCOPES invariant", () => {
  it("contains only read-only scopes", () => {
    for (const scope of VALID_DEVELOPER_SCOPES) {
      expect(scope.endsWith(":read")).toBe(true);
    }
  });

  it("never grants cache:revalidate or write/delete actions", () => {
    const allAllowed = [...VALID_DEVELOPER_SCOPES];
    expect(hasScope(allAllowed, "cache", "revalidate")).toBe(false);
    expect(hasScope(allAllowed, "utilities", "write")).toBe(false);
    expect(hasScope(allAllowed, "utilities", "delete")).toBe(false);
    expect(hasScope(allAllowed, "admin", "api-keys")).toBe(false);
  });
});

describe("isValidDeveloperScope", () => {
  it("accepts every scope in VALID_DEVELOPER_SCOPES", () => {
    for (const scope of VALID_DEVELOPER_SCOPES) {
      expect(isValidDeveloperScope(scope)).toBe(true);
    }
  });

  it("rejects wildcard and privileged scopes", () => {
    expect(isValidDeveloperScope("*:*")).toBe(false);
    expect(isValidDeveloperScope("cache:revalidate")).toBe(false);
    expect(isValidDeveloperScope("cache:*")).toBe(false);
    expect(isValidDeveloperScope("*:revalidate")).toBe(false);
    expect(isValidDeveloperScope("utilities:write")).toBe(false);
    expect(isValidDeveloperScope("utilities:*")).toBe(false);
    expect(isValidDeveloperScope("admin:api-keys")).toBe(false);
  });

  it("rejects non-string values", () => {
    expect(isValidDeveloperScope(null)).toBe(false);
    expect(isValidDeveloperScope(undefined)).toBe(false);
    expect(isValidDeveloperScope(123)).toBe(false);
    expect(isValidDeveloperScope({ scope: "*:read" })).toBe(false);
  });
});

describe("validateDeveloperScopes", () => {
  it("returns normalized unique scopes for valid input", () => {
    expect(validateDeveloperScopes(["utilities:read", "programs:read", "utilities:read"])).toEqual([
      "utilities:read",
      "programs:read",
    ]);
    expect(validateDeveloperScopes(["*:read"])).toEqual(["*:read"]);
  });

  it("rejects non-array or empty array", () => {
    for (const bad of [[], null, undefined, "*:read", {}]) {
      expect(() => validateDeveloperScopes(bad)).toThrow(ApiError);
      try {
        validateDeveloperScopes(bad);
      } catch (err) {
        expect(err).toBeInstanceOf(ApiError);
        expect((err as ApiError).code).toBe("VALIDATION_ERROR");
        expect((err as ApiError).status).toBe(400);
      }
    }
  });

  it.each([
    [["*:*"]],
    [["cache:revalidate"]],
    [["cache:*"]],
    [["*:revalidate"]],
    [["utilities:read", "*:*"]],
    [["utilities:write"]],
    [[123]],
    [[null]],
    [[""]],
  ])("rejects invalid scope list %j", (scopes) => {
    expect(() => validateDeveloperScopes(scopes)).toThrow(ApiError);
    try {
      validateDeveloperScopes(scopes);
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).code).toBe("VALIDATION_ERROR");
      expect((err as ApiError).status).toBe(400);
    }
  });
});

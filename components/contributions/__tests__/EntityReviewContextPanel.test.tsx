// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgramEntityReviewDetail } from "@/lib/mod/contribution-review-utils";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@texturehq/edges", () => {
  const Container = ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  );
  return {
    Card: Container,
    Badge: ({ children }: { children?: ReactNode }) => <span data-testid="badge">{children}</span>,
    Icon: () => null,
    Button: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
      <button type="button" onClick={onPress}>
        {children}
      </button>
    ),
  };
});

import { ContributionValue } from "../ContributionValue";
import { EntityReviewContextPanel } from "../EntityReviewContextPanel";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("EntityReviewContextPanel (Program)", () => {
  it("renders resolved utility metadata, existing programs, duplicate badges, and expands long lists", async () => {
    const existingPrograms = [
      {
        id: "p1",
        slug: "peak-time-rebates",
        name: "Peak Time Rebates",
        status: "ACTIVE",
        href: "/explore/programs/peak-time-rebates",
        programWebsite: "https://portlandgeneral.com/ptr",
        matchReason: "exact_slug" as const,
      },
      {
        id: "p2",
        slug: "pge-peak-time-rebate",
        name: "Peak Time Rebate",
        status: "ACTIVE",
        href: "/explore/programs/pge-peak-time-rebate",
        programWebsite: null,
        matchReason: "similar_name" as const,
      },
      ...Array.from({ length: 8 }, (_, idx) => ({
        id: `extra-${idx}`,
        slug: `pge-program-${idx}`,
        name: `PGE Program ${idx + 1}`,
        status: "ACTIVE",
        href: `/explore/programs/pge-program-${idx}`,
        programWebsite: null,
        matchReason: null,
      })),
    ];

    const detail: ProgramEntityReviewDetail = {
      kind: "program",
      hasAdministrator: true,
      organizations: [
        {
          entityId: "portland-general-electric-or-1",
          role: "ADMINISTRATOR",
          resolved: true,
          entityType: "utility",
          id: "util-pge",
          slug: "portland-general-electric-or-1",
          name: "Portland General Electric",
          href: "/grid-operators/portland-general-electric-or-1",
          jurisdiction: "OR",
          segment: "INVESTOR_OWNED_UTILITY",
          status: "ACTIVE",
          eiaId: "15248",
          customerCount: 930000,
          website: "https://portlandgeneral.com",
        },
      ],
      resolvedOrganizationsById: {},
      existingPrograms,
      totalExistingPrograms: existingPrograms.length,
    };

    await act(async () => root.render(<EntityReviewContextPanel detail={detail} />));

    expect(container.textContent).toContain("Portland General Electric");
    expect(container.textContent).toContain("15248");
    expect(container.textContent).toContain("930,000");
    expect(container.textContent).toContain("Slug collision");
    expect(container.textContent).toContain("Similar name");
    expect(container.textContent).toContain("2 potential duplicates");

    const utilityLink = [...container.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Portland General Electric")
    );
    expect(utilityLink?.getAttribute("href")).toBe("/grid-operators/portland-general-electric-or-1");

    // Collapsed by default to 8 rows; 2 hidden
    expect(container.textContent).not.toContain("PGE Program 8");
    const showMoreButton = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Show 2 more programs")
    );
    expect(showMoreButton).toBeDefined();

    await act(async () => showMoreButton?.click());
    expect(container.textContent).toContain("PGE Program 8");
  });

  it("warns loudly when no utility is linked to a program", async () => {
    const detail: ProgramEntityReviewDetail = {
      kind: "program",
      hasAdministrator: false,
      organizations: [],
      resolvedOrganizationsById: {},
      existingPrograms: [],
      totalExistingPrograms: 0,
    };

    await act(async () => root.render(<EntityReviewContextPanel detail={detail} />));

    expect(container.textContent).toContain("Missing Administrator Utility");
    expect(container.textContent).toContain("No utility or organization linked");
  });
});

describe("ContributionValue organization links", () => {
  it("renders resolved organizations as links and flags unresolved identifiers", async () => {
    await act(async () =>
      root.render(
        <ContributionValue
          field="organizations"
          value={[
            { entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" },
            { entityId: "unknown-org", role: "IMPLEMENTER" },
          ]}
          resolvedOrganizationsById={{
            "portland-general-electric-or-1": {
              entityId: "portland-general-electric-or-1",
              role: "ADMINISTRATOR",
              resolved: true,
              entityType: "utility",
              id: "u1",
              slug: "portland-general-electric-or-1",
              name: "Portland General Electric",
              href: "/grid-operators/portland-general-electric-or-1",
              jurisdiction: "OR",
              segment: "INVESTOR_OWNED_UTILITY",
              status: "ACTIVE",
              eiaId: "15248",
              customerCount: 930000,
              website: null,
            },
            "unknown-org": {
              entityId: "unknown-org",
              role: "IMPLEMENTER",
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
            },
          }}
        />
      )
    );

    const link = container.querySelector("a");
    expect(link?.textContent).toBe("Portland General Electric");
    expect(link?.getAttribute("href")).toBe("/grid-operators/portland-general-electric-or-1");
    expect(container.textContent).toContain("unknown-org");
    expect(container.textContent).toContain("Unresolved");
  });
});

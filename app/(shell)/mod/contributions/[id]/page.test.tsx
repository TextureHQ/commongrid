// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockPush = vi.fn();
const mockRefresh = vi.fn();
let currentUser = { id: "mod-1", role: "moderator" };

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "901dba04-ab6a-4e3b-9a8d-0fea09acc064" }),
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children: ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@clerk/nextjs", () => ({
  SignInButton: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/hooks/useCurrentUser", () => ({
  useCurrentUser: () => ({ user: currentUser, isLoading: false }),
}));

vi.mock("@texturehq/edges", () => {
  const Container = ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  );
  return {
    PageLayout: Container,
    Card: Container,
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Icon: () => null,
    Loader: () => <span>Loading…</span>,
    TextArea: ({
      value,
      onChange,
      placeholder,
    }: {
      value: string;
      onChange: (e: { target: { value: string } }) => void;
      placeholder?: string;
    }) => <textarea value={value} placeholder={placeholder} onChange={(e) => onChange(e)} />,
    Button: ({
      children,
      onPress,
      isDisabled,
      href,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      isDisabled?: boolean;
      href?: string;
    }) =>
      href ? (
        <a href={href}>{children}</a>
      ) : (
        <button type="button" disabled={isDisabled} onClick={onPress}>
          {children}
        </button>
      ),
  };
});

import ModerationReviewPage from "./page";

let container: HTMLDivElement;
let root: Root;

function makeProgramCreatePayload(overrides: Record<string, unknown> = {}) {
  return {
    id: "901dba04-ab6a-4e3b-9a8d-0fea09acc064",
    entityType: "program",
    entitySlug: "peak-time-rebates",
    entityId: "new-prog-id",
    entityVersion: 0,
    changeType: "create",
    editSummary: "Added new program: Peak Time Rebates for Portland General Electric",
    status: "pending",
    sourceType: "utility_website",
    sourceUrl: "https://portlandgeneral.com/save-money/peak-time-rebates",
    sourceDate: "2026-10-20",
    changes: {
      program_website: { old: null, new: "https://portlandgeneral.com/save-money/peak-time-rebates" },
      name: { old: null, new: "Peak Time Rebates" },
      organizations: {
        old: null,
        new: [{ entityId: "portland-general-electric-or-1", role: "ADMINISTRATOR" }],
      },
    },
    createdAt: "2026-10-20T12:00:00.000Z",
    reviewedAt: null,
    moderatorComment: null,
    userId: "contrib-1",
    entityContext: {
      name: "Peak Time Rebates",
      href: null,
      availability: "new",
    },
    reviewContext: {
      changeType: "create",
      contributor: {
        id: "contrib-1",
        displayName: "Jane Contributor",
        role: "trusted_contributor",
        avatarUrl: null,
        affiliation: "Oregon Energy Lab",
        contributionCount: 8,
        approvedCount: 7,
        returnedCount: 1,
      },
      preflightWarnings: [
        {
          code: "slug_conflict",
          severity: "error",
          title: "Slug collision — approving will fail",
          message: 'A program with slug "peak-time-rebates" already exists (Peak Time Rebates).',
          href: "/explore/programs/peak-time-rebates",
          linkLabel: "Peak Time Rebates",
        },
      ],
      entityDetail: {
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
        resolvedOrganizationsById: {
          "portland-general-electric-or-1": {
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
        },
        existingPrograms: [
          {
            id: "dd2d5666",
            slug: "peak-time-rebates",
            name: "Peak Time Rebates",
            status: "ACTIVE",
            href: "/explore/programs/peak-time-rebates",
            programWebsite: null,
            matchReason: "exact_slug",
          },
        ],
        totalExistingPrograms: 1,
      },
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  currentUser = { id: "mod-1", role: "moderator" };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("ModerationReviewPage", () => {
  it("renders citations, contributor card, preflight conflict, program panel, and clean create layout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ data: makeProgramCreatePayload() }),
      }))
    );

    await act(async () => root.render(<ModerationReviewPage />));

    // Source citation columns rendered cleanly
    expect(container.textContent).toContain("https://portlandgeneral.com/save-money/peak-time-rebates");
    expect(container.textContent).toContain("Oct 20, 2026");

    // Contributor info & track record
    expect(container.textContent).toContain("Jane Contributor");
    expect(container.textContent).toContain("Oregon Energy Lab");
    expect(container.textContent).toContain("7 approved · 1 returned · 8 total contributions");

    // Preflight slug collision banner + Linked Utility & Existing Programs panel
    expect(container.textContent).toContain("Slug collision — approving will fail");
    expect(container.textContent).toContain("Linked Utility & Existing Programs");
    expect(container.textContent).toContain("Portland General Electric");

    // Create layout omits empty Old Value column and groups by section
    expect(container.textContent).toContain("Proposed New Program");
    expect(container.textContent).not.toContain("Old Value");
    expect(container.textContent).toContain("Basic Information");
    expect(container.textContent).toContain("Organizations & Associations");

    // Blocking slug conflict disables Approve while keeping Reject and Request Changes active
    const approveBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve");
    const rejectBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Reject");
    expect(approveBtn?.disabled).toBe(true);
    expect(rejectBtn?.disabled).toBe(false);
  });

  it("renders Old/New diff layout for updates and blocks self-approval in the UI", async () => {
    currentUser = { id: "contrib-1", role: "admin" };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          data: makeProgramCreatePayload({
            changeType: "update",
            changes: {
              description: { old: "Old text", new: "Updated text" },
            },
            reviewContext: {
              changeType: "update",
              contributor: {
                id: "contrib-1",
                displayName: "Self Admin",
                role: "admin",
                avatarUrl: null,
                affiliation: null,
                contributionCount: 5,
                approvedCount: 5,
                returnedCount: 0,
              },
              preflightWarnings: [],
              entityDetail: null,
            },
          }),
        }),
      }))
    );

    await act(async () => root.render(<ModerationReviewPage />));

    expect(container.textContent).toContain("Proposed Changes");
    expect(container.textContent).toContain("Old Value");
    expect(container.textContent).toContain("New Value");
    expect(container.textContent).toContain("You cannot approve your own contribution");

    const approveBtn = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Approve");
    expect(approveBtn?.disabled).toBe(true);
  });
});

import { redirect } from "next/navigation";

/**
 * Legacy redirect for `/contributions/[id]` links emitted by earlier
 * contribution confirmation emails. The contributor dashboard lives at
 * `/contributions`.
 */
export default function LegacyContributionRedirectPage() {
  redirect("/contributions");
}

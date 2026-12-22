"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { purgeCacheTags } from "@/lib/cache/entity-cache";
import { requireModerator } from "@/lib/mod/require-moderator";
import { decideBatch } from "@/lib/mod/review-batches";

export async function submitBatchDecision(formData: FormData) {
  const reviewer = await requireModerator();
  const id = formData.get("id");
  const digest = formData.get("digest");
  const decision = formData.get("decision");
  const comment = formData.get("comment");

  if (typeof id !== "string" || typeof digest !== "string" || (decision !== "approve" && decision !== "reject")) {
    throw new Error("Invalid review parameters");
  }

  const commentStr = typeof comment === "string" && comment.trim().length > 0 ? comment.trim() : undefined;

  const outcome = await decideBatch(id, reviewer.id, digest, decision, commentStr);

  if (outcome === "reviewed") {
    if (decision === "approve") {
      await purgeCacheTags(["utilities", "changelog", "search"]);
      revalidatePath("/changelog");
    }
    revalidatePath("/mod");
    revalidatePath("/mod/batches");
    revalidatePath(`/mod/batches/${encodeURIComponent(id)}`);
  }

  const redirectUrl =
    outcome === "stale" ? `/mod/batches/${encodeURIComponent(id)}?changed=1` : `/mod/batches/${encodeURIComponent(id)}`;

  redirect(redirectUrl);
}

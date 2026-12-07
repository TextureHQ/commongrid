import { notFound } from "next/navigation";
import { ContentPage } from "@/components/ContentPage";
import { getCurrentUser } from "@/lib/auth";
import { getBatchById } from "@/lib/mod/review-batches";
import { BatchReviewClient } from "./BatchReviewClient";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ changed?: string }>;
}

export default async function BatchDetailPage({ params, searchParams }: PageProps) {
  const user = await getCurrentUser();
  if (!user || !["admin", "moderator"].includes(user.role)) {
    notFound();
  }

  const { id } = await params;
  const decodedId = decodeURIComponent(id);
  const batch = await getBatchById(decodedId);

  if (!batch) {
    notFound();
  }

  const { changed } = await searchParams;

  return (
    <ContentPage>
      <ContentPage.Header
        title={batch.title}
        breadcrumbs={[
          { label: "Moderation", href: "/mod" },
          { label: "Batches", href: "/mod/batches" },
          { label: batch.title },
        ]}
      />
      <ContentPage.Body>
        <div className="px-4 sm:px-6 pb-12 max-w-5xl mx-auto">
          <BatchReviewClient batch={batch} hasChangedWarning={changed === "1"} />
        </div>
      </ContentPage.Body>
    </ContentPage>
  );
}

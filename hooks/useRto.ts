/**
 * useRto — Client hook for fetching a single RTO by slug
 *
 * Uses SWR to fetch from /api/v1/rtos/:slug.
 * Returns { rto, isLoading, error, mutate }
 */

import useSWR from "swr";

import type { Rto } from "@/types/entities";

interface UseRtoResult {
  rto: Rto | null;
  isLoading: boolean;
  error: Error | null;
  mutate: () => void;
}

const fetcher = async (url: string): Promise<Rto> => {
  const res = await fetch(url);
  if (!res.ok) {
    if (res.status === 404) {
      throw new Error("RTO not found");
    }
    throw new Error(`Failed to fetch RTO: ${res.statusText}`);
  }
  const json = await res.json();
  return json.data;
};

export function useRto(slug: string | null | undefined): UseRtoResult {
  const { data, error, mutate } = useSWR<Rto>(slug ? `/api/v1/rtos/${slug}` : null, fetcher, {
    revalidateOnFocus: true,
    revalidateOnReconnect: false,
    // Short client deduping so recently approved community edits appear promptly.
    dedupingInterval: 30_000,
  });

  return {
    rto: data ?? null,
    isLoading: !data && !error && !!slug,
    error: error ?? null,
    mutate,
  };
}

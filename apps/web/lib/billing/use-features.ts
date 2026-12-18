"use client";

import { useQuery } from "@tanstack/react-query";
import { FREE_LIMITS, PRO_LIMITS } from "./plans";

/** Display affordances only; canvas persistence independently enforces the owner's quota. */
export function usePlanFeatures(projectId?: string) {
  return useQuery({
    queryKey: ["plan-features", projectId ?? "self"],
    queryFn: async ({ signal }) => {
      const response = await fetch(
        `/api/billing/features${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
        { signal, cache: "no-store" },
      );
      if (!response.ok) throw new Error("Couldn't check your plan. Please try again.");
      const value: unknown = await response.json();
      if (
        !value ||
        typeof value !== "object" ||
        !("pro" in value) ||
        typeof value.pro !== "boolean" ||
        !("layerLimit" in value) ||
        ![FREE_LIMITS.layers, PRO_LIMITS.layers].includes(value.layerLimit as number)
      )
        throw new Error("Couldn't check your plan.");
      return value as { pro: boolean; layerLimit: number };
    },
    staleTime: 0,
    refetchInterval: 60_000,
    retry: 1,
  });
}

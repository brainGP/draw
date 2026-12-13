"use client";

import { RotateCcw } from "lucide-react";
import { LostArt } from "@/components/lost-art";
import { Button } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <MessageCard
        role="alert"
        art={<LostArt className="w-40" />}
        title="Oops, something broke"
        actions={
          <Button onClick={reset}>
            <RotateCcw size={16} aria-hidden /> Try again
          </Button>
        }
      >
        We couldn&apos;t load this page. Check your connection and try again.
        {error.digest && <span className="mt-2 block text-xs">Reference: {error.digest}</span>}
      </MessageCard>
    </main>
  );
}

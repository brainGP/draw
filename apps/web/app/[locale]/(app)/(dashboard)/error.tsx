"use client";

import { RotateCcw } from "lucide-react";
import { LostArt } from "@/components/lost-art";
import { Button } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";
import { format } from "@/lib/i18n/format";
import { useMessages } from "@/lib/i18n/client";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useMessages();
  return (
    <main className="flex flex-1 items-center justify-center p-4">
      <MessageCard
        role="alert"
        art={<LostArt className="w-40" />}
        title={t.error.heading}
        actions={
          <Button onClick={reset}>
            <RotateCcw size={16} aria-hidden /> {t.common.tryAgain}
          </Button>
        }
      >
        {t.error.text}
        {error.digest && (
          <span className="mt-2 block text-xs">
            {format(t.common.reference, { digest: error.digest })}
          </span>
        )}
      </MessageCard>
    </main>
  );
}

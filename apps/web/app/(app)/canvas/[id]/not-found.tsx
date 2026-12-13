import Link from "next/link";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";

export default function CanvasNotFound() {
  return (
    <main className="flex flex-1 items-center justify-center bg-daylight p-4">
      <MessageCard
        size="lg"
        art={<LostArt className="w-52" />}
        title="Canvas not found"
        actions={
          <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
            Back to your canvases
          </Link>
        }
      >
        It may have been deleted, or it hasn&apos;t been shared with you.
      </MessageCard>
    </main>
  );
}

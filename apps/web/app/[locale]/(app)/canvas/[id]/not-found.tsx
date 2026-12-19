import Link from "@/components/i18n/link";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";
import { getMessages } from "@/lib/i18n/server";

export default async function CanvasNotFound() {
  const t = await getMessages();
  return (
    <main className="flex flex-1 items-center justify-center bg-daylight p-4">
      <MessageCard
        size="lg"
        art={<LostArt className="w-52" />}
        title={t.notFound.canvasHeading}
        actions={
          <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
            {t.common.backToCanvases}
          </Link>
        }
      >
        {t.notFound.canvasText}
      </MessageCard>
    </main>
  );
}

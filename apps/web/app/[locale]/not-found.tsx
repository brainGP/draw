import type { Metadata } from "next";
import { pageBar } from "@/components/ui/page-width";
import Link from "@/components/i18n/link";
import { Brand } from "@/components/brand";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";
import { PageTransition } from "@/components/page-transition";
import { getMessages } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getMessages();
  return { title: t.notFound.title, robots: { index: false, follow: true } };
}

/** Every unknown address (via [...missing]) and notFound() without a closer not-found page. */
export default async function NotFound() {
  const t = await getMessages();
  return (
    <PageTransition>
      <div className="flex min-h-dvh flex-col bg-daylight">
        <header className={`${pageBar} flex h-20 items-center`}>
          <Brand />
        </header>
        <main className="flex flex-1 items-center justify-center px-4 pb-16">
          <MessageCard
            size="lg"
            art={<LostArt className="w-56" />}
            eyebrow={t.notFound.eyebrow}
            title={t.notFound.heading}
            actions={
              <>
                <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
                  {t.common.yourCanvases}
                </Link>
                <Link href="/" className={buttonClasses({ size: "lg", variant: "secondary" })}>
                  {t.common.home}
                </Link>
              </>
            }
          >
            {t.notFound.text}
          </MessageCard>
        </main>
      </div>
    </PageTransition>
  );
}

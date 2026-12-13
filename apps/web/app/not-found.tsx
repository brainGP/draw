import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";
import { MessageCard } from "@/components/ui/message-card";
import { PageTransition } from "@/components/page-transition";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: true },
};

/** Every unknown address (and notFound() without a closer not-found page). */
export default function NotFound() {
  return (
    <PageTransition>
      <div className="flex min-h-dvh flex-col bg-daylight">
        <header className="mx-auto flex h-20 w-full max-w-[1440px] items-center px-5 sm:px-10">
          <Brand />
        </header>
        <main className="flex flex-1 items-center justify-center px-4 pb-16">
          <MessageCard
            size="lg"
            art={<LostArt className="w-56" />}
            eyebrow="ERROR 404"
            title="This page wandered off"
            actions={
              <>
                <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
                  Your canvases
                </Link>
                <Link href="/" className={buttonClasses({ size: "lg", variant: "secondary" })}>
                  Home
                </Link>
              </>
            }
          >
            The link may be old or mistyped. Your canvases are safe, and so is everything you drew.
          </MessageCard>
        </main>
      </div>
    </PageTransition>
  );
}

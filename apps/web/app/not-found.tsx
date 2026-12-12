import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";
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
          <div className="w-full max-w-xl rounded-[32px] bg-paper px-6 py-10 text-center sm:px-12">
            <LostArt className="mx-auto w-56" />
            <p className="mt-4 font-mono text-[13px] font-semibold tracking-[0.2em] text-dim">
              ERROR 404
            </p>
            <h1 className="mt-2 text-[clamp(2rem,6vw,3rem)] leading-tight font-extrabold tracking-tight">
              This page wandered off
            </h1>
            <p className="mx-auto mt-3 max-w-sm text-[16px] text-dim">
              The link may be old or mistyped. Your canvases are safe, and so is everything you
              drew.
            </p>
            <div className="mt-7 flex flex-wrap justify-center gap-2">
              <Link href="/canvas" className={buttonClasses({ size: "lg" })}>
                Your canvases
              </Link>
              <Link href="/" className={buttonClasses({ size: "lg", variant: "secondary" })}>
                Home
              </Link>
            </div>
          </div>
        </main>
      </div>
    </PageTransition>
  );
}

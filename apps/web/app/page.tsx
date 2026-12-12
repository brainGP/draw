import Link from "next/link";
import { Suspense } from "react";
import { Brush, Clock, HardDrive, Layers, PenTool, Users } from "lucide-react";
import { Brand } from "@/components/brand";
import { StrokeMotif } from "@/components/stroke-motif";
import { buttonClasses } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth/session";

/** Only features that exist today. Collaboration is labelled as what it is: coming next. */
const features = [
  {
    icon: PenTool,
    title: "Real pen pressure",
    text: "Stylus pressure and tilt shape every stroke. No pen? The mouse draws clean, even lines.",
    color: "bg-bubblegum",
  },
  {
    icon: Brush,
    title: "Brushes that feel right",
    text: "Pencil, ink, marker, soft airbrush and more, with smoothing for steady lines.",
    color: "bg-sunshine",
  },
  {
    icon: Layers,
    title: "Layers",
    text: "Stack, hide, reorder and fade layers. Nothing gets flattened.",
    color: "bg-grass",
  },
  {
    icon: HardDrive,
    title: "Saved on this device",
    text: "Your artwork saves in this browser as you draw. It isn't synced or backed up yet.",
    color: "bg-sky",
  },
];

export default function LandingPage() {
  return (
    <div className="flex flex-1 flex-col bg-paper">
      <header className="mx-auto flex h-20 w-full max-w-[1440px] items-center justify-between px-5 sm:px-10">
        <Brand />
        <Suspense fallback={<div className="h-11 w-28" aria-hidden />}>
          <HeaderAction />
        </Suspense>
      </header>

      <main className="flex-1">
        <section className="px-3 sm:px-6">
          <div className="relative mx-auto max-w-[1440px] overflow-hidden rounded-[32px] bg-sky px-6 pt-14 pb-16 sm:px-14 sm:pt-20 sm:pb-24 lg:px-20">
            <StrokeMotif className="pointer-events-none absolute -right-24 -bottom-10 w-[min(70vw,760px)] opacity-95 max-sm:-right-32 max-sm:opacity-60" />
            <p className="relative inline-flex rounded-full bg-paper px-4 py-1.5 text-sm font-semibold">
              Your drawing studio in the browser
            </p>
            <h1 className="relative mt-6 max-w-[14ch] text-[clamp(2.75rem,8vw,7.5rem)] leading-[0.95] font-extrabold tracking-[-0.03em]">
              Draw big. Play loud.
            </h1>
            <p className="relative mt-6 max-w-xl text-lg font-medium sm:text-xl">
              Pressure-sensitive brushes, layers and up to 100 canvases of your own, on desktop,
              tablet or phone.
            </p>
            <div className="relative mt-10 flex flex-wrap gap-3">
              <Suspense
                fallback={<span className={buttonClasses({ size: "lg" })}>Start drawing</span>}
              >
                <PrimaryCta />
              </Suspense>
            </div>
          </div>
        </section>

        <section className="mx-auto max-w-[1440px] px-3 py-6 sm:px-6">
          <ul className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
            {features.map(({ icon: Icon, title, text, color }) => (
              <li key={title} className={`lift rounded-[32px] ${color} p-7 sm:p-8`}>
                <span className="flex size-12 items-center justify-center rounded-full bg-paper">
                  <Icon size={22} aria-hidden />
                </span>
                <h2 className="mt-6 text-2xl leading-tight font-bold">{title}</h2>
                <p className="mt-2 text-[15px] font-medium">{text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="mx-auto max-w-[1440px] px-3 pb-6 sm:px-6">
          <div className="flex flex-col gap-6 rounded-[32px] bg-midnight px-6 py-12 text-paper sm:flex-row sm:items-center sm:justify-between sm:px-14">
            <div className="flex items-start gap-4">
              <span className="flex size-12 shrink-0 items-center justify-center rounded-full bg-tangerine text-midnight">
                <Users size={22} aria-hidden />
              </span>
              <div>
                <h2 className="text-3xl font-bold">Drawing together is coming next</h2>
                <p className="mt-2 max-w-2xl text-paper/80">
                  Today every canvas is yours alone. Live drawing with friends is the next big
                  update, and we&apos;ll say so here when it&apos;s ready.
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-2 self-start rounded-full bg-paper/10 px-4 py-2 text-sm font-semibold sm:self-auto">
              <Clock size={16} aria-hidden /> Not available yet
            </span>
          </div>
        </section>
      </main>

      <footer className="mx-auto w-full max-w-[1440px] px-5 py-10 text-sm text-dim sm:px-10">
        DrawTogether · Artwork is saved on the device you draw on.
      </footer>
    </div>
  );
}

async function HeaderAction() {
  const user = await getCurrentUser();
  return user ? (
    <Link href="/lobby" className={buttonClasses({ variant: "secondary" })}>
      Open lobby
    </Link>
  ) : (
    <Link href="/login" className={buttonClasses({ variant: "primary" })}>
      Sign in
    </Link>
  );
}

async function PrimaryCta() {
  const user = await getCurrentUser();
  return (
    <Link href={user ? "/lobby" : "/login"} className={buttonClasses({ size: "lg" })}>
      {user ? "Go to your canvases" : "Start drawing with Google"}
    </Link>
  );
}

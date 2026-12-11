import Link from "next/link";
import { Suspense } from "react";
import { Brush, Layers, PenTool, Users } from "lucide-react";
import { Brand } from "@/components/brand";
import { buttonClasses } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/auth/session";

const features = [
  {
    icon: PenTool,
    title: "Real pen pressure",
    text: "Tablet and stylus pressure and tilt shape every stroke.",
  },
  {
    icon: Brush,
    title: "Studio brushes",
    text: "Pencils, inks, markers, airbrush, watercolor, oils and your own.",
  },
  {
    icon: Layers,
    title: "Layers",
    text: "Opacity, blend modes, lock, merge, reorder. Nothing gets flattened.",
  },
  { icon: Users, title: "Draw together", text: "Share a link and paint on the same canvas live." },
];

export default function LandingPage() {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex h-14 items-center justify-between border-b border-line px-4 sm:px-6">
        <Brand />
        <Suspense fallback={<div className="h-8 w-24" aria-hidden />}>
          <HeaderAction />
        </Suspense>
      </header>

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-4 py-16 sm:px-6">
        <p className="mb-3 text-sm font-medium text-accent">Collaborative digital art studio</p>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight sm:text-5xl">
          Paint with real pressure. Create together in real time.
        </h1>
        <p className="mt-5 max-w-2xl text-lg text-dim">
          Professional brushes, layers and a responsive canvas in your browser, on desktop, tablet
          or phone.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Suspense fallback={<span className={buttonClasses({ size: "lg" })}>Get started</span>}>
            <PrimaryCta />
          </Suspense>
        </div>

        <ul className="mt-16 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {features.map(({ icon: Icon, title, text }) => (
            <li key={title} className="rounded-panel border border-line bg-panel p-4">
              <Icon size={18} className="text-accent" aria-hidden />
              <h2 className="mt-3 text-sm font-semibold">{title}</h2>
              <p className="mt-1 text-[13px] text-dim">{text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-xs text-dim">
          Early preview: sign-in and your profile work today. Canvases and drawing tools are on the
          way.
        </p>
      </main>
    </div>
  );
}

async function HeaderAction() {
  const user = await getCurrentUser();
  return user ? (
    <Link href="/lobby" className={buttonClasses({ variant: "secondary", size: "sm" })}>
      Open lobby
    </Link>
  ) : (
    <Link href="/login" className={buttonClasses({ variant: "ghost", size: "sm" })}>
      Sign in
    </Link>
  );
}

async function PrimaryCta() {
  const user = await getCurrentUser();
  return (
    <Link href={user ? "/lobby" : "/login"} className={buttonClasses({ size: "lg" })}>
      {user ? "Go to your lobby" : "Get started with Google"}
    </Link>
  );
}

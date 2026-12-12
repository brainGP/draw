import Link from "next/link";
import { LostArt } from "@/components/lost-art";
import { buttonClasses } from "@/components/ui/button";

export default function CanvasNotFound() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-4 text-center">
      <LostArt className="mb-4 w-52" />
      <h1 className="text-5xl font-extrabold tracking-tight">Canvas not found</h1>
      <p className="mt-4 max-w-md text-lg text-dim">
        It may have been deleted, or it hasn&apos;t been shared with you.
      </p>
      <Link href="/canvas" className={buttonClasses({ className: "mt-6" })}>
        Back to lobby
      </Link>
    </main>
  );
}

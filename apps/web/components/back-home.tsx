import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/button";

/**
 * "← Home": the way back to the landing page from pages that have no navigation of their
 * own (login, the legal pages, an invite card). The logo links home too, but isn't obvious.
 */
export function BackHome({ className }: { className?: string }) {
  return (
    <Link href="/" className={buttonClasses({ variant: "paper", className })}>
      <ArrowLeft size={16} aria-hidden />
      Home
    </Link>
  );
}

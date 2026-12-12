import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

/** Logo + wordmark: a paintbrush painting two strokes (two people drawing together). */
export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-2.5 font-display text-xl font-extrabold tracking-tight"
    >
      <BrandMark size={40} className="shrink-0" />
      <span>DrawTogether</span>
    </Link>
  );
}

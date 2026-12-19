import Link from "@/components/i18n/link";
import { SITE_NAME } from "@/lib/site/url";
import { BrandMark } from "@/components/brand-mark";

/** Logo + wordmark: a paintbrush painting two strokes (two people drawing together). */
export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex min-h-11 items-center gap-2 font-display text-base font-extrabold tracking-tight sm:gap-2.5 sm:text-xl"
    >
      <BrandMark size={40} className="size-8 shrink-0 sm:size-10" />
      <span>{SITE_NAME}</span>
    </Link>
  );
}

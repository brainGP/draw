import Link from "next/link";

/** Original wordmark: two overlapping strokes (two people drawing together). */
export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-2.5 font-display text-xl font-extrabold tracking-tight"
    >
      <span className="flex size-10 items-center justify-center rounded-full bg-midnight">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M3 17c3-6 6-9 9-9s4 3 2 6"
            fill="none"
            stroke="var(--sunshine)"
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d="M9 20c2-4 5-6 8-6s4-4 4-8"
            fill="none"
            stroke="var(--bubblegum)"
            strokeWidth="3"
            strokeLinecap="round"
            opacity=".9"
          />
        </svg>
      </span>
      <span>DrawTogether</span>
    </Link>
  );
}

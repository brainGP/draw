/** Sticker art for "not found" pages: a crumpled sheet with a lost squiggle and a question mark. */
export function LostArt({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 220 160" className={className} aria-hidden>
      <g transform="rotate(-7 110 80)">
        <path
          d="M52 30 82 22l30 8 34-6 22 10-4 36 6 34-20 26-36-4-30 8-30-10-6-34 8-30Z"
          fill="rgba(16,16,20,0.14)"
          transform="translate(5 6)"
        />
        <path
          d="M52 30 82 22l30 8 34-6 22 10-4 36 6 34-20 26-36-4-30 8-30-10-6-34 8-30Z"
          fill="#fff"
          stroke="#101014"
          strokeWidth="4"
          strokeLinejoin="round"
        />
        <path
          d="M82 22l6 30-28 12M146 24l-8 36 26 12M112 30l-2 40"
          stroke="#d4d4e6"
          strokeWidth="3"
          fill="none"
        />
        <path
          d="M64 112c14-26 30-30 42-14s26 8 40-12"
          fill="none"
          stroke="#59acff"
          strokeWidth="9"
          strokeLinecap="round"
        />
      </g>
      <circle cx="176" cy="36" r="24" fill="#ffe359" stroke="#101014" strokeWidth="4" />
      <path
        d="M168 30c0-6 4-9 8.5-9s8.5 3 8.5 8c0 6-8 6-8 12"
        fill="none"
        stroke="#101014"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
      <circle cx="177" cy="50" r="2.8" fill="#101014" />
    </svg>
  );
}

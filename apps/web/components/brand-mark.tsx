/**
 * The DrawTogether mark: a paintbrush on a black tile, painting two strokes (yellow and
 * pink: two people drawing together). Plain SVG with fixed colours, so the same drawing
 * serves the header, the browser tab icon and share images.
 */
export const BRAND_MARK_SVG_INNER = `
  <rect width="64" height="64" rx="16" fill="#101014"/>
  <path d="M11 45c5-11 13-17 23-10" fill="none" stroke="#ffe359" stroke-width="6.5" stroke-linecap="round"/>
  <path d="M19 53c9-5 18-6 27-3" fill="none" stroke="#ff8cbc" stroke-width="6.5" stroke-linecap="round"/>
  <g transform="translate(35 34) rotate(40)">
    <rect x="-3.6" y="-30" width="7.2" height="15" rx="3.6" fill="#59acff"/>
    <rect x="-4.6" y="-16.5" width="9.2" height="5.5" rx="1.5" fill="#ffffff"/>
    <path d="M-4.6 -11h9.2c0 5-1.9 9.2-4.6 11.6-2.7-2.4-4.6-6.6-4.6-11.6Z" fill="#ffe359"/>
  </g>
`;

export const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${BRAND_MARK_SVG_INNER}</svg>`;

export function BrandMark({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={className}
      dangerouslySetInnerHTML={{ __html: BRAND_MARK_SVG_INNER }}
    />
  );
}

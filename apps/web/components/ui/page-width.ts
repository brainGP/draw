/**
 * The site's one page width, so a page's header, content and footer line up on every public
 * page (the landing page set the standard). Use these instead of a page's own max-width.
 *
 * - `pageWidth`: the content area: cards and sections reach these edges.
 * - `pageBar`: a header or footer row: same width, with its text set in a little further, in
 *   line with the text inside the cards below it.
 */
export const PAGE_MAX = "max-w-[1440px]";
export const pageWidth = `mx-auto w-full ${PAGE_MAX} px-3 sm:px-6`;
export const pageBar = `mx-auto w-full ${PAGE_MAX} px-3 sm:px-10`;
/** Comfortable reading width for long text inside a full-width card (legal pages). */
export const readingWidth = "max-w-3xl";

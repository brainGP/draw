import { ViewTransition, type ReactNode } from "react";

/**
 * Wraps a page so moving between pages is a quick crossfade: the old page fades out
 * (110 ms) while the new one rises in (200 ms). Only navigations animate (mounting a new
 * page); updates inside a page, like typing in the canvases search, don't.
 */
export function PageTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter="page-in" exit="page-out" default="none">
      {children}
    </ViewTransition>
  );
}

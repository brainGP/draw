import { FREE_LIMITS } from "@/lib/billing/plans";
import { CANVAS_MAX_SIDE } from "@/lib/projects/constants";

/**
 * Search copy: the words people type ("draw online", "online drawing", "drawing canvas",
 * "draw with friends") in the title, description, headings and FAQ. Written for people
 * first: every sentence is true of the app as it is.
 */
export const SEO_TITLE = "Draw Online: Free Drawing Canvas · CanvasTogether";
export const SEO_DESCRIPTION =
  "Draw online for free on a big canvas, right in your browser. Pressure-sensitive brushes, layers, and live drawing with friends. Nothing to download.";

export const SEO_KEYWORDS = [
  "draw online",
  "online drawing",
  "drawing canvas",
  "draw canvas online",
  "free drawing app",
  "draw with friends",
  "draw together online",
  "collaborative drawing",
  "multiplayer drawing game",
  "online paint",
];

/** Shown on the landing page and given to search engines as FAQPage data: keep them equal. */
export const FAQ: { q: string; a: string }[] = [
  {
    q: "Can I draw online for free?",
    a: `Yes. CanvasTogether is free: sign in and you get up to ${FREE_LIMITS.projects} canvases of your own, saved to your account.`,
  },
  {
    q: "Do I need to download anything?",
    a: "No. It runs in your browser on desktop, tablet and phone. Any up-to-date Chrome, Edge, Firefox or Safari works.",
  },
  {
    q: "How do I draw online with friends?",
    a: "Start a room and share its 8-character code or link. Rooms hold up to 16 people (canvas sharing is limited by the owner’s plan): on one shared canvas, side by side on their own canvases, or in a timed relay game where canvases swap.",
  },
  {
    q: "Does it work with a drawing tablet or Apple Pencil?",
    a: "Yes. Pen pressure and tilt shape every stroke with a stylus, drawing tablet or Apple Pencil. With a mouse or finger you get clean, even lines.",
  },
  {
    q: "How big can my drawing canvas be?",
    a: `Pick a preset or your own size, up to ${CANVAS_MAX_SIDE} pixels on a side, and draw in layers you can hide, fade and reorder.`,
  },
  {
    q: "Are my drawings saved?",
    a: "Every stroke is saved online to your account automatically, and kept on your device so it opens fast and works offline. You can download any drawing as a full-resolution PNG, JPEG or WebP.",
  },
];

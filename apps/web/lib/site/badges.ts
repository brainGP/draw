/**
 * The cheerful lines in each page banner's badge (they take turns, see RotatingBadge). The
 * first is the page's own line, the one screen readers hear; keep each short (one breath).
 */
export const BANNER_BADGES = {
  home: [
    "Ready, set, draw!",
    "Blank page, big ideas",
    "Doodle o'clock",
    "Sketch first, worry later",
    "Every line counts",
    "Today's a good day to draw",
    "Grab a pencil",
    "Make a little mess",
    "One more doodle?",
  ],
  shared: [
    "Made with friends",
    "Better together",
    "Two pens, one picture",
    "Your crew's canvases",
    "Drawn side by side",
    "Teamwork makes the art work",
  ],
  trash: [
    "Second chances",
    "Not gone yet",
    "Changed your mind?",
    "Rescue a doodle",
    "Undo, the big version",
    "Every sketch deserves another look",
  ],
  profile: [
    "That's you!",
    "Hello, artist",
    "Looking sharp",
    "Your little corner",
    "The artist behind the art",
    "Signed, sealed, sketched",
  ],
  plan: ["What you can make", "Room to create", "Your drawing allowance", "Plenty of paper"],
} as const;

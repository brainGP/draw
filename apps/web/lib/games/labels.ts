import type { RoomDTO } from "@/lib/rooms/schemas";

/** Drawing modes (not games), in the order the pickers show them. */
export const DRAW_MODES = ["shared", "side-by-side", "relay"] as const;

/** A short label for where a game is ("drawing", "voting", "turn 3 of 8"…). */
export function phaseLabel(room: Pick<RoomDTO, "mode" | "game">): string {
  const g = room.game;
  if (!g) return "starting";
  switch (g.phase) {
    case "word":
    case "role":
      return "getting ready";
    case "draw":
      return room.mode === "telephone" ? `step ${g.step + 1} of ${g.totalSteps}` : "drawing";
    case "turns":
      return `stroke ${g.step + 1} of ${g.totalSteps}`;
    case "vote":
      return "voting";
    case "tie":
      return "a tie";
    case "guess":
      return room.mode === "telephone" ? `step ${g.step + 1} of ${g.totalSteps}` : "last guess";
    case "write":
      return "writing";
    case "reveal":
      return "the big reveal";
    case "results":
      return "results";
    default:
      return "playing";
  }
}

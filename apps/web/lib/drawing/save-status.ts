import type { LocalSaveStatus } from "@drawtogether/engine";

/**
 * Wording for local save states, used by the developer document harness (/dev/doc).
 * The workspace no longer shows a save chip (the user's decision, 2026-12-12): problems
 * (memory-only, errors, changes waiting to sync) appear as notices instead.
 */
export const SAVE_STATUS_LABEL: Record<LocalSaveStatus, string> = {
  loading: "Opening…",
  saving: "Saving on this device…",
  saved: "Saved on this device",
  "memory-only": "Not saved: this browser can't store drawings",
  error: "Couldn't save on this device",
};

/** Tooltip for the saved state (UX §save status). */
export const SAVED_LOCALLY_HINT =
  "Your artwork is stored only in this browser on this device. It isn't synced or backed up yet.";

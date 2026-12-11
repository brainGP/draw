import type { LocalSaveStatus } from "@drawtogether/engine";

/**
 * User-facing wording for local save states (docs/DRAWING_WORKSPACE_UX.md: "Honest states").
 * Phase 3 saves only in this browser: nothing here may suggest cloud saving, backup or sync.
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

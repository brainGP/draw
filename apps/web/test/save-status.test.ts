import { describe, expect, it } from "vitest";
import { SAVE_STATUS_LABEL, SAVED_LOCALLY_HINT } from "@/lib/drawing/save-status";

// Phase 3 saves only in this browser. The wording must never suggest cloud saving or sync.
describe("local save wording is honest", () => {
  it("says 'Saved on this device', never a bare 'Saved'", () => {
    expect(SAVE_STATUS_LABEL.saved).toBe("Saved on this device");
  });

  it("no state mentions cloud, sync, backup, server or account", () => {
    for (const label of Object.values(SAVE_STATUS_LABEL)) {
      expect(label).not.toMatch(/cloud|sync|back(ed)? ?up|server|account|online/i);
    }
  });

  it("the hint states the limitation plainly", () => {
    expect(SAVED_LOCALLY_HINT).toMatch(/only in this browser/);
    expect(SAVED_LOCALLY_HINT).toMatch(/isn't synced or backed up/);
  });
});

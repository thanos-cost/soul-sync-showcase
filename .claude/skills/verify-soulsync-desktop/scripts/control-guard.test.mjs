import assert from "node:assert/strict";
import test from "node:test";

import {
  checkControlAllowed,
  checkFillAllowed,
  isGuardedTauriCommand,
} from "./control-guard.mjs";

// Names from DownloadsPage.tsx, ActivityPage.tsx and the built-in engine's schedule form.
test("the built-in engine's Downloads, Activity and schedule actions are allowed", () => {
  const buttons = [
    "Retry",
    "Remove",
    "Remove Song",
    "Cancel",
    "Refresh",
    "Live events",
    "Paused",
    "Run Pipeline Now",
    "Deliver Now",
    "Save Schedule",
  ];
  for (const buttonText of buttons) {
    assert.deepEqual(checkControlAllowed({ buttonText, targetText: buttonText }), { allowed: true }, buttonText);
  }
  assert.deepEqual(
    checkFillAllowed({ id: "scheduled-time", associatedLabel: "Daily Pipeline Run Time" }),
    { allowed: true }
  );
  for (const command of [
    "get_downloads",
    "retry_download",
    "delete_download",
    "get_activity",
    "trigger_pipeline",
    "trigger_delivery",
    "get_sync_settings",
    "update_sync_settings",
    "simulate_power_event",
  ]) {
    assert.equal(isGuardedTauriCommand(command), false, command);
  }
});

test("library folder controls and library root controls stay refused", () => {
  for (const buttonText of ["Choose Folder...", "Browse folders", "Eject"]) {
    assert.equal(checkControlAllowed({ buttonText }).allowed, false, buttonText);
  }
  assert.equal(checkControlAllowed({ buttonText: "Save Schedule", insideRootGroup: true }).allowed, false);
  assert.equal(checkFillAllowed({ associatedLabel: "Dest Root" }).allowed, false);
});

test("the Open at login toggle and the System Settings button are refused with the reason", () => {
  const refused = [
    { buttonText: "Open System Settings" },
    { buttonLabel: "Open System Settings" },
    { controlId: "open-at-login" },
    { associatedLabel: "Open at login" },
    { buttonText: "Save Schedule", insideLoginItemGroup: true },
  ];
  for (const input of refused) {
    const verdict = checkControlAllowed(input);
    assert.equal(verdict.allowed, false, JSON.stringify(input));
    assert.match(verdict.reason, /blocked by safety guard/);
    assert.match(verdict.reason, /login item/);
  }
});

test("other Settings controls and Soulseek login wording stay allowed", () => {
  const allowed = [
    { associatedLabel: "Hide the Dock icon while the window is closed", controlId: "hide-dock-icon" },
    { buttonText: "Save Schedule" },
    { buttonText: "Log in to Soulseek" },
    { associatedLabel: "Built-in engine (experimental)" },
    { buttonText: "Open Settings" },
  ];
  for (const input of allowed) {
    assert.deepEqual(checkControlAllowed(input), { allowed: true }, JSON.stringify(input));
  }
});

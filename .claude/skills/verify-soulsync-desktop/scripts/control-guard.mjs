// Pure, browser-safe guard rules shared by page-client.js, root-guard.mjs, and unit tests.
// Fails closed on unknown root-setting controls, read-only or root inputs, and unknown root commands.

const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();

export const BLOCKED_CONTROL_RE =
  /eject|library folder|change folder|choose folder|browse folders/i;

export const ROOT_MENTION_RE = /(?:^|[^a-z0-9])(?:dest|share|library)[\s_-]*roots?/i;

// The Settings row that registers the app as a macOS login item, and the button that opens System
// Settings, Login Items. Every build has the installed app's bundle id, so a click would change
// the owner's login item. The backend guard is the recording fake that every debug build uses.
export const LOGIN_ITEM_CONTROL_RE = /open at login|open system settings|login items/i;

export const LOGIN_ITEM_CONTROL_ID = "open-at-login";

export const CLEAR_SHARE_ROOT_RE = /^clear\s+share\s+root$/i;

export const READ_ONLY_ROOT_COMMANDS = new Set([
  "list_roots",
  "get_library_root_config",
]);

export const KNOWN_GUARDED_COMMANDS = new Set([
  "set_library_root",
  "set_share_root",
  "pick_folder",
]);

const SENSITIVE_COMMAND_RE = /root|pick_folder|choose_folder/i;

export function isGuardedTauriCommand(cmd) {
  if (typeof cmd !== "string" || !cmd.trim()) return true;
  if (READ_ONLY_ROOT_COMMANDS.has(cmd)) return false;
  if (KNOWN_GUARDED_COMMANDS.has(cmd)) return true;
  if (cmd.startsWith("plugin:dialog|")) return true;
  return SENSITIVE_COMMAND_RE.test(cmd);
}

export function checkControlAllowed({
  buttonLabel = "",
  buttonText = "",
  targetLabel = "",
  targetText = "",
  associatedLabel = "",
  controlId = "",
  insideRootGroup = false,
  insideLoginItemGroup = false,
} = {}) {
  const bLabel = squash(buttonLabel);
  const bText = squash(buttonText);
  const tLabel = squash(targetLabel);
  const tText = squash(targetText);
  const aLabel = squash(associatedLabel);
  const combined = [bLabel, bText, tLabel, tText, aLabel].filter(Boolean).join(" ");

  if (
    insideLoginItemGroup ||
    controlId === LOGIN_ITEM_CONTROL_ID ||
    LOGIN_ITEM_CONTROL_RE.test(combined)
  ) {
    return {
      allowed: false,
      reason: `blocked by safety guard: the Open at login controls would change the login item of bundle id com.soulsync.desktop, which is the installed app's (${bLabel || bText || aLabel || tLabel || tText || controlId || "login item control"})`,
    };
  }

  if (BLOCKED_CONTROL_RE.test(combined)) {
    return {
      allowed: false,
      reason: `blocked by safety guard: ${bLabel || bText || tLabel || tText || "blocked control"}`,
    };
  }

  const hasClearShareLabel = CLEAR_SHARE_ROOT_RE.test(bLabel) || CLEAR_SHARE_ROOT_RE.test(tLabel);
  const clearTextOk = !bText || /^(clear|clear share root)$/i.test(bText);
  const isClearShareRoot = hasClearShareLabel && clearTextOk;

  if (ROOT_MENTION_RE.test(combined) && !isClearShareRoot) {
    return {
      allowed: false,
      reason: `blocked by safety guard: library root control (${bLabel || bText || tLabel || tText}) is refused; use drive.mjs set-root`,
    };
  }

  if (insideRootGroup && !isClearShareRoot) {
    return {
      allowed: false,
      reason: `blocked by safety guard: unknown control inside library root group (${bLabel || bText || tLabel || tText || "unnamed"}) is refused`,
    };
  }

  return { allowed: true };
}

export function checkFillAllowed({
  readOnly = false,
  disabled = false,
  id = "",
  name = "",
  label = "",
  placeholder = "",
  associatedLabel = "",
  insideRootGroup = false,
} = {}) {
  if (readOnly || disabled) {
    return {
      allowed: false,
      reason: `refused: field ${id || label || name || "(unnamed)"} is read-only or disabled`,
    };
  }
  const combined = [id, name, label, placeholder, associatedLabel].map(squash).filter(Boolean).join(" ");
  if (insideRootGroup || ROOT_MENTION_RE.test(combined)) {
    return {
      allowed: false,
      reason: `blocked by safety guard: refusing to fill library root field (${id || associatedLabel || label || name || "unnamed"})`,
    };
  }
  return { allowed: true };
}

export function checkSelectAllowed({
  disabled = false,
  id = "",
  name = "",
  label = "",
  associatedLabel = "",
  insideRootGroup = false,
} = {}) {
  if (disabled) {
    return {
      allowed: false,
      reason: `refused: select ${id || label || associatedLabel || name || "(unnamed)"} is disabled`,
    };
  }
  const combined = [id, name, label, associatedLabel].map(squash).filter(Boolean).join(" ");
  if (BLOCKED_CONTROL_RE.test(combined)) {
    return {
      allowed: false,
      reason: `blocked by safety guard: refusing to change blocked select (${id || associatedLabel || label || name || "unnamed"})`,
    };
  }
  if (insideRootGroup || ROOT_MENTION_RE.test(combined)) {
    return {
      allowed: false,
      reason: `blocked by safety guard: refusing to change library root select (${id || associatedLabel || label || name || "unnamed"})`,
    };
  }
  return { allowed: true };
}

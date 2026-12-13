// Shared helpers for talking to the debug-only dev_drive TCP hook and waiting for normal app exit.
// sleep and wake take the same path as macOS NSWorkspace notifications (power.rs).
// close-window and tray <item> take the paths of the window's close button and the tray menu.

import { execFileSync } from "node:child_process";
import { connect } from "node:net";

export function parseHookReply(raw) {
  const line = String(raw || "").trim();
  if (line === "OK") {
    return { ok: true, result: { requested: true } };
  }
  if (line.startsWith("OK ")) {
    return { ok: true, result: { requested: true, detail: line.slice(3) } };
  }
  return { ok: false, error: line || "empty reply from dev drive hook" };
}

const TRAY_ITEMS = ["open", "run-now", "pause", "resume", "quit"];

// The hook line for one tray menu item, or the reason there is none. The hook refuses an unknown
// item too; this answers before a socket is opened.
export function trayRequest(item) {
  if (!TRAY_ITEMS.includes(item)) {
    return {
      ok: false,
      error: `unknown tray item ${JSON.stringify(item ?? null)}: use open, run-now, pause, resume or quit`,
    };
  }
  return { ok: true, command: `tray ${item}` };
}

// Read `read` every `pollMs` until `done(value)` holds or `timeoutMs` passes. A read that throws
// counts as no value. Answers the last value read.
export async function pollUntil(read, done, { timeoutMs, pollMs = 100 }) {
  const started = Date.now();
  let value;
  while (true) {
    try {
      value = await read();
      if (done(value)) return { ok: true, value, waitMs: Date.now() - started };
    } catch {
      value = undefined;
    }
    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) return { ok: false, value, waitMs: elapsed };
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, timeoutMs - elapsed)));
  }
}

// `command` is one of the hook's requests that answer `OK` or `OK <detail>`: quit, sleep, wake,
// close-window, or `tray <item>`.
export function sendDevDriveCommand(snapPort, command, { host = "127.0.0.1", timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    const socket = connect(snapPort, host);
    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      finish({ ok: false, error: `dev drive hook timed out after ${timeoutMs} ms` });
    });
    socket.on("connect", () => socket.write(`${command}\n`));
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("error", (err) => {
      finish({
        ok: false,
        error: `dev drive hook unreachable on ${host}:${snapPort}: ${err.message}`,
      });
    });
    socket.on("close", () => {
      finish(parseHookReply(Buffer.concat(chunks).toString("utf8")));
    });
  });
}

export function isAppProcessAlive(pid, expectedBin) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    const cmd = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!cmd) return false;
    return expectedBin ? cmd.includes(expectedBin) : true;
  } catch {
    return false;
  }
}

export async function waitForAppExit(
  pid,
  expectedBin,
  { timeoutMs = 20000, pollIntervalMs = 100, isAlive = isAppProcessAlive } = {}
) {
  const started = Date.now();
  while (true) {
    if (!isAlive(pid, expectedBin)) {
      return { exited: true, waitMs: Date.now() - started };
    }
    const elapsed = Date.now() - started;
    if (elapsed >= timeoutMs) {
      return { exited: false, waitMs: elapsed };
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(pollIntervalMs, Math.max(1, timeoutMs - elapsed)))
    );
  }
}

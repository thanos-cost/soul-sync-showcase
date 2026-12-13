// The WebKit processes of the running session's app, with their RSS.
//
// WebKit's helpers are XPC services whose parent is launchd, so `ppid` does not find them, and
// for an app started from a shell macOS makes the shell's app responsible for them (#138 spike
// verdict, question 3). The app's own webview knows its pids: the debug-only hook reports them in
// `status` (`app.webkit`). The hook can only ask while a window exists, so this script keeps every
// pid it has seen in the session. A process that outlives the close shows as alive after the
// window reads closed.
//
// Usage: webkit-procs.sh [--json]     (webkit-procs.mjs <verify dir> [--json])

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readSessionState } from "./session-ops.mjs";

const ROLES = ["web_content", "gpu", "network"];
// The 2 minutes the spike's attack on the premise asked for. WebContent exits within 10 s of a
// close and GPU after 60 s idle; the network process stays for the life of the app.
const LINGER_SECONDS = 120;
const LINGERING_ROLES = new Set(["web_content", "gpu"]);

// The pids of the hook's `status`, in role order. Anything that is not a positive integer is not
// a pid.
export function pidsOf(status) {
  const webkit = status?.app?.webkit;
  if (!webkit || typeof webkit !== "object") return [];
  return ROLES.flatMap((role) =>
    Number.isInteger(webkit[role]) && webkit[role] > 0 ? [{ role, pid: webkit[role] }] : []
  );
}

// The session's record: the app pid, every WebKit pid seen, and when the window was first seen
// closed. Another app pid means another session, so the record starts again.
export function mergeRecord(record, { appPid, status, now }) {
  const base =
    record && record.appPid === appPid ? record : { appPid, closedSince: null, seen: [] };
  const seen = [...base.seen];
  for (const { role, pid } of pidsOf(status)) {
    if (!seen.some((p) => p.pid === pid && p.role === role)) {
      seen.push({ role, pid, firstSeen: now });
    }
  }
  const window = status?.app?.window;
  let closedSince = base.closedSince;
  if (window === "closed") closedSince ??= now;
  else if (window === "open" || window === "hidden") closedSince = null;
  return { appPid, closedSince, seen };
}

// `psRow(pid)` answers { rss, command } in KiB for a live process, or null. A pid whose command
// is not a WebKit helper has been reused, so it counts as gone.
export function describeProcesses(record, { psRow, now }) {
  const rows = record.seen.map(({ role, pid, firstSeen }) => {
    const row = psRow(pid);
    const alive = Boolean(row) && /com\.apple\.WebKit\./.test(row.command);
    return { role, pid, firstSeen, state: alive ? "alive" : "gone", rssKib: alive ? row.rss : 0 };
  });
  const closedFor = record.closedSince === null ? null : now - record.closedSince;
  const lingering = rows.filter(
    (row) =>
      row.state === "alive" &&
      LINGERING_ROLES.has(row.role) &&
      closedFor !== null &&
      closedFor > LINGER_SECONDS
  );
  return {
    rows,
    totalRssKib: rows.reduce((sum, row) => sum + row.rssKib, 0),
    closedForSeconds: closedFor,
    lingering,
  };
}

function psRowOf(pid) {
  try {
    const out = execFileSync("ps", ["-o", "rss=,command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const match = /^(\d+)\s+(.*)$/s.exec(out);
    return match ? { rss: Number(match[1]), command: match[2] } : null;
  } catch {
    return null;
  }
}

function readRecord(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// Written under a temporary name and renamed, so an interrupted run leaves a whole file.
function writeRecord(file, record) {
  const tmp = `${file}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(record));
  fs.renameSync(tmp, file);
}

async function main(verifyDir, flags) {
  const state = readSessionState(verifyDir);
  const appPid = Number(state.APP_PID);
  const res = await fetch(`http://127.0.0.1:${state.CTL_PORT}/status`);
  const status = await res.json();
  if (!status.app) {
    throw new Error("the app's hook did not answer: is the session's app running?");
  }
  const file = path.join(verifyDir, "webkit-pids.json");
  const now = Math.floor(Date.now() / 1000);
  const record = mergeRecord(readRecord(file), { appPid, status, now });
  writeRecord(file, record);
  const out = describeProcesses(record, { psRow: psRowOf, now });
  if (flags.includes("--json")) {
    console.log(JSON.stringify({ appPid, window: status.app.window, ...out }, null, 2));
    return;
  }
  console.log(`webkit processes of the app (pid ${appPid}), window: ${status.app.window}`);
  console.log("role         pid      state  rss_kib");
  for (const row of out.rows) {
    console.log(
      `${row.role.padEnd(12)} ${String(row.pid).padEnd(8)} ${row.state.padEnd(6)} ${row.rssKib}`
    );
  }
  if (out.rows.length === 0) console.log("(none seen yet: open a window first)");
  console.log(`WEBKIT_RSS_KIB=${out.totalRssKib}`);
  for (const row of out.lingering) {
    console.log(
      `LINGERING: ${row.role} pid ${row.pid} is alive ${out.closedForSeconds} s after the window closed (limit ${LINGER_SECONDS} s)`
    );
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const [verifyDir, ...flags] = process.argv.slice(2);
  if (!verifyDir || flags.some((flag) => flag !== "--json")) {
    console.error("usage: webkit-procs.sh [--json]");
    process.exit(2);
  }
  main(verifyDir, flags).catch((err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  });
}

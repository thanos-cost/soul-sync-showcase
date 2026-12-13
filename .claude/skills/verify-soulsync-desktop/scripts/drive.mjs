#!/usr/bin/env node
// Send one command to the running verification session and print the JSON answer.
// Usage: drive.mjs <op> [args...]   (run with no arguments for the list)
// Exit code 0 when the command succeeded, 1 when it failed, 2 for bad arguments.
// run-now exits with the status of "soulsync run-now" itself.

import { trayRequest, waitForAppExit } from "./dev-drive.mjs";
import { readSessionState } from "./session-ops.mjs";

const usage = `usage: drive.mjs <op> [args]
  status                                  session and page connection
  read                                    route, heading, sidebar playlists, main text, dock, dialog, toasts
  outline                                 visible buttons, switches, links and inputs with a locator and field value
  rows                                    rows of the open playlist, Downloads, Activity, other table, or dialog table
  audio                                   state of every audio element the app has played
  list     <locator>                      elements a locator matches
  click    <locator>                      click like a mouse (scroll, hit-test, pointer and mouse events)
  fill     <locator> <text>               type into a text field
  select   <locator> <value>              choose an option by value or visible label in a <select> dropdown
  drag     <from> <to>                    HTML5 drag from one element and drop on another
  wait     <locator> [ms]                 wait until the locator matches (default 10000 ms)
  set-root <dest|share> <path|--clear>    set a library root inside the verify temp area (or clear share)
  eval     <js>                           run an async function body in the page, return its value
  snap     <name>                         save <evidence>/<name>.png of the app's web content
  quit     [ms]                           ask the app to quit normally and wait for exit (default 20000 ms)
  close-window                            close the window like its close button: hides it while music plays, else destroys it
  tray     <open|run-now|pause|resume|quit>  run one tray menu item (open waits for the new page to connect)
  sleep                                   tell the running built-in engine the Mac is going to sleep
  wake                                    tell the running built-in engine the Mac woke up
  run-now                                 run "soulsync run-now" on the session's data folder, exit with its status
  engine-log [--lines n] [--grep regex]   last lines (default 50) of <data folder>/logs/engine.log`;

const [op, ...rest] = process.argv.slice(2);
if (!op) {
  console.log(usage);
  process.exit(2);
}

const tmp = (process.env.TMPDIR || "/tmp").replace(/\/$/, "");
const verifyDir = process.env.SOULSYNC_VERIFY_DIR || `${tmp}/soulsync-verify`;
let state;
try {
  state = readSessionState(verifyDir);
} catch {
  console.error(`no running session in ${verifyDir}. Run up.sh first.`);
  process.exit(1);
}
const base = `http://127.0.0.1:${state.CTL_PORT}`;

let args = {};
let timeoutMs;
switch (op) {
  case "status": {
    const res = await fetch(`${base}/status`);
    console.log(JSON.stringify(await res.json(), null, 2));
    process.exit(0);
  }
  case "engine-log": {
    for (let i = 0; i < rest.length; i += 2) {
      const [flag, value] = [rest[i], rest[i + 1]];
      if (flag === "--lines" && Number.isInteger(Number(value)) && Number(value) > 0) {
        args.lines = Number(value);
      } else if (flag === "--grep" && value !== undefined) {
        args.grep = value;
      } else {
        console.error("usage: drive.mjs engine-log [--lines n] [--grep regex]");
        process.exit(2);
      }
    }
    break;
  }
  case "close-window":
    if (rest.length > 0) {
      console.error("usage: drive.mjs close-window");
      process.exit(2);
    }
    break;
  case "tray": {
    const request = trayRequest(rest[0]);
    if (rest.length !== 1 || !request.ok) {
      console.error("usage: drive.mjs tray <open|run-now|pause|resume|quit>");
      process.exit(2);
    }
    args = { item: rest[0] };
    break;
  }
  case "run-now": {
    if (rest.length > 0) {
      console.error("usage: drive.mjs run-now");
      process.exit(2);
    }
    const res = await fetch(`${base}/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Longer than session-ops.mjs gives the binary.
      body: JSON.stringify({ op, args, timeoutMs: 35000 }),
    });
    const body = await res.json();
    console.log(JSON.stringify(body.result ?? { error: body.error }, null, 2));
    process.exit(body.result?.exitCode ?? 1);
  }
  case "list":
  case "click":
    args = { locator: rest[0] };
    break;
  case "fill":
    args = { locator: rest[0], value: rest[1] ?? "" };
    break;
  case "select":
    if (rest.length !== 2) {
      console.error("usage: drive.mjs select <locator> <value>");
      process.exit(2);
    }
    args = { locator: rest[0], value: rest[1] };
    break;
  case "drag":
    args = { from: rest[0], to: rest[1] };
    break;
  case "wait":
    args = { locator: rest[0], timeoutMs: Number(rest[1]) || 10000 };
    timeoutMs = args.timeoutMs + 5000;
    break;
  case "set-root": {
    const [kind, target] = rest;
    if (rest.length !== 2) {
      console.error("usage: drive.mjs set-root <dest|share> <path|--clear>");
      process.exit(2);
    }
    args =
      kind === "share" && target === "--clear"
        ? { kind: "share", clear: true, path: null }
        : { kind, clear: false, path: target };
    break;
  }
  case "eval":
    args = { js: rest.join(" ") };
    break;
  case "snap":
    args = { name: rest[0] || "shot" };
    break;
  case "quit": {
    const waitTimeoutMs = rest[0] !== undefined ? Number(rest[0]) : 20000;
    if (rest.length > 1 || !Number.isFinite(waitTimeoutMs) || waitTimeoutMs <= 0) {
      console.error("usage: drive.mjs quit [ms]");
      process.exit(2);
    }
    const res = await fetch(`${base}/cmd`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "quit", args: {} }),
    });
    const body = await res.json();
    if (!body.ok) {
      console.log(JSON.stringify({ error: body.error }, null, 2));
      process.exit(1);
    }
    const pid = Number(state.APP_PID);
    const waited = await waitForAppExit(pid, state.APP_BIN, { timeoutMs: waitTimeoutMs });
    if (!waited.exited) {
      console.log(
        JSON.stringify(
          {
            error: `app (pid ${state.APP_PID}) did not exit within ${waitTimeoutMs} ms after normal quit request`,
          },
          null,
          2
        )
      );
      process.exit(1);
    }
    console.log(
      JSON.stringify({ requested: true, exited: true, pid, waitMs: waited.waitMs }, null, 2)
    );
    process.exit(0);
  }
}

const res = await fetch(`${base}/cmd`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ op, args, timeoutMs }),
});
const body = await res.json();
if (op === "tray" && args.item === "quit" && body.ok) {
  // Like `quit`: the answer comes back before the app exits, so wait for the process.
  const pid = Number(state.APP_PID);
  const waited = await waitForAppExit(pid, state.APP_BIN, { timeoutMs: 20000 });
  console.log(
    JSON.stringify(
      waited.exited
        ? { ...body.result, exited: true, pid, waitMs: waited.waitMs }
        : { error: `app (pid ${state.APP_PID}) did not exit within 20000 ms after tray quit` },
      null,
      2
    )
  );
  process.exit(waited.exited ? 0 : 1);
}
console.log(JSON.stringify(body.ok ? body.result : { error: body.error }, null, 2));
process.exit(body.ok ? 0 : 1);

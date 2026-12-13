#!/usr/bin/env node
// Long-running verification server, started by up.sh. It does three jobs:
// 1. Runs the app's own Vite dev server on port 5173 (the debug app's devUrl), with one
//    extra plugin that injects page-client.js into the page and answers /api with 503,
//    so no page request under /api reaches a server outside the test instance.
// 2. Serves a control API on 127.0.0.1:<ctl-port>. drive.mjs posts commands there; the
//    server relays them to the page over Vite's HMR websocket and returns the answer.
// 3. Relays "snap", "status", "quit", "sleep", "wake", "close-window", and "tray <item>" to the
//    debug-only hook in the app (src-tauri/src/dev_drive.rs) and saves snap PNGs in the evidence
//    folder. close-window and tray answer after they read the window state back, and tray open
//    waits for the new page's client to connect (window-ops.mjs).
// 4. Runs "run-now" and "engine-log" on the session's data folder (session-ops.mjs).
// 5. Runs lsof over the test app and its children every second and before each command, and
//    refuses commands once it has opened a protected path (process-isolation.mjs).
// Every command and result is appended to <evidence>/drive-log.jsonl by drive-log.mjs, which
// keeps secret fill values out of the file.

import { appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { connect } from "node:net";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sendDevDriveCommand } from "./dev-drive.mjs";
import { createDriveLog } from "./drive-log.mjs";
import { watchOpenPaths } from "./process-isolation.mjs";
import { guardSetRootOp, guardTauriInvokeRequest, validateVerifyDir } from "./root-guard.mjs";
import { createSessionOps } from "./session-ops.mjs";
import { createWindowOps } from "./window-ops.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), all[i + 1]]);
    return acc;
  }, [])
);
for (const key of ["webapp", "ctl-port", "snap-port", "evidence", "verify-dir"]) {
  if (!args[key]) {
    console.error(`missing --${key}`);
    process.exit(2);
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const webapp = args.webapp;
const evidenceDir = args.evidence;
const rawVerifyDir = args["verify-dir"];
const baseGuardOptions = args["real-home"] ? { realHome: args["real-home"] } : {};
const verifyDir = validateVerifyDir(rawVerifyDir, baseGuardOptions);
const guardOptions = { ...baseGuardOptions, pinnedVerifyDir: verifyDir };
const ctlPort = Number(args["ctl-port"]);
const snapPort = Number(args["snap-port"]);
const driveLog = createDriveLog(join(evidenceDir, "drive-log.jsonl"));
const sessionOps = createSessionOps({ verifyDir, realHome: args["real-home"] });
const enqueueLedgerFile = join(evidenceDir, "enqueued-transfers.jsonl");
mkdirSync(evidenceDir, { recursive: true });

const clientSource = readFileSync(join(here, "page-client.js"), "utf8");
const controlGuardSource = readFileSync(join(here, "control-guard.mjs"), "utf8");
const pageOpsSource = readFileSync(join(here, "page-ops.mjs"), "utf8");
const CLIENT_URL = "/@soulsync-verify/client";
const CONTROL_GUARD_URL = "/@soulsync-verify/control-guard";
const PAGE_OPS_URL = "/@soulsync-verify/page-ops";
const CHECK_ROOT_URL = "/@soulsync-verify/check-root";
const RECORD_ENQUEUE_URL = "/@soulsync-verify/record-enqueue";
const pending = new Map();
let nextId = 1;
let lastHello = null;
// Pages that have connected since the server started. A window created later is a new page.
let helloCount = 0;

function verifyPlugin() {
  return {
    name: "soulsync-verify-drive",
    apply: "serve",
    enforce: "pre",
    configureServer(server) {
      // Runs before Vite's own middleware: /api answers 503, and /@soulsync-verify/check-root
      // authorizes guarded Tauri root commands on the host.
      server.middlewares.use(async (req, res, next) => {
        if (req.url && req.url.startsWith("/api")) {
          res.statusCode = 503;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ error: "sync API blocked by verify-soulsync-desktop" }));
          return;
        }
        if (req.url === CHECK_ROOT_URL) {
          res.setHeader("content-type", "application/json");
          if (req.method !== "POST") {
            res.statusCode = 405;
            res.end(JSON.stringify({ allowed: false, error: "method not allowed" }));
            return;
          }
          let raw = "";
          try {
            for await (const chunk of req) raw += chunk;
          } catch (err) {
            res.statusCode = 400;
            res.end(JSON.stringify({ allowed: false, error: `failed to read check-root body: ${err.message}` }));
            return;
          }
          let payload;
          try {
            payload = JSON.parse(raw);
          } catch {
            res.statusCode = 400;
            res.end(JSON.stringify({ allowed: false, error: "invalid JSON body for check-root" }));
            return;
          }
          try {
            const verdict = guardTauriInvokeRequest(payload?.cmd, payload?.args, rawVerifyDir, guardOptions);
            driveLog.record({ event: "root-guard", cmd: payload?.cmd, args: payload?.args, allowed: true, canonicalPath: verdict.canonicalPath });
            res.statusCode = 200;
            res.end(JSON.stringify(verdict));
          } catch (err) {
            const message = err && err.message ? err.message : String(err);
            driveLog.record({ event: "root-guard", cmd: payload?.cmd, args: payload?.args, allowed: false, error: message });
            res.statusCode = 403;
            res.end(JSON.stringify({ allowed: false, error: message }));
          }
          return;
        }
        if (req.url === RECORD_ENQUEUE_URL) {
          res.setHeader("content-type", "application/json");
          if (req.method !== "POST") {
            res.statusCode = 405;
            res.end(JSON.stringify({ ok: false, error: "method not allowed" }));
            return;
          }
          let raw = "";
          try {
            for await (const chunk of req) raw += chunk;
          } catch (err) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: `failed to read record-enqueue body: ${err.message}` }));
            return;
          }
          let payload;
          try {
            payload = JSON.parse(raw);
          } catch {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: "invalid JSON body for record-enqueue" }));
            return;
          }
          const entries = Array.isArray(payload?.entries) ? payload.entries : [];
          if (entries.length === 0) {
            res.statusCode = 400;
            res.end(JSON.stringify({ ok: false, error: "record-enqueue requires a non-empty entries array" }));
            return;
          }
          const valid = [];
          for (const entry of entries) {
            if (
              !entry ||
              typeof entry !== "object" ||
              (entry.cmd !== "enqueue_search_result" && entry.cmd !== "enqueue_peer_folder") ||
              typeof entry.songId !== "string" ||
              !entry.songId.trim() ||
              typeof entry.username !== "string" ||
              !entry.username.trim() ||
              typeof entry.filename !== "string" ||
              !entry.filename.trim() ||
              typeof entry.size !== "number" ||
              !Number.isFinite(entry.size) ||
              entry.size <= 0
            ) {
              res.statusCode = 400;
              res.end(JSON.stringify({ ok: false, error: "invalid enqueue ledger entry" }));
              return;
            }
            valid.push({
              ts: new Date().toISOString(),
              cmd: entry.cmd,
              songId: entry.songId.trim(),
              username: entry.username.trim(),
              filename: entry.filename,
              size: entry.size,
            });
          }
          for (const rec of valid) {
            appendFileSync(enqueueLedgerFile, JSON.stringify(rec) + "\n");
          }
          driveLog.record({
            event: "enqueue-recorded",
            cmd: valid[0].cmd,
            songId: valid[0].songId,
            count: valid.length,
          });
          res.statusCode = 200;
          res.end(JSON.stringify({ ok: true, recorded: valid.length }));
          return;
        }
        next();
      });
      server.ws.on("soulsync-verify:hello", (data) => {
        lastHello = { ...data, at: new Date().toISOString() };
        helloCount += 1;
        driveLog.record({ event: "page-hello", data });
      });
      server.ws.on("soulsync-verify:res", (data) => {
        const entry = pending.get(data.id);
        if (!entry) return;
        pending.delete(data.id);
        clearTimeout(entry.timer);
        entry.resolve(data);
      });
    },
    resolveId(id) {
      if (id === CLIENT_URL) return "\0soulsync-verify-client";
      if (id === CONTROL_GUARD_URL) return "\0soulsync-verify-control-guard";
      if (id === PAGE_OPS_URL) return "\0soulsync-verify-page-ops";
      return null;
    },
    load(id) {
      if (id === "\0soulsync-verify-client") return clientSource;
      if (id === "\0soulsync-verify-control-guard") return controlGuardSource;
      if (id === "\0soulsync-verify-page-ops") return pageOpsSource;
      return null;
    },
    transform(code, id) {
      if (id.split("?")[0].endsWith("/src/adapters/runtime.ts")) {
        const target = /const invoke\s*=\s*[^;]*__TAURI_INTERNALS__\?\.\s*invoke;/;
        if (!target.test(code)) {
          throw new Error(
            "verify-soulsync-desktop: cannot locate __TAURI_INTERNALS__.invoke in runtime.ts to install root guard"
          );
        }
        return code.replace(
          target,
          'const invoke = (window as unknown as { __SOULSYNC_VERIFY_INVOKE__?: TauriInvokeFn }).__SOULSYNC_VERIFY_INVOKE__; if (typeof invoke !== "function") { throw new Error("blocked by verify root guard: guarded Tauri invoke is not initialized"); }'
        );
      }
      return null;
    },
    transformIndexHtml() {
      return [{ tag: "script", attrs: { type: "module", src: CLIENT_URL }, injectTo: "head-prepend" }];
    },
  };
}

const viteUrl = pathToFileURL(join(webapp, "node_modules/vite/dist/node/index.js")).href;
const { createServer } = await import(viteUrl);
const vite = await createServer({
  root: webapp,
  configFile: join(webapp, "vite.config.ts"),
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  plugins: [verifyPlugin()],
});
await vite.listen();
console.log("vite ready on http://localhost:5173");

function sendToPage(op, opArgs, timeoutMs) {
  return new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ id, ok: false, error: `page did not answer within ${timeoutMs} ms (is the app window open?)` });
    }, timeoutMs);
    pending.set(id, { resolve, timer });
    vite.ws.send("soulsync-verify:cmd", { id, op, args: opArgs });
  });
}

function snapshot(name) {
  return new Promise((resolve) => {
    const safe = String(name || "shot").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/\.png$/i, "");
    const socket = connect(snapPort, "127.0.0.1");
    const chunks = [];
    socket.setTimeout(15000, () => socket.destroy(new Error("snapshot hook timed out")));
    socket.on("connect", () => socket.write("snap\n"));
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", (err) =>
      resolve({ ok: false, error: `snapshot hook unreachable on 127.0.0.1:${snapPort}: ${err.message}` })
    );
    socket.on("close", () => {
      const buf = Buffer.concat(chunks);
      const nl = buf.indexOf(10);
      const header = buf.subarray(0, nl).toString();
      if (!header.startsWith("OK ")) {
        resolve({ ok: false, error: header || "empty reply from snapshot hook" });
        return;
      }
      const png = buf.subarray(nl + 1);
      if (png.length !== Number(header.slice(3))) {
        resolve({ ok: false, error: `short PNG: ${png.length} of ${header.slice(3)} bytes` });
        return;
      }
      const path = join(evidenceDir, `${safe}.png`);
      writeFileSync(path, png);
      resolve({ ok: true, result: { path, bytes: png.length, width: png.readUInt32BE(16), height: png.readUInt32BE(20) } });
    });
  });
}

function queryDevDriveStatus() {
  return new Promise((resolve) => {
    const socket = connect(snapPort, "127.0.0.1");
    const chunks = [];
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    socket.setTimeout(2000, () => {
      socket.destroy();
      finish(null);
    });
    socket.on("connect", () => socket.write("status\n"));
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", () => finish(null));
    socket.on("close", () => {
      const line = Buffer.concat(chunks).toString("utf8").trim();
      if (!line.startsWith("OK ")) {
        finish(null);
        return;
      }
      try {
        finish(JSON.parse(line.slice(3)));
      } catch {
        finish(null);
      }
    });
  });
}

const windowOps = createWindowOps({
  sendHook: (line) => sendDevDriveCommand(snapPort, line, { timeoutMs: 10000 }),
  queryStatus: queryDevDriveStatus,
  helloCount: () => helloCount,
});

// Every failure of the session so far. state.env is absent before the launch and after down.sh.
async function isolationFailures() {
  try {
    return await watchOpenPaths(rawVerifyDir, baseGuardOptions);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    return [`the check could not run: ${err.message}`];
  }
}

// A file a child holds for a few seconds between two commands is seen too.
async function watchIsolation() {
  await isolationFailures();
  setTimeout(watchIsolation, 1000);
}
watchIsolation();

const ctl = createHttpServer(async (req, res) => {
  const reply = (status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && req.url === "/status") {
    const app = await queryDevDriveStatus();
    reply(200, { ok: true, vitePort: 5173, snapPort, evidenceDir, verifyDir, page: lastHello, app, pendingCommands: pending.size });
    return;
  }
  if (req.method !== "POST" || req.url !== "/cmd") {
    reply(404, { ok: false, error: "use GET /status or POST /cmd" });
    return;
  }
  let raw = "";
  for await (const chunk of req) raw += chunk;
  let cmd;
  try {
    cmd = JSON.parse(raw);
  } catch {
    reply(400, { ok: false, error: "body must be JSON {op, args}" });
    return;
  }
  const started = Date.now();
  let out;
  const isolation = await isolationFailures();
  if (isolation.length > 0) {
    out = { ok: false, error: `isolation failure, run down.sh: ${isolation.join("; ")}` };
  } else if (cmd.op === "snap") {
    out = await snapshot(cmd.args?.name);
  } else if (cmd.op === "quit" || cmd.op === "sleep" || cmd.op === "wake") {
    out = await sendDevDriveCommand(snapPort, cmd.op, { timeoutMs: Number(cmd.timeoutMs) || 5000 });
  } else if (cmd.op === "close-window") {
    out = await windowOps.closeWindow();
  } else if (cmd.op === "tray") {
    out = await windowOps.tray(cmd.args?.item);
  } else if (cmd.op === "run-now" || cmd.op === "engine-log") {
    try {
      if (cmd.op === "run-now") {
        const result = await sessionOps.runNow();
        out = { ok: result.exitCode === 0, result };
      } else {
        out = { ok: true, result: sessionOps.engineLog(cmd.args) };
      }
    } catch (err) {
      out = { ok: false, error: err && err.message ? err.message : String(err) };
    }
  } else if (cmd.op === "set-root") {
    try {
      const checked = guardSetRootOp(cmd.args, rawVerifyDir, guardOptions);
      out = await sendToPage(
        "set-root",
        { kind: checked.kind, path: checked.canonicalPath },
        Number(cmd.timeoutMs) || 15000
      );
    } catch (err) {
      out = { ok: false, error: err && err.message ? err.message : String(err) };
    }
  } else {
    out = await sendToPage(cmd.op, cmd.args || {}, Number(cmd.timeoutMs) || 15000);
  }
  const body = { ok: out.ok, op: cmd.op, ms: Date.now() - started, result: out.result, error: out.error };
  driveLog.command(cmd, body);
  reply(200, body);
});
ctl.listen(ctlPort, "127.0.0.1", () => console.log(`control API ready on http://127.0.0.1:${ctlPort}`));

async function shutdown() {
  ctl.close();
  await vite.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

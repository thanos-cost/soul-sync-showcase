// A fake verify session for the isolation tests: the folders up.sh makes, made-up stand-ins for
// the owner's folders, and a node process standing in for the debug app. Nothing here touches the
// real ones.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP_ID = "com.soulsync.desktop";

// The app binary's stand-in. It holds FAKE_OPEN files open, listens on FAKE_SOCKET, starts one
// child per FAKE_CHILD_OPEN, and prints READY when all of that is true.
const FAKE_APP = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const { spawn } = require("node:child_process");

// A second launch hands over to the running app and exits.
if (process.env.FAKE_EXIT) process.exit(0);

const held = JSON.parse(process.env.FAKE_OPEN || "[]").map((p) => fs.openSync(p, "r"));
process.on("SIGUSR1", () => {
  for (const fd of held.splice(0)) fs.closeSync(fd);
  console.log("CLOSED");
});

const waits = [];
if (process.env.FAKE_SOCKET) {
  waits.push(new Promise((done) => net.createServer().listen(process.env.FAKE_SOCKET, done)));
}
for (const file of JSON.parse(process.env.FAKE_CHILD_OPEN || "[]")) {
  const child = spawn(
    process.execPath,
    ["-e", "require('node:fs').openSync(process.argv[1]);console.log('up');setInterval(()=>{},1000)", file],
    { stdio: ["ignore", "pipe", "inherit"] }
  );
  waits.push(new Promise((done) => child.stdout.once("data", done)));
}
setInterval(() => {}, 1000);
Promise.all(waits).then(() => console.log("READY"));
`;

// The socket the app binds for a data folder, as webapp/src-tauri/src/single_instance.rs
// documents it. process-isolation.test.mjs pins the module's copy against a literal.
export function socketFor(dataDir) {
  const canonical = fs.existsSync(dataDir) ? fs.realpathSync.native(dataDir) : dataDir;
  const hex = crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 16);
  return `/tmp/soulsync-${hex}.sock`;
}

// One line as the app's stdout tracing layer writes it to app.log, color codes included.
export function logLine(message) {
  return `\x1b[2m2026-12-08T10:00:00.000000Z\x1b[0m \x1b[32m INFO\x1b[0m \x1b[2msoulsync_desktop_lib\x1b[0m\x1b[2m:\x1b[0m ${message}`;
}

export const overrideLine = (dataDir, cacheDir = path.join(dataDir, "caches")) =>
  logLine(`data folder override active (SOULSYNC_DATA_DIR): data_dir=${dataDir}, cache_dir=${cacheDir}`);

export const boundLine = (socket) => logLine(`single-instance guard bound at ${socket}`);

export function makeSession({ testData = true } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-isolation-")));
  const verifyDir = path.join(base, "verify");
  const isoHome = path.join(verifyDir, "home");
  const logDir = path.join(verifyDir, "logs");
  const evidenceDir = path.join(verifyDir, "evidence", "run-1");
  const dataDir = testData
    ? path.join(base, "scratch data")
    : path.join(isoHome, "Library", "Application Support", APP_ID);
  const ownerHome = path.join(base, "OwnerHome");
  const owner = {
    appFolder: path.join(ownerHome, "Library", "Application Support", APP_ID),
    caches: path.join(ownerHome, "Library", "Caches", APP_ID),
    music: path.join(base, "OwnerMusic"),
    checkout: path.join(base, "owner-checkout"),
  };
  const appBin = path.join(base, "soulsync");
  for (const dir of [logDir, evidenceDir, dataDir, owner.appFolder, owner.caches, owner.music, path.join(owner.checkout, "data")]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(appBin, FAKE_APP, { mode: 0o755 });

  const env = {
    HOME: isoHome,
    CFFIXED_USER_HOME: isoHome,
    SOULSYNC_VERIFY_ROOT_LIMIT: verifyDir,
    ...(testData ? { SOULSYNC_DATA_DIR: dataDir } : {}),
  };
  const processes = [];
  const sockets = [];

  const session = {
    base,
    verifyDir,
    isoHome,
    logDir,
    evidenceDir,
    dataDir,
    appBin,
    owner,
    env,
    testData,
    options: { realHome: ownerHome, musicRoot: owner.music, ownerCheckout: owner.checkout },

    // A file with made-up content, creating its folders.
    file(...parts) {
      const file = path.join(...parts);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "made up\n");
      return file;
    },

    writeState(extra = {}) {
      const state = {
        APP_PID: "",
        APP_BIN: appBin,
        SERVER_PID: "",
        CTL_PORT: "1",
        SNAP_PORT: "1",
        TARGET_DIR: path.join(base, "target"),
        EVIDENCE_DIR: evidenceDir,
        TEST_DATA_MODE: testData ? "1" : "0",
        DATA_DIR: testData ? dataDir : "",
        ...extra,
      };
      fs.writeFileSync(
        path.join(verifyDir, "state.env"),
        Object.entries(state).map(([k, v]) => `${k}='${v}'\n`).join("")
      );
    },

    writeLog(lines, name = "app.log") {
      fs.writeFileSync(path.join(logDir, name), lines.join("\n") + "\n");
    },

    // The lines a healthy app on this session's data folder writes.
    healthyLog() {
      return [...(testData ? [overrideLine(dataDir)] : []), boundLine(socketFor(dataDir))];
    },

    // Start the fake app the way up.sh starts the real one: its own session, the given
    // environment. Records nothing; the caller decides what up.sh would have recorded.
    async spawnApp({ open = [], childOpen = [], socket, extraEnv = {} } = {}) {
      if (socket) sockets.push(socket);
      const child = spawn(process.execPath, [appBin], {
        detached: true,
        stdio: ["ignore", "pipe", "inherit"],
        env: {
          PATH: process.env.PATH,
          ...env,
          ...extraEnv,
          FAKE_OPEN: JSON.stringify(open),
          FAKE_CHILD_OPEN: JSON.stringify(childOpen),
          ...(socket ? { FAKE_SOCKET: socket } : {}),
        },
      });
      processes.push(child);
      child.lines = "";
      child.stdout.on("data", (chunk) => {
        child.lines += chunk;
      });
      child.said = async (word) => {
        const until = Date.now() + 10000;
        while (!child.lines.includes(word)) {
          if (Date.now() > until || child.exitCode !== null) {
            throw new Error(`fake app never printed ${word}: ${child.lines}`);
          }
          await new Promise((r) => setTimeout(r, 10));
        }
      };
      await child.said("READY");
      return child;
    },

    envArgs() {
      return Object.entries(env).map(([k, v]) => `${k}=${v}`);
    },

    cleanup() {
      for (const child of processes) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
      }
      for (const socket of sockets) fs.rmSync(socket, { force: true });
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
  return session;
}

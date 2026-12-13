// Isolation of the running verify session, judged on the test app and its child processes. The
// owner's installed app writes to its own folders all day, so an unchanged folder proves nothing.
//
// Every failure is also written to <evidence>/isolation-failures.txt and fails each later check of
// the session, so a file that was closed again still fails down.sh. The records hold paths and
// process names only.

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import { isAppProcessAlive } from "./dev-drive.mjs";
import { DEFAULT_MUSIC_ROOT } from "./root-guard.mjs";
import { readSessionState } from "./session-ops.mjs";

const APP_ID = "com.soulsync.desktop";
const DEFAULT_OWNER_CHECKOUT = "/Volumes/SSD/dev/projects/soul-sync";
const LAUNCHES = "isolation-environment.jsonl";
const OPEN_PATHS = "isolation-lsof.tsv";
const FAILURES = "isolation-failures.txt";
const LOG_LINES = "isolation-log-lines.txt";
const ENV_KEYS = ["HOME", "CFFIXED_USER_HOME", "SOULSYNC_DATA_DIR", "SOULSYNC_VERIFY_ROOT_LIMIT"];
const OVERRIDE_LINE = /data folder override active \(SOULSYNC_DATA_DIR\): data_dir=(.*), cache_dir=(.*)$/;
const BOUND_LINE = /single-instance guard bound at (.*)$/;

const appDataDir = (home) => path.join(home, "Library", "Application Support", APP_ID);

// The real path of `p`, resolving the nearest existing ancestor when `p` itself is gone.
function resolvePath(p) {
  const tail = [];
  let current = path.resolve(p);
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(p);
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isSameOrInside(candidate, parent) {
  // macOS volumes ignore case by default, so a differently cased spelling is the same file.
  const fold = (p) => (process.platform === "darwin" ? p.toLowerCase() : p);
  const rel = path.relative(fold(parent), fold(candidate));
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

// webapp/src-tauri/src/single_instance.rs: /tmp/soulsync-<16 hex of SHA-256 of the canonical
// data folder path>.sock.
export function socketPathFor(dataDir) {
  const hex = crypto.createHash("sha256").update(resolvePath(dataDir)).digest("hex").slice(0, 16);
  return `/tmp/soulsync-${hex}.sock`;
}

// What the test app must never open. SOULSYNC_VERIFY_EXTRA_PROTECTED (colon separated) only adds
// to the list, so a run can show the check failing without going near the owner's files.
export function protectedPaths({
  realHome = os.userInfo().homedir,
  musicRoot = DEFAULT_MUSIC_ROOT,
  ownerCheckout = DEFAULT_OWNER_CHECKOUT,
  extraProtected = (process.env.SOULSYNC_VERIFY_EXTRA_PROTECTED || "").split(":").filter(Boolean),
} = {}) {
  const ownerData = appDataDir(realHome);
  const songsDb = path.join(ownerCheckout, "data", "songs.db");
  return [
    ["the owner's app folder", ownerData],
    ["the owner's Caches folder", path.join(realHome, "Library", "Caches", APP_ID)],
    ["the music library", musicRoot],
    ...["", "-journal", "-wal", "-shm"].map((suffix) => ["the owner's songs.db", songsDb + suffix]),
    ["the owner's single-instance socket", socketPathFor(ownerData)],
    ...extraProtected.map((p) => ["a protected path", p]),
  ].map(([label, p]) => ({ label, path: p, resolved: resolvePath(p) }));
}

function protectionOf(openPath, guarded) {
  const resolved = resolvePath(openPath);
  return guarded.find((g) => isSameOrInside(resolved, g.resolved) || isSameOrInside(openPath, g.path));
}

// stdout of a command whose exit status 1 means "nothing found".
function output(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 15000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err && err.code !== 1) reject(new Error(`${command} failed: ${err.code ?? err.signal}`));
      else resolve(stdout);
    });
  });
}

const pidsFrom = (stdout) => stdout.split("\n").map(Number).filter((pid) => pid > 1);

// The app, every descendant of it, and whatever is left in its process group (up.sh starts the
// app as its own session, so a child that outlived the app is still in that group).
async function sessionPids(appPid, appBin) {
  const alive = isAppProcessAlive(appPid, appBin);
  // Another program holding the pid now: the app is gone and the group is not ours.
  if (!alive && isAppProcessAlive(appPid)) return [];
  const pids = new Set(pidsFrom(await output("pgrep", ["-g", String(appPid)])));
  if (alive) pids.add(appPid);
  let frontier = [...pids];
  while (frontier.length > 0) {
    const children = pidsFrom(await output("pgrep", ["-P", frontier.join(",")]));
    frontier = children.filter((pid) => !pids.has(pid));
    for (const pid of frontier) pids.add(pid);
  }
  return [...pids];
}

// Every file path the processes have open, as {pid, name, path}.
async function openFiles(pids) {
  const stdout = await output("lsof", ["-w", "-nP", "-F", "pcn", "-p", pids.join(",")]);
  const files = [];
  let pid = 0;
  let name = "";
  for (const line of stdout.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") pid = Number(value);
    else if (line[0] === "c") name = value;
    else if (line[0] === "n" && value.startsWith("/")) files.push({ pid, name, path: value });
  }
  return files;
}

function readLines(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
}

function appendNew(file, lines) {
  const known = new Set(readLines(file));
  const added = [...new Set(lines)].filter((line) => !known.has(line));
  if (added.length > 0) fs.appendFileSync(file, added.join("\n") + "\n");
}

// What up.sh started the app with. Only these variables are kept, never the rest of the shell's.
export function recordLaunch(verifyDir, { pid, envArgs }) {
  const { EVIDENCE_DIR } = readSessionState(verifyDir);
  const env = Object.fromEntries(
    envArgs
      .filter((arg) => arg.includes("="))
      .map((arg) => [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)])
      .filter(([name]) => ENV_KEYS.includes(name))
  );
  const dataDir = env.SOULSYNC_DATA_DIR || appDataDir(env.HOME || "");
  const record = { pid: Number(pid), env, dataDir, socket: socketPathFor(dataDir) };
  fs.appendFileSync(path.join(EVIDENCE_DIR, LAUNCHES), JSON.stringify(record) + "\n");
}

async function lsofPass(session, guarded) {
  const appPid = Number(session.APP_PID);
  const failed = [];
  if (!(appPid > 1) || !session.APP_BIN) return { failed, pids: [] };
  const pids = await sessionPids(appPid, session.APP_BIN);
  if (pids.length === 0) return { failed, pids };
  const files = await openFiles(pids);
  if (files.length === 0 && isAppProcessAlive(appPid, session.APP_BIN)) {
    failed.push(`lsof: could not list the open files of the test app (pid ${appPid})`);
  }
  appendNew(
    path.join(session.EVIDENCE_DIR, OPEN_PATHS),
    files.map((f) => `${f.pid}\t${f.name}\t${f.path}`)
  );
  for (const file of files) {
    const hit = protectionOf(file.path, guarded);
    if (hit) failed.push(`lsof: ${file.name} (pid ${file.pid}) has ${file.path} open, inside ${hit.label}`);
  }
  return { failed, pids };
}

// The data folder this session's app must use.
function sessionDataDir(verifyDir, session) {
  return session.TEST_DATA_MODE === "1" ? session.DATA_DIR : appDataDir(path.join(verifyDir, "home"));
}

// What every launch was started with, and what the running app has now.
async function environmentCheck(verifyDir, session) {
  const failed = [];
  const launches = readLines(path.join(session.EVIDENCE_DIR, LAUNCHES)).map((line) => JSON.parse(line));
  const appPid = Number(session.APP_PID);
  const launch = launches.findLast((l) => l.pid === appPid);
  if (!launch) failed.push(`environment: no launch record for the app (pid ${appPid})`);

  const isoHome = path.join(verifyDir, "home");
  const expected = {
    HOME: isoHome,
    CFFIXED_USER_HOME: isoHome,
    SOULSYNC_DATA_DIR: session.TEST_DATA_MODE === "1" ? session.DATA_DIR : undefined,
    SOULSYNC_VERIFY_ROOT_LIMIT: verifyDir,
  };
  const same = (a, b) => (a && b ? resolvePath(a) === resolvePath(b) : a === b);
  for (const { pid, env } of launches) {
    for (const name of ENV_KEYS) {
      if (!same(env[name], expected[name])) {
        failed.push(
          `environment: pid ${pid} was started with ${name}=${env[name] ?? "(unset)"}, expected ${expected[name] ?? "(unset)"}`
        );
      }
    }
  }

  if (launch && isAppProcessAlive(appPid, session.APP_BIN)) {
    // ps prints the whole environment. It is only searched here, never kept or printed.
    const running = ` ${(await output("ps", ["eww", "-o", "command=", "-p", String(appPid)])).trim()} `;
    for (const name of ENV_KEYS) {
      const value = launch.env[name];
      const matches = value === undefined ? !running.includes(` ${name}=`) : running.includes(` ${name}=${value} `);
      if (!matches && isAppProcessAlive(appPid, session.APP_BIN)) {
        failed.push(`environment: the running app (pid ${appPid}) does not have ${name}=${value ?? "(unset)"}`);
      }
    }
  }

  const passed = `environment: HOME and CFFIXED_USER_HOME are ${isoHome}, SOULSYNC_DATA_DIR is ${expected.SOULSYNC_DATA_DIR ?? "unset"}, SOULSYNC_VERIFY_ROOT_LIMIT is ${verifyDir}`;
  return { failed, passed };
}

// The app's own account of where its paths come from: the override line, and the single-instance
// socket, whose name is a hash of the data folder it resolved.
function logCheck(verifyDir, session, ownerSocket) {
  const failed = [];
  const dataDir = sessionDataDir(verifyDir, session);
  const overridden = session.TEST_DATA_MODE === "1";
  const kept = [];
  const seen = { override: false, bound: false };

  for (const name of ["app.log", "second-instance.log"]) {
    for (const raw of readLines(path.join(verifyDir, "logs", name))) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
      const override = OVERRIDE_LINE.exec(line);
      const bound = BOUND_LINE.exec(line);
      if (!override && !bound) continue;
      kept.push(`${name}: ${line}`);
      if (override) {
        seen.override ||= name === "app.log";
        if (!overridden) {
          failed.push(`log: ${name} says the data folder override is active in a session without one`);
          continue;
        }
        for (const folder of override.slice(1)) {
          if (!isSameOrInside(resolvePath(folder), resolvePath(dataDir))) {
            failed.push(`log: ${name} puts ${folder} outside the session's data folder ${dataDir}`);
          }
        }
      } else {
        seen.bound ||= name === "app.log";
        if (bound[1] === ownerSocket) {
          failed.push(`socket: the app bound ${bound[1]}, the one of the owner's data folder`);
        } else if (bound[1] !== socketPathFor(dataDir)) {
          failed.push(`socket: the app bound ${bound[1]}, not the one of its data folder ${dataDir}`);
        }
      }
    }
  }
  if (overridden && !seen.override) failed.push('log: no "data folder override active" line in app.log');
  if (!seen.bound) failed.push('log: no "single-instance guard bound" line in app.log');

  fs.writeFileSync(path.join(session.EVIDENCE_DIR, LOG_LINES), kept.map((line) => line + "\n").join(""));
  const passed = `log: the app's data folder is ${dataDir} (socket ${socketPathFor(dataDir)})`;
  return { failed, passed };
}

// Keep `failed` with the session's earlier failures and return them all.
function remember(session, failed) {
  const file = path.join(session.EVIDENCE_DIR, FAILURES);
  if (failed.length > 0) appendNew(file, failed);
  return readLines(file);
}

// One lsof pass over the test app and its children. Returns every failure of the session so far.
export async function watchOpenPaths(verifyDir, options = {}) {
  const session = readSessionState(verifyDir);
  const { failed } = await lsofPass(session, protectedPaths(options));
  return remember(session, failed);
}

// The whole check, as {passed, failed}: environment, log lines with the socket, and lsof, plus
// every failure the session has had.
export async function checkIsolation(verifyDir, options = {}) {
  const session = readSessionState(verifyDir);
  if (!(Number(session.APP_PID) > 1)) {
    return { passed: ["no app was launched"], failed: remember(session, []) };
  }
  const guarded = protectedPaths(options);
  const ownerSocket = socketPathFor(appDataDir(options.realHome ?? os.userInfo().homedir));
  const environment = await environmentCheck(verifyDir, session);
  const log = logCheck(verifyDir, session, ownerSocket);
  const lsof = await lsofPass(session, guarded);
  lsof.passed = `lsof: no protected path open in the test app and its children (${lsof.pids.length} processes now)`;

  const results = [environment, log, lsof];
  return {
    passed: results.filter((r) => r.failed.length === 0).map((r) => r.passed),
    failed: remember(session, results.flatMap((r) => r.failed)),
  };
}

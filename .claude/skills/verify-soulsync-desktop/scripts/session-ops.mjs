// Host-side commands on the running session's data folder: `soulsync run-now` and reading
// engine.log. server.mjs runs them, so drive-log.jsonl records them like page commands.
// Each call reads state.env again, because up.sh --relaunch-app rewrites it.

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { validatePlannedScratchDir } from "./root-guard.mjs";

const APP_ID = "com.soulsync.desktop";
const RUN_NOW_TIMEOUT_MS = 30000;
const DEFAULT_LOG_LINES = 50;

export function readSessionState(verifyDir) {
  return Object.fromEntries(
    fs
      .readFileSync(path.join(verifyDir, "state.env"), "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i), l.slice(i + 1).replace(/^'|'$/g, "")];
      })
  );
}

function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

export function createSessionOps({ verifyDir, realHome }) {
  const isoHome = path.join(verifyDir, "home");

  // The same folder lib.sh's active_data_dir names, refused when it is in the music library
  // or the real ~/Library.
  function session() {
    const state = readSessionState(verifyDir);
    const dataDir =
      state.TEST_DATA_MODE === "1" && state.DATA_DIR
        ? state.DATA_DIR
        : path.join(isoHome, "Library", "Application Support", APP_ID);
    return { appBin: state.APP_BIN, dataDir: validatePlannedScratchDir(dataDir, { realHome }) };
  }

  async function runNow() {
    const { appBin, dataDir } = session();
    const env = { ...process.env, HOME: isoHome, CFFIXED_USER_HOME: isoHome };
    delete env.SOULSYNC_DATA_DIR;
    return new Promise((resolve, reject) => {
      execFile(
        appBin,
        ["run-now", "--data-dir", dataDir],
        { env, timeout: RUN_NOW_TIMEOUT_MS },
        (err, stdout, stderr) => {
          if (err && typeof err.code !== "number") {
            reject(new Error(`soulsync run-now did not finish: ${err.message}`));
            return;
          }
          resolve({ exitCode: err ? err.code : 0, dataDir, stdout, stderr });
        }
      );
    });
  }

  // Only <data folder>/logs/engine.log, and only as a real file in a real folder, so a link
  // can never turn this into a read of secrets.json.
  function engineLog({ lines = DEFAULT_LOG_LINES, grep } = {}) {
    const logs = path.join(session().dataDir, "logs");
    const file = path.join(logs, "engine.log");
    for (const target of [logs, file]) {
      const stat = lstatOrNull(target);
      if (!stat) {
        throw new Error(`no engine.log at "${file}". The built-in engine creates it when it starts.`);
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`refused: "${target}" is a symlink`);
      }
    }
    const all = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    const pattern = grep === undefined ? null : new RegExp(grep);
    const matching = pattern ? all.filter((line) => pattern.test(line)) : all;
    return { path: file, matched: matching.length, lines: matching.slice(-lines) };
  }

  return { runNow, engineLog };
}

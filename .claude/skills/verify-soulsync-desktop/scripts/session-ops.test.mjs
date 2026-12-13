import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createSessionOps } from "./session-ops.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

// A verify folder with a state.env as up.sh writes it, and a shell script standing in for the
// debug app binary. The script prints what it was given and exits with FAKE_EXIT.
function makeSession({ testData = true, exitCode = 0 } = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-session-ops-")));
  const verifyDir = path.join(base, "verify");
  const isoHome = path.join(verifyDir, "home");
  const dataDir = testData
    ? path.join(base, "test data")
    : path.join(isoHome, "Library", "Application Support", "com.soulsync.desktop");
  const appBin = path.join(base, "soulsync");
  const fakeHome = path.join(base, "RealHome");
  for (const dir of [verifyDir, isoHome, dataDir, path.join(fakeHome, "Library")]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(
    appBin,
    `#!/bin/sh\nfor a in "$@"; do echo "arg=$a"; done\necho "home=$HOME"\necho "override=\${SOULSYNC_DATA_DIR:-unset}"\necho "to stderr" >&2\nexit ${exitCode}\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(verifyDir, "state.env"),
    [
      `APP_BIN='${appBin}'`,
      `TEST_DATA_MODE='${testData ? 1 : 0}'`,
      `DATA_DIR='${testData ? dataDir : ""}'`,
    ].join("\n") + "\n"
  );
  return {
    base,
    verifyDir,
    isoHome,
    dataDir,
    fakeHome,
    ops: createSessionOps({ verifyDir, realHome: fakeHome }),
    writeLog(text) {
      fs.mkdirSync(path.join(dataDir, "logs"), { recursive: true });
      fs.writeFileSync(path.join(dataDir, "logs", "engine.log"), text);
    },
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test("run-now calls the session's debug binary on its data folder, away from the real home", async () => {
  for (const testData of [true, false]) {
    const s = makeSession({ testData });
    try {
      const out = await s.ops.runNow();
      assert.equal(out.exitCode, 0);
      assert.deepEqual(out.stdout.trim().split("\n"), [
        "arg=run-now",
        "arg=--data-dir",
        `arg=${s.dataDir}`,
        `home=${s.isoHome}`,
        "override=unset",
      ]);
      assert.equal(out.stderr, "to stderr\n");
    } finally {
      s.cleanup();
    }
  }
});

test("run-now reports a refusal's exit status and output instead of throwing", async () => {
  const s = makeSession({ exitCode: 1 });
  try {
    const out = await s.ops.runNow();
    assert.equal(out.exitCode, 1);
    assert.equal(out.stderr, "to stderr\n");
  } finally {
    s.cleanup();
  }
});

test("engine-log returns the last lines, and the last matching lines with a pattern", () => {
  const s = makeSession();
  try {
    s.writeLog("one slskd logged in\ntwo dest root available\nthree slskd logged in\nfour\n");
    assert.deepEqual(s.ops.engineLog({ lines: 2 }), {
      path: path.join(s.dataDir, "logs", "engine.log"),
      matched: 4,
      lines: ["three slskd logged in", "four"],
    });
    const grepped = s.ops.engineLog({ grep: "slskd logged in|yt-dlp ready" });
    assert.equal(grepped.matched, 2);
    assert.deepEqual(grepped.lines, ["one slskd logged in", "three slskd logged in"]);
    assert.deepEqual(s.ops.engineLog({ grep: "logged in", lines: 1 }).lines, ["three slskd logged in"]);
  } finally {
    s.cleanup();
  }
});

test("engine-log fails when there is no log, and never follows a link to another file", () => {
  const s = makeSession();
  try {
    assert.throws(() => s.ops.engineLog(), /no engine\.log/);

    const secrets = path.join(s.dataDir, "secrets.json");
    fs.writeFileSync(secrets, '{"made_up":"value-9921"}', { mode: 0o600 });
    const logs = path.join(s.dataDir, "logs");
    fs.mkdirSync(logs);
    fs.symlinkSync(secrets, path.join(logs, "engine.log"));
    assert.throws(
      () => s.ops.engineLog(),
      (err) => /symlink/.test(err.message) && !err.message.includes("value-9921")
    );

    // A linked logs folder is refused too.
    fs.rmSync(logs, { recursive: true });
    const elsewhere = path.join(s.base, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, "engine.log"), "not ours\n");
    fs.symlinkSync(elsewhere, logs);
    assert.throws(() => s.ops.engineLog(), /symlink/);
  } finally {
    s.cleanup();
  }
});

test("run-now and engine-log refuse a data folder inside the real ~/Library", async () => {
  const s = makeSession();
  try {
    const owned = path.join(s.fakeHome, "Library", "Application Support", "com.soulsync.desktop");
    fs.mkdirSync(path.join(owned, "logs"), { recursive: true });
    fs.writeFileSync(path.join(owned, "logs", "engine.log"), "the owner's log\n");
    const state = path.join(s.verifyDir, "state.env");
    fs.writeFileSync(state, fs.readFileSync(state, "utf8").replace(s.dataDir, owned));

    await assert.rejects(s.ops.runNow(), /real home or ~\/Library/);
    assert.throws(() => s.ops.engineLog(), /real home or ~\/Library/);
  } finally {
    s.cleanup();
  }
});

// drive.mjs against a stand-in control server that records what it was asked.
async function drive(s, args, answer) {
  const asked = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    asked.push(JSON.parse(raw));
    res.end(JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.appendFileSync(path.join(s.verifyDir, "state.env"), `CTL_PORT='${server.address().port}'\n`);
  try {
    const result = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [path.join(here, "drive.mjs"), ...args],
        { env: { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir } },
        (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })
      );
    });
    return { ...result, asked };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("drive.mjs run-now exits with soulsync's own exit status and prints its output", async () => {
  const s = makeSession();
  try {
    const result = { exitCode: 2, stdout: "", stderr: "usage: soulsync run-now\n" };
    const out = await drive(s, ["run-now"], { ok: false, result });
    assert.equal(out.status, 2);
    assert.deepEqual(JSON.parse(out.stdout), result);
  } finally {
    s.cleanup();
  }
});

test("drive.mjs engine-log passes --lines and --grep and rejects anything else", async () => {
  const s = makeSession();
  try {
    const out = await drive(s, ["engine-log", "--grep", "wake", "--lines", "5"], {
      ok: true,
      result: { lines: [] },
    });
    assert.equal(out.status, 0);
    assert.deepEqual(out.asked[0].args, { grep: "wake", lines: 5 });

    for (const bad of [["--lines", "0"], ["--lines"], ["--grep"], ["secrets.json"]]) {
      const refused = await drive(s, ["engine-log", ...bad], { ok: true, result: {} });
      assert.equal(refused.status, 2, bad.join(" "));
      assert.equal(refused.asked.length, 0);
    }
  } finally {
    s.cleanup();
  }
});

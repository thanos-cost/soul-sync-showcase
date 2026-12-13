// The launch options --background, --fresh-install and --stub-slskd of up.sh: their refusals run
// before up.sh creates a folder or starts a process, and the stub slskd is the one up.sh writes.

import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const upSh = path.join(here, "up.sh");
const libSh = path.join(here, "lib.sh");

function sandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-up-options-"));
  return {
    base,
    verifyDir: path.join(base, "soulsync-verify"),
    // A run that gets past its refusals must stop at once: no copy of the music library, no cargo
    // build, and no more than 20 s. Every test here expects a refusal.
    env(extra = {}) {
      const env = {
        ...process.env,
        SOULSYNC_VERIFY_DIR: path.join(base, "soulsync-verify"),
        SOULSYNC_VERIFY_SOURCE: path.join(base, "no-music-here"),
        CARGO: "/usr/bin/false",
      };
      delete env.SOULSYNC_SLSKD_BIN;
      return { ...env, ...extra };
    },
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function runUp(s, args, extraEnv) {
  return new Promise((resolve) => {
    execFile("bash", [upSh, ...args], { env: s.env(extraEnv), timeout: 20000 }, (err, stdout, stderr) =>
      resolve({ status: err ? err.code : 0, out: stdout + stderr })
    );
  });
}

// What a refused launch leaves behind: nothing under the verify folder.
const leftNothing = (s) => assert.equal(fs.existsSync(s.verifyDir), false, "up.sh created the verify folder");

test("--fresh-install needs --test-data and --data-dir, and creates nothing when it refuses", async () => {
  const s = sandbox();
  try {
    const bare = await runUp(s, ["--fresh-install"]);
    assert.equal(bare.status, 1);
    assert.match(bare.out, /--fresh-install requires --test-data and --data-dir/);

    const noDataDir = await runUp(s, ["--fresh-install", "--test-data"]);
    assert.equal(noDataDir.status, 1);
    assert.match(noDataDir.out, /--fresh-install requires --test-data and --data-dir/);

    const noTestData = await runUp(s, ["--fresh-install", "--data-dir", path.join(s.base, "fresh")]);
    assert.equal(noTestData.status, 1);
    assert.match(noTestData.out, /--data-dir requires --test-data|--fresh-install requires --test-data/);
    leftNothing(s);
  } finally {
    s.cleanup();
  }
});

test("--fresh-install refuses the shared test data folder, with or without a trailing slash", async () => {
  const s = sandbox();
  try {
    for (const dir of ["/Volumes/SSD/dev/soulsync-testdata/", "/Volumes/SSD/dev/soulsync-testdata", "/Volumes/SSD/dev/soulsync-testdata//"]) {
      const out = await runUp(s, ["--fresh-install", "--test-data", "--data-dir", dir]);
      assert.equal(out.status, 1, dir);
      assert.match(out.out, /holds the owner's Soulseek login|shared test data folder/, dir);
    }
    leftNothing(s);
  } finally {
    s.cleanup();
  }
});

test("--fresh-install refuses a data folder that already holds files", async () => {
  const s = sandbox();
  try {
    const used = path.join(s.base, "used");
    fs.mkdirSync(used);
    fs.writeFileSync(path.join(used, "library.db"), "");
    const refused = await runUp(s, ["--fresh-install", "--test-data", "--data-dir", used, "--second-instance"]);
    assert.equal(refused.status, 1);
    // --second-instance reuses a session, so this run stops on that rule first.
    assert.match(refused.out, /cannot be combined/);

    const refusedUsed = await runUp(s, ["--fresh-install", "--test-data", "--data-dir", used, "--no-build"]);
    assert.equal(refusedUsed.status, 1);
    assert.match(refusedUsed.out, /not a fresh install: .*holds files/);
    assert.deepEqual(fs.readdirSync(used), ["library.db"], "the folder is left as it was");
  } finally {
    s.cleanup();
  }
});

test("--background, --stub-slskd and --fresh-install refuse the options that reuse a running session", async () => {
  const s = sandbox();
  try {
    for (const args of [
      ["--relaunch-app", "--background"],
      ["--relaunch-app", "--stub-slskd"],
      ["--second-instance", "--stub-slskd"],
      ["--second-instance", "--fresh-install"],
      ["--relaunch-app", "--fresh-install"],
    ]) {
      const out = await runUp(s, args);
      assert.equal(out.status, 1, args.join(" "));
      assert.match(out.out, /cannot be combined/, args.join(" "));
    }
    leftNothing(s);
  } finally {
    s.cleanup();
  }
});

test("--stub-slskd refuses to run beside SOULSYNC_SLSKD_BIN, so no real slskd is chosen by accident", async () => {
  const s = sandbox();
  try {
    const out = await runUp(s, ["--stub-slskd"], { SOULSYNC_SLSKD_BIN: "/bin/true" });
    assert.equal(out.status, 1);
    assert.match(out.out, /--stub-slskd cannot be combined with SOULSYNC_SLSKD_BIN/);
    leftNothing(s);
  } finally {
    s.cleanup();
  }
});

test("the stub slskd up.sh writes is executable, exits 1 at once, prints nothing and opens no connection", () => {
  const s = sandbox();
  try {
    const stub = execFileSync(
      "bash",
      ["-c", `source "${libSh}"; write_stub_slskd`],
      { env: s.env(), encoding: "utf8" }
    ).trim();
    assert.equal(stub, path.join(s.verifyDir, "slskd-stub", "slskd"));
    assert.ok(fs.statSync(stub).mode & 0o100, "not executable");

    const started = Date.now();
    let status = 0;
    let out = "";
    try {
      out = execFileSync(stub, ["--app-dir", "/nonexistent"], { encoding: "utf8", stdio: "pipe" });
    } catch (err) {
      status = err.status;
      out = String(err.stdout) + String(err.stderr);
    }
    assert.equal(status, 1);
    assert.equal(out, "");
    assert.ok(Date.now() - started < 5000, "the stub did not exit at once");

    // It is a script of one line that exits: no network tool, no loop, no sleep.
    const text = fs.readFileSync(stub, "utf8");
    assert.doesNotMatch(text, /nc |curl|socket|connect|sleep|while|\/dev\/tcp/);

    // A second call leaves the same file in place.
    const again = execFileSync("bash", ["-c", `source "${libSh}"; write_stub_slskd`], {
      env: s.env(),
      encoding: "utf8",
    }).trim();
    assert.equal(again, stub);
    assert.equal(fs.readFileSync(stub, "utf8"), text);
    assert.ok(fs.statSync(stub).mode & 0o100);
  } finally {
    s.cleanup();
  }
});

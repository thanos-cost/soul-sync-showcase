// The isolation check as the scripts run it: down.sh, doctor.sh and the drive server, against a
// fake app. The owner's real folders are never opened; SOULSYNC_VERIFY_EXTRA_PROTECTED marks a
// temp folder as protected instead.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { makeSession } from "./process-isolation.fixture.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function run(command, args, env = {}) {
  return new Promise((resolve) => {
    execFile(command, args, { env: { ...process.env, ...env } }, (err, stdout, stderr) =>
      resolve({ status: err ? err.code : 0, out: stdout + stderr })
    );
  });
}

const recordLaunch = (s, pid) =>
  run(process.execPath, [path.join(here, "process-isolation-cli.mjs"), "record-launch", s.verifyDir, String(pid), ...s.envArgs()]);

// What up.sh leaves behind: a running app, state.env, the launch record and app.log.
async function startSession(s, spawnOptions) {
  const app = await s.spawnApp(spawnOptions);
  s.writeState({ APP_PID: String(app.pid) });
  assert.equal((await recordLaunch(s, app.pid)).status, 0);
  s.writeLog(s.healthyLog());
  return app;
}

async function withSession(body) {
  const s = makeSession();
  s.guarded = path.join(s.base, "stand-in for the owner");
  fs.mkdirSync(s.guarded);
  s.scriptEnv = { SOULSYNC_VERIFY_DIR: s.verifyDir, SOULSYNC_VERIFY_EXTRA_PROTECTED: s.guarded };
  try {
    await body(s);
  } finally {
    s.cleanup();
  }
}

const down = (s) => run("bash", [path.join(here, "down.sh")], s.scriptEnv);
const doctor = (s) => run("bash", [path.join(here, "doctor.sh")], s.scriptEnv);

test("down.sh passes while another app writes to a protected folder, and keeps the three records", async () => {
  await withSession(async (s) => {
    const app = await startSession(s, { open: [s.file(s.dataDir, "library.db")] });
    const owners = await s.spawnApp({ open: [s.file(s.guarded, "library.db")] });
    fs.appendFileSync(path.join(s.guarded, "library.db"), "written during the run\n");

    const result = await down(s);
    assert.equal(result.status, 0, result.out);
    assert.match(result.out, /^isolation: ok/m);
    await until(() => (app.exitCode ?? app.signalCode) !== null, "down.sh to stop the test app");
    assert.equal(owners.exitCode ?? owners.signalCode, null, "and no other app");
    for (const record of ["isolation-environment.jsonl", "isolation-log-lines.txt", "isolation-lsof.tsv"]) {
      assert.ok(fs.statSync(path.join(s.evidenceDir, record)).size > 0, record);
    }
    assert.equal(fs.readdirSync(s.evidenceDir).filter((n) => n.startsWith("real-state")).length, 0);
  });
});

test("doctor.sh and down.sh fail while the test app holds a protected file", async () => {
  await withSession(async (s) => {
    const target = s.file(s.guarded, "secrets.json");
    await startSession(s, { childOpen: [target] });

    const doctored = await doctor(s);
    assert.notEqual(doctored.status, 0);
    assert.match(doctored.out, new RegExp(`^FAIL: lsof: .*${target} open`, "m"));

    const result = await down(s);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /^ISOLATION FAILURE/m);
    assert.ok(result.out.includes(target));
  });
});

test("down.sh fails when the app never logged where its data folder is", async () => {
  await withSession(async (s) => {
    await startSession(s);
    s.writeLog(["nothing useful"]);
    const result = await down(s);
    assert.equal(result.status, 1, result.out);
    assert.match(result.out, /no "single-instance guard bound" line/);
  });
});

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// server.mjs with a stand-in for Vite, so no real port 5173 and no page.
async function startServer(s) {
  const webapp = path.join(s.base, "webapp");
  const vite = path.join(webapp, "node_modules", "vite", "dist", "node");
  fs.mkdirSync(vite, { recursive: true });
  fs.writeFileSync(
    path.join(vite, "index.js"),
    "export const createServer = async () => ({ listen() {}, close() {}, ws: { send() {} } });\n"
  );
  fs.writeFileSync(path.join(webapp, "package.json"), '{"type":"module"}\n');
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [path.join(here, "server.mjs"), "--webapp", webapp, "--ctl-port", String(port), "--snap-port", "1",
      "--evidence", s.evidenceDir, "--verify-dir", s.verifyDir, "--real-home", s.options.realHome],
    { env: { ...process.env, ...s.scriptEnv }, stdio: ["ignore", "pipe", "inherit"] }
  );
  await new Promise((resolve, reject) => {
    server.once("exit", () => reject(new Error("server.mjs exited")));
    server.stdout.on("data", (chunk) => String(chunk).includes("control API ready") && resolve());
  });
  return { server, base: `http://127.0.0.1:${port}` };
}

const command = async (base, op) => {
  const res = await fetch(`${base}/cmd`, { method: "POST", body: JSON.stringify({ op, args: {} }) });
  return res.json();
};

async function until(condition, what) {
  const deadline = Date.now() + 10000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

test("every drive command checks the app first and is refused once it opened a protected file", async () => {
  await withSession(async (s) => {
    await startSession(s, { open: [s.file(s.guarded, "library.db")] });
    const { server, base } = await startServer(s);
    try {
      const answer = await command(base, "engine-log");
      assert.equal(answer.ok, false);
      assert.match(answer.error, /isolation failure.*lsof: /s);
    } finally {
      server.kill("SIGKILL");
    }
  });
});

test("the server records a protected file that is opened and closed between drive commands", async () => {
  await withSession(async (s) => {
    const target = s.file(s.guarded, "library.db");
    s.writeState();
    const { server } = await startServer(s);
    try {
      const app = await startSession(s, { open: [target] });
      const failures = path.join(s.evidenceDir, "isolation-failures.txt");
      await until(() => fs.existsSync(failures), "the server's own lsof pass");
      app.kill("SIGUSR1");
      await app.said("CLOSED");

      const result = await down(s);
      assert.equal(result.status, 1, result.out);
      assert.ok(result.out.includes(target));
    } finally {
      server.kill("SIGKILL");
    }
  });
});

test("up.sh --second-instance records what it started the second app with", async () => {
  await withSession(async (s) => {
    const primary = await startSession(s);
    s.writeState({ APP_PID: String(primary.pid), SNAP_PORT: "1" });
    const second = await run("bash", [path.join(here, "up.sh"), "--second-instance"], {
      ...s.scriptEnv,
      FAKE_EXIT: "1",
    });
    assert.equal(second.status, 0, second.out);

    const launches = fs
      .readFileSync(path.join(s.evidenceDir, "isolation-environment.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(launches.length, 2);
    assert.notEqual(launches[1].pid, primary.pid);
    assert.deepEqual(launches[1].env, s.env);
    assert.equal((await down(s)).status, 0);
  });
});

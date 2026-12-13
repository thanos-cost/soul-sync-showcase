import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  DEFAULT_SLSKD_WEB_PORT,
  buildSlskdUrl,
  cancelAndRemoveSlskdDownload,
  encodeSlskdPathSegment,
  listSlskdDownloads,
  parseSlskdYaml,
  resolveSupervisedSlskdTarget,
} from "./slskd-client.mjs";

const execFileAsync = promisify(execFile);
const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const TRANSFERS_CLI = path.join(SCRIPTS_DIR, "slskd-transfers.mjs");
const CANCEL_CLI = path.join(SCRIPTS_DIR, "slskd-cancel-transfer.mjs");

const TEST_API_KEY = "test-slskd-secret-key-0123456789abcdef0123456789";
const TRANSFER_A_ID = "e1a2b3c4-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const TRANSFER_B_ID = "11111111-2222-4333-8444-555555555555";

function makeSlskdYaml({ ipAddress = "127.0.0.1", webPort, listenPort }) {
  return [
    "remote_configuration: false",
    "headless: true",
    "",
    "web:",
    `  ip_address: "${ipAddress}"`,
    `  port: ${webPort}`,
    '  content_path: "."',
    "  https:",
    "    disabled: true",
    "",
    "soulseek:",
    `  listen_port: ${listenPort}`,
    "",
    "logger:",
    "  no_disk: false",
    "",
  ].join("\n");
}

async function startFakeSlskdServer({
  apiKey = TEST_API_KEY,
  initialTransfers = [],
  cancelRacePolls = 0,
  redirectTo = null,
} = {}) {
  const transfers = new Map(initialTransfers.map((t) => [t.id.toLowerCase(), { ...t }]));
  const requests = [];
  const remainingRace = new Map();

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url, "http://127.0.0.1");
    requests.push({
      method: req.method,
      rawUrl: req.url,
      pathname: reqUrl.pathname,
      search: reqUrl.search,
      apiKeyPresent: req.headers["x-api-key"] === apiKey,
      contentType: req.headers["content-type"] || null,
    });

    if (redirectTo) {
      res.writeHead(302, { location: redirectTo });
      res.end();
      return;
    }

    if (req.headers["x-api-key"] !== apiKey) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify("Unauthorized"));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/v0/transfers/downloads") {
      const includeRemoved = reqUrl.searchParams.get("includeRemoved") === "true";
      const byUser = new Map();
      for (const item of transfers.values()) {
        if (!includeRemoved && item.removed) continue;
        if (!byUser.has(item.username)) byUser.set(item.username, new Map());
        const dir = item.directory || "@@peer\\Music";
        const dirs = byUser.get(item.username);
        if (!dirs.has(dir)) dirs.set(dir, []);
        dirs.get(dir).push(item);
      }
      const body = [];
      for (const [username, dirs] of byUser.entries()) {
        body.push({
          username,
          directories: [...dirs.entries()].map(([directory, files]) => ({
            directory,
            fileCount: files.length,
            files,
          })),
        });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
      return;
    }

    const delMatch = reqUrl.pathname.match(/^\/api\/v0\/transfers\/downloads\/([^/]+)\/([^/]+)$/);
    if (req.method === "DELETE" && delMatch) {
      const id = delMatch[2].toLowerCase();
      const remove = reqUrl.searchParams.get("remove") === "true";
      const item = transfers.get(id);
      if (item) {
        if (!remainingRace.has(id)) {
          remainingRace.set(id, cancelRacePolls);
        }
        const left = remainingRace.get(id);
        if (left > 0) {
          // Simulate slskd 0.26.2 cancel-then-remove race: first DELETE cancels asynchronously,
          // leaving state "Completed, Cancelled" with removed=false until a follow-up DELETE.
          item.state = "Completed, Cancelled";
          item.removed = false;
          remainingRace.set(id, left - 1);
        } else if (remove) {
          item.state = "Completed, Cancelled";
          item.removed = true;
        } else {
          item.state = "Completed, Cancelled";
        }
      }
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    requests,
    transfers,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function startFakeControlServer(engineStatus) {
  const server = http.createServer(async (req, res) => {
    if (req.method === "POST" && req.url === "/cmd") {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (body.op === "eval" && String(body.args?.js || "").includes("get_engine_status")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, result: engineStatus }));
        return;
      }
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: "not found" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function makeSandbox({
  webPort,
  listenPort = 54322,
  ipAddress = "127.0.0.1",
  pid = process.pid,
  apiKey = TEST_API_KEY,
  secretsMode = 0o600,
  ctlPort = 55555,
  enqueuedEntries = [],
} = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-slskd-client-test-"));
  const verifyDir = path.join(base, "verify");
  const dataDir = path.join(base, "testdata");
  const slskdDir = path.join(dataDir, "slskd");
  const evidenceDir = path.join(verifyDir, "evidence", "run-1");
  fs.mkdirSync(slskdDir, { recursive: true });
  fs.mkdirSync(evidenceDir, { recursive: true });

  fs.writeFileSync(
    path.join(slskdDir, "slskd.yml"),
    makeSlskdYaml({ ipAddress, webPort, listenPort }),
    { mode: 0o600 }
  );
  fs.writeFileSync(
    path.join(slskdDir, "slskd.pid"),
    JSON.stringify({
      version: 1,
      pid,
      start_time_us: 123456789,
      executable_path: process.execPath,
    }) + "\n",
    { mode: 0o600 }
  );
  const secretsPath = path.join(dataDir, "secrets.json");
  fs.writeFileSync(
    secretsPath,
    JSON.stringify({ slskd_api_key: apiKey }, null, 2) + "\n",
    { mode: secretsMode }
  );
  fs.chmodSync(secretsPath, secretsMode);

  if (enqueuedEntries.length > 0) {
    fs.writeFileSync(
      path.join(evidenceDir, "enqueued-transfers.jsonl"),
      enqueuedEntries.map((e) => JSON.stringify(e)).join("\n") + "\n"
    );
  }

  fs.writeFileSync(
    path.join(verifyDir, "state.env"),
    [
      `RUN_ID='run-1'`,
      `EVIDENCE_DIR='${evidenceDir}'`,
      `CTL_PORT='${ctlPort}'`,
      `SNAP_PORT='55556'`,
      `TEST_DATA_MODE='1'`,
      `DATA_DIR='${dataDir}'`,
    ].join("\n") + "\n"
  );

  return {
    base,
    verifyDir,
    dataDir,
    slskdDir,
    evidenceDir,
    secretsPath,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test("buildSlskdUrl and parseSlskdYaml allow only 127.0.0.1 and refuse port 5030 or non-loopback hosts", () => {
  assert.equal(DEFAULT_SLSKD_WEB_PORT, 5030);
  const okUrl = buildSlskdUrl("127.0.0.1", 54321, "/api/v0/transfers/downloads");
  assert.equal(okUrl.href, "http://127.0.0.1:54321/api/v0/transfers/downloads");

  for (const badHost of ["localhost", "::1", "0.0.0.0", "192.168.1.5", "example.com", ""]) {
    assert.throws(() => buildSlskdUrl(badHost, 54321, "/api/v0/transfers/downloads"), /127\.0\.0\.1/);
  }
  for (const badPort of [5030, 0, -1, 70000, "5030", NaN]) {
    assert.throws(() => buildSlskdUrl("127.0.0.1", badPort, "/api/v0/transfers/downloads"), /refused|port/i);
  }
  assert.throws(() => buildSlskdUrl("127.0.0.1", 54321, "/other"), /\/api\/v0\//);

  const parsed = parseSlskdYaml(makeSlskdYaml({ webPort: 54321, listenPort: 54322 }));
  assert.deepEqual(parsed, { ipAddress: "127.0.0.1", webPort: 54321, listenPort: 54322 });

  assert.throws(
    () => parseSlskdYaml(makeSlskdYaml({ ipAddress: "0.0.0.0", webPort: 54321, listenPort: 54322 })),
    /127\.0\.0\.1/
  );
  assert.throws(
    () => parseSlskdYaml(makeSlskdYaml({ ipAddress: "127.0.0.1", webPort: 5030, listenPort: 54322 })),
    /5030/
  );
});

test("encodeSlskdPathSegment encodes spaces and reserved characters without using plus signs", () => {
  assert.equal(encodeSlskdPathSegment("peer one/two#3?x%y"), "peer%20one%2Ftwo%233%3Fx%25y");
  assert.equal(encodeSlskdPathSegment("a+b"), "a%2Bb");
});

test("resolveSupervisedSlskdTarget binds slskd.yml and slskd.pid to engine status and refuses mismatches, port 5030, symlinks, and loose secrets", async () => {
  const s = makeSandbox({ webPort: 54321, listenPort: 54322 });
  try {
    const loggedIn = {
      built_in_engine: true,
      slskd: { state: "logged_in", listen_port: 54322 },
      current_run: null,
      errors: [],
    };

    // Valid configuration resolves cleanly and keeps API key non-enumerable.
    const target = await resolveSupervisedSlskdTarget({
      verifyDir: s.verifyDir,
      fetchEngineStatus: async () => loggedIn,
      verifyPortOwner: () => true,
    });
    assert.equal(target.host, "127.0.0.1");
    assert.equal(target.webPort, 54321);
    assert.equal(target.listenPort, 54322);
    assert.equal(JSON.stringify(target).includes(TEST_API_KEY), false);

    // Engine not logged in -> refused.
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => ({
            built_in_engine: true,
            slskd: { state: "refused", reason: { code: "other_slskd_running", message: "Another slskd is running" } },
            current_run: null,
            errors: [],
          }),
          verifyPortOwner: () => true,
        }),
      /logged_in/i
    );

    // Engine reports listen_port 50300 in test-data mode -> refused.
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => ({
            built_in_engine: true,
            slskd: { state: "logged_in", listen_port: 50300 },
            current_run: null,
            errors: [],
          }),
          verifyPortOwner: () => true,
        }),
      /50300/
    );

    // Engine listen_port does not match slskd.yml -> refused (stale config).
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => ({
            built_in_engine: true,
            slskd: { state: "logged_in", listen_port: 59999 },
            current_run: null,
            errors: [],
          }),
          verifyPortOwner: () => true,
        }),
      /mismatch/i
    );

    // Port owner check fails (e.g. another process owns web.port) -> refused.
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => loggedIn,
          verifyPortOwner: () => false,
        }),
      /does not own/i
    );

    // Looser-than-0600 secrets.json -> refused without echoing key.
    fs.chmodSync(s.secretsPath, 0o644);
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => loggedIn,
          verifyPortOwner: () => true,
        }),
      (err) => {
        assert.match(err.message, /0600|permissions/i);
        assert.equal(err.message.includes(TEST_API_KEY), false);
        return true;
      }
    );
    fs.chmodSync(s.secretsPath, 0o600);

    // Symlinked slskd.yml -> refused.
    const realYml = path.join(s.slskdDir, "slskd.yml");
    const targetYml = path.join(s.base, "outside.yml");
    fs.renameSync(realYml, targetYml);
    fs.symlinkSync(targetYml, realYml);
    await assert.rejects(
      () =>
        resolveSupervisedSlskdTarget({
          verifyDir: s.verifyDir,
          fetchEngineStatus: async () => loggedIn,
          verifyPortOwner: () => true,
        }),
      /symlink/i
    );
  } finally {
    s.cleanup();
  }
});

test("listSlskdDownloads and cancelAndRemoveSlskdDownload work against fake loopback server, handle cancel-then-remove race, refuse non-run transfers, and never leak the API key", async () => {
  const initialTransfers = [
    {
      id: TRANSFER_A_ID,
      username: "peer one/slash#1",
      directory: "@@peer1\\Music\\Radiohead",
      filename: "@@peer1\\Music\\Radiohead\\02 - Creep.flac",
      size: 28412345,
      state: "InProgress",
      bytesTransferred: 14206172,
      bytesRemaining: 14206173,
      averageSpeed: 1420617.2,
      percentComplete: 50,
      attempts: 1,
      removed: false,
      requestedAt: "2026-12-07T01:01:00.0000000",
    },
    {
      id: TRANSFER_B_ID,
      username: "other_peer",
      directory: "@@other\\Music",
      filename: "@@other\\Music\\PreExisting.flac",
      size: 19000000,
      state: "Queued, Remotely",
      bytesTransferred: 0,
      bytesRemaining: 19000000,
      averageSpeed: 0,
      percentComplete: 0,
      attempts: 0,
      removed: false,
      requestedAt: "2026-12-06T22:00:00.0000000",
    },
  ];

  // Simulate slskd 0.26.2 cancel-then-remove race: first DELETE leaves removed=false, second removes.
  const fakeSlskd = await startFakeSlskdServer({ initialTransfers, cancelRacePolls: 1 });
  const s = makeSandbox({
    webPort: fakeSlskd.port,
    listenPort: 54322,
    enqueuedEntries: [
      {
        ts: "2026-12-07T01:00:59Z",
        cmd: "enqueue_search_result",
        songId: "txt:creep",
        username: "peer one/slash#1",
        filename: "@@peer1\\Music\\Radiohead\\02 - Creep.flac",
        size: 28412345,
      },
    ],
  });

  try {
    const target = await resolveSupervisedSlskdTarget({
      verifyDir: s.verifyDir,
      fetchEngineStatus: async () => ({
        built_in_engine: true,
        slskd: { state: "logged_in", listen_port: 54322 },
        current_run: null,
        errors: [],
      }),
      verifyPortOwner: () => true,
    });

    // 1. List transfers: marks only TRANSFER_A_ID as enqueuedInRun=true, never leaks API key.
    const listed = await listSlskdDownloads({ target });
    assert.equal(listed.count, 2);
    assert.equal(listed.enqueuedInRunCount, 1);
    assert.equal(JSON.stringify(listed).includes(TEST_API_KEY), false);

    const txA = listed.transfers.find((t) => t.id === TRANSFER_A_ID);
    const txB = listed.transfers.find((t) => t.id === TRANSFER_B_ID);
    assert.equal(txA?.enqueuedInRun, true);
    assert.equal(txA?.state, "InProgress");
    assert.equal(txB?.enqueuedInRun, false);

    // 2. Refuses cancelling TRANSFER_B_ID (not enqueued in this run) with zero DELETE requests.
    const beforeRefusalDeletes = fakeSlskd.requests.filter((r) => r.method === "DELETE").length;
    await assert.rejects(
      () => cancelAndRemoveSlskdDownload({ target, transferId: TRANSFER_B_ID, pollIntervalMs: 10 }),
      /not enqueued in this verification run/i
    );
    assert.equal(
      fakeSlskd.requests.filter((r) => r.method === "DELETE").length,
      beforeRefusalDeletes
    );

    // 3. Refuses invalid non-GUID transfer IDs.
    await assert.rejects(
      () => cancelAndRemoveSlskdDownload({ target, transferId: "../not-a-guid", pollIntervalMs: 10 }),
      /UUID|GUID/i
    );

    // 4. Cancels and removes TRANSFER_A_ID across the cancel-then-remove race with proper username encoding.
    const cancelled = await cancelAndRemoveSlskdDownload({
      target,
      transferId: TRANSFER_A_ID,
      pollIntervalMs: 10,
      timeoutMs: 2000,
    });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.removed, true);
    assert.equal(cancelled.alreadyRemoved, false);
    assert.equal(cancelled.deleteCalls, 2);
    assert.equal(JSON.stringify(cancelled).includes(TEST_API_KEY), false);

    const deleteReqs = fakeSlskd.requests.filter((r) => r.method === "DELETE");
    assert.equal(deleteReqs.length, 2);
    assert.equal(
      deleteReqs[0].rawUrl,
      `/api/v0/transfers/downloads/peer%20one%2Fslash%231/${TRANSFER_A_ID}?remove=true`
    );
    assert.equal(deleteReqs[0].apiKeyPresent, true);
    assert.equal(deleteReqs[0].contentType, null);

    // Follow-up list confirms TRANSFER_A_ID is gone while TRANSFER_B_ID is untouched.
    const afterList = await listSlskdDownloads({ target });
    assert.equal(afterList.count, 1);
    assert.equal(afterList.transfers[0].id, TRANSFER_B_ID);

    // 5. Idempotent second cancel of TRANSFER_A_ID succeeds without sending extra DELETEs.
    const again = await cancelAndRemoveSlskdDownload({
      target,
      transferId: TRANSFER_A_ID,
      pollIntervalMs: 10,
    });
    assert.equal(again.ok, true);
    assert.equal(again.removed, true);
    assert.equal(again.alreadyRemoved, true);
    assert.equal(again.deleteCalls, 0);

    // 6. Unknown or historical already-removed GUID not cancelled in this run is refused with zero DELETEs.
    const deletesBeforeUnknown = fakeSlskd.requests.filter((r) => r.method === "DELETE").length;
    await assert.rejects(
      () =>
        cancelAndRemoveSlskdDownload({
          target,
          transferId: "99999999-9999-4999-8999-999999999999",
          pollIntervalMs: 10,
        }),
      /not an active transfer enqueued in this verification run/i
    );
    assert.equal(
      fakeSlskd.requests.filter((r) => r.method === "DELETE").length,
      deletesBeforeUnknown
    );
  } finally {
    await fakeSlskd.close();
    s.cleanup();
  }
});

test("slskd-cancel-transfer refuses when no transfers were enqueued in this run and never leaks secrets on HTTP 401", async () => {
  const fakeSlskd = await startFakeSlskdServer({
    apiKey: "different-server-side-key-0123456789abcdef",
    initialTransfers: [],
  });
  const s = makeSandbox({
    webPort: fakeSlskd.port,
    listenPort: 54322,
    enqueuedEntries: [],
  });
  try {
    const target = await resolveSupervisedSlskdTarget({
      verifyDir: s.verifyDir,
      fetchEngineStatus: async () => ({
        built_in_engine: true,
        slskd: { state: "logged_in", listen_port: 54322 },
        current_run: null,
        errors: [],
      }),
      verifyPortOwner: () => true,
    });

    await assert.rejects(
      () => cancelAndRemoveSlskdDownload({ target, transferId: TRANSFER_A_ID }),
      /no transfers were enqueued in this verification run/i
    );
    assert.equal(fakeSlskd.requests.filter((r) => r.method === "DELETE").length, 0);

    // HTTP 401 failure never leaks TEST_API_KEY.
    await assert.rejects(
      () => listSlskdDownloads({ target }),
      (err) => {
        assert.match(err.message, /HTTP 401/);
        assert.equal(err.message.includes(TEST_API_KEY), false);
        return true;
      }
    );
  } finally {
    await fakeSlskd.close();
    s.cleanup();
  }
});

test("slskd HTTP client refuses 3xx redirects so X-API-Key can never be redirected off loopback", async () => {
  const fakeSlskd = await startFakeSlskdServer({
    redirectTo: "http://127.0.0.1:5030/api/v0/transfers/downloads",
  });
  const s = makeSandbox({ webPort: fakeSlskd.port, listenPort: 54322 });
  try {
    const target = await resolveSupervisedSlskdTarget({
      verifyDir: s.verifyDir,
      fetchEngineStatus: async () => ({
        built_in_engine: true,
        slskd: { state: "logged_in", listen_port: 54322 },
        current_run: null,
        errors: [],
      }),
      verifyPortOwner: () => true,
    });
    await assert.rejects(
      () => listSlskdDownloads({ target }),
      (err) => {
        assert.equal(err.message.includes(TEST_API_KEY), false);
        return true;
      }
    );
  } finally {
    await fakeSlskd.close();
    s.cleanup();
  }
});

test("slskd-transfers.mjs and slskd-cancel-transfer.mjs CLIs run end-to-end with real lsof port ownership checks and zero secret output", async () => {
  const fakeSlskd = await startFakeSlskdServer({
    initialTransfers: [
      {
        id: TRANSFER_A_ID,
        username: "peer one",
        directory: "@@peer1\\Album",
        filename: "@@peer1\\Album\\01.flac",
        size: 123456,
        state: "InProgress",
        bytesTransferred: 60000,
        bytesRemaining: 63456,
        averageSpeed: 10000,
        percentComplete: 48.6,
        attempts: 1,
        removed: false,
        requestedAt: "2026-12-07T01:01:00.0000000",
      },
    ],
  });
  const fakeCtl = await startFakeControlServer({
    built_in_engine: true,
    slskd: { state: "logged_in", listen_port: 54322 },
    current_run: null,
    errors: [],
  });
  const s = makeSandbox({
    webPort: fakeSlskd.port,
    listenPort: 54322,
    pid: process.pid,
    ctlPort: fakeCtl.port,
    enqueuedEntries: [
      {
        ts: "2026-12-07T01:00:59Z",
        cmd: "enqueue_search_result",
        songId: "txt:1",
        username: "peer one",
        filename: "@@peer1\\Album\\01.flac",
        size: 123456,
      },
    ],
  });

  try {
    const cliEnv = { ...process.env, SOULSYNC_VERIFY_DIR: s.verifyDir };

    // List CLI succeeds and prints zero secrets.
    const listOut = await execFileAsync(process.execPath, [TRANSFERS_CLI], { env: cliEnv });
    assert.equal(listOut.stdout.includes(TEST_API_KEY), false);
    assert.equal(listOut.stderr.includes(TEST_API_KEY), false);
    const parsedList = JSON.parse(listOut.stdout);
    assert.equal(parsedList.count, 1);
    assert.equal(parsedList.transfers[0].id, TRANSFER_A_ID);
    assert.equal(parsedList.transfers[0].enqueuedInRun, true);

    // Reject unknown CLI flags (no --host / --port / --api-key overrides allowed).
    await assert.rejects(
      () => execFileAsync(process.execPath, [TRANSFERS_CLI, "--port", "5030"], { env: cliEnv }),
      (err) => err && err.code === 2
    );

    // Cancel CLI removes the run's transfer and prints zero secrets.
    const cancelOut = await execFileAsync(process.execPath, [CANCEL_CLI, TRANSFER_A_ID], {
      env: cliEnv,
    });
    assert.equal(cancelOut.stdout.includes(TEST_API_KEY), false);
    assert.equal(cancelOut.stderr.includes(TEST_API_KEY), false);
    const parsedCancel = JSON.parse(cancelOut.stdout);
    assert.equal(parsedCancel.ok, true);
    assert.equal(parsedCancel.removed, true);

    // Confirm real lsof rejects when slskd.pid points to a PID that does not own web.port.
    fs.writeFileSync(
      path.join(s.slskdDir, "slskd.pid"),
      JSON.stringify({
        version: 1,
        pid: 1,
        start_time_us: 1,
        executable_path: "/sbin/launchd",
      }) + "\n",
      { mode: 0o600 }
    );
    await assert.rejects(
      () => execFileAsync(process.execPath, [TRANSFERS_CLI], { env: cliEnv }),
      (err) => {
        assert.equal(err.code, 1);
        assert.match(err.stdout + err.stderr, /does not own/i);
        assert.equal((err.stdout + err.stderr).includes(TEST_API_KEY), false);
        return true;
      }
    );
  } finally {
    await fakeCtl.close();
    await fakeSlskd.close();
    s.cleanup();
  }
});

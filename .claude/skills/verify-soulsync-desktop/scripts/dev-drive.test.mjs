import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import {
  parseHookReply,
  pollUntil,
  sendDevDriveCommand,
  trayRequest,
  waitForAppExit,
} from "./dev-drive.mjs";

test("parseHookReply accepts OK and rejects error or empty replies", () => {
  assert.deepEqual(parseHookReply("OK\n"), { ok: true, result: { requested: true } });
  assert.deepEqual(parseHookReply("  OK \r\n"), { ok: true, result: { requested: true } });
  assert.deepEqual(parseHookReply("OK a pipeline run started\n"), {
    ok: true,
    result: { requested: true, detail: "a pipeline run started" },
  });
  assert.deepEqual(parseHookReply("OKAY\n"), { ok: false, error: "OKAY" });
  assert.deepEqual(parseHookReply("ERR boom\n"), { ok: false, error: "ERR boom" });
  assert.deepEqual(parseHookReply(""), {
    ok: false,
    error: "empty reply from dev drive hook",
  });
});

test("sendDevDriveCommand writes quit and returns ok when hook replies OK", async () => {
  let received = "";
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      if (received.includes("\n")) {
        socket.end("OK\n");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const out = await sendDevDriveCommand(port, "quit", { timeoutMs: 2000 });
    assert.equal(received, "quit\n");
    assert.deepEqual(out, { ok: true, result: { requested: true } });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("sendDevDriveCommand reports hook errors and unreachable ports cleanly", async () => {
  const errServer = createServer((socket) => {
    socket.on("data", () => {
      socket.end("ERR quit refused\n");
    });
  });
  await new Promise((resolve) => errServer.listen(0, "127.0.0.1", resolve));
  const { port } = errServer.address();

  try {
    const errOut = await sendDevDriveCommand(port, "quit", { timeoutMs: 2000 });
    assert.deepEqual(errOut, { ok: false, error: "ERR quit refused" });
  } finally {
    await new Promise((resolve) => errServer.close(resolve));
  }

  // Port is now closed, so connecting must return a structured error rather than throwing.
  const unreachable = await sendDevDriveCommand(port, "quit", { timeoutMs: 2000 });
  assert.equal(unreachable.ok, false);
  assert.match(unreachable.error, /dev drive hook unreachable/);
});

test("waitForAppExit resolves true once process exits and false on timeout", async () => {
  let polls = 0;
  const exited = await waitForAppExit(4242, "/tmp/soulsync", {
    timeoutMs: 500,
    pollIntervalMs: 5,
    isAlive: () => {
      polls += 1;
      return polls < 3;
    },
  });
  assert.equal(exited.exited, true);
  assert.equal(polls, 3);

  const timedOut = await waitForAppExit(4242, "/tmp/soulsync", {
    timeoutMs: 30,
    pollIntervalMs: 5,
    isAlive: () => true,
  });
  assert.equal(timedOut.exited, false);
});

test("sleep and wake reach the hook as their own words and report its refusal", async () => {
  const received = [];
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      const word = chunk.toString("utf8");
      received.push(word);
      socket.end(word === "wake\n" ? "ERR the built-in sync engine is turned off\n" : "OK\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    assert.deepEqual(await sendDevDriveCommand(port, "sleep", { timeoutMs: 2000 }), {
      ok: true,
      result: { requested: true },
    });
    assert.deepEqual(await sendDevDriveCommand(port, "wake", { timeoutMs: 2000 }), {
      ok: false,
      error: "ERR the built-in sync engine is turned off",
    });
    assert.deepEqual(received, ["sleep\n", "wake\n"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("trayRequest names each tray menu item and refuses anything else before the hook is reached", () => {
  for (const item of ["open", "run-now", "pause", "resume", "quit"]) {
    assert.deepEqual(trayRequest(item), { ok: true, command: `tray ${item}` });
  }
  for (const item of [undefined, "", "Open", "pause-or-resume", "quit now", "open\nquit", "snap"]) {
    const out = trayRequest(item);
    assert.equal(out.ok, false, String(item));
    assert.match(out.error, /open, run-now, pause, resume or quit/);
  }
});

test("close-window and tray reach the hook as their own lines and report its detail", async () => {
  const received = [];
  const server = createServer((socket) => {
    socket.on("data", (chunk) => {
      const line = chunk.toString("utf8");
      received.push(line);
      socket.end(line === "close-window\n" ? "ERR no window\n" : "OK paused\n");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    assert.deepEqual(await sendDevDriveCommand(port, "close-window", { timeoutMs: 2000 }), {
      ok: false,
      error: "ERR no window",
    });
    assert.deepEqual(await sendDevDriveCommand(port, "tray pause", { timeoutMs: 2000 }), {
      ok: true,
      result: { requested: true, detail: "paused" },
    });
    assert.deepEqual(received, ["close-window\n", "tray pause\n"]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("pollUntil returns the first value that passes and the last value on timeout", async () => {
  const values = ["open", "open", "hidden"];
  let reads = 0;
  const found = await pollUntil(async () => values[Math.min(reads++, 2)], (v) => v !== "open", {
    timeoutMs: 500,
    pollMs: 1,
  });
  assert.deepEqual({ ok: found.ok, value: found.value, reads }, { ok: true, value: "hidden", reads: 3 });

  const stuck = await pollUntil(async () => "open", (v) => v !== "open", { timeoutMs: 30, pollMs: 5 });
  assert.equal(stuck.ok, false);
  assert.equal(stuck.value, "open");

  const throwing = await pollUntil(
    async () => {
      throw new Error("no answer");
    },
    () => true,
    { timeoutMs: 30, pollMs: 5 }
  );
  assert.equal(throwing.ok, false);
  assert.equal(throwing.value, undefined);
});

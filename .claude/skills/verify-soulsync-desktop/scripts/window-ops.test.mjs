import assert from "node:assert/strict";
import test from "node:test";

import { createWindowOps } from "./window-ops.mjs";

// A fake app: the hook answers by state, and status reports the window the state holds.
function fakeApp({ window = "open", hook = {}, helloAfterOpen = true } = {}) {
  const app = { window, hellos: 0, sent: [], statusReads: 0 };
  const sendHook = async (command) => {
    app.sent.push(command);
    if (hook[command]) return hook[command];
    if (command === "close-window") {
      app.window = "closed";
      return { ok: true, result: { requested: true } };
    }
    if (command === "tray open") {
      const wasClosed = app.window === "closed";
      app.window = "open";
      if (wasClosed && helloAfterOpen) setTimeout(() => (app.hellos += 1), 20);
      return { ok: true, result: { requested: true } };
    }
    return { ok: true, result: { requested: true, detail: "done" } };
  };
  const queryStatus = async () => {
    app.statusReads += 1;
    return { window: app.window };
  };
  const ops = createWindowOps({
    sendHook,
    queryStatus,
    helloCount: () => app.hellos,
    windowTimeoutMs: 300,
    pageTimeoutMs: 300,
    pollMs: 5,
  });
  return { app, ops };
}

test("close-window answers once the window has left open, with the state it reached", async () => {
  const { app, ops } = fakeApp({ window: "open" });
  const out = await ops.closeWindow();
  assert.equal(out.ok, true);
  assert.equal(out.result.window, "closed");
  assert.deepEqual(app.sent, ["close-window"]);
});

test("close-window relays the hook's refusal and reports a window that never left open", async () => {
  const refused = fakeApp({ hook: { "close-window": { ok: false, error: "ERR no window" } } });
  assert.deepEqual(await refused.ops.closeWindow(), { ok: false, error: "ERR no window" });

  const stuck = fakeApp({ hook: { "close-window": { ok: true, result: { requested: true } } } });
  const out = await stuck.ops.closeWindow();
  assert.equal(out.ok, false);
  assert.match(out.error, /still reads open/);
});

test("tray open on a closed window waits for the new page to connect", async () => {
  const { app, ops } = fakeApp({ window: "closed" });
  const out = await ops.tray("open");
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.result.window, "open");
  assert.equal(out.result.pageConnected, true);
  assert.equal(app.hellos, 1);
});

test("tray open on a closed window fails with a clear error when no page connects", async () => {
  const { ops } = fakeApp({ window: "closed", helloAfterOpen: false });
  const out = await ops.tray("open");
  assert.equal(out.ok, false);
  assert.match(out.error, /page did not connect within 300 ms/);
});

test("tray open on an open or hidden window waits for no new page", async () => {
  for (const window of ["open", "hidden"]) {
    const { app, ops } = fakeApp({ window, helloAfterOpen: false });
    const out = await ops.tray("open");
    assert.equal(out.ok, true, window);
    assert.equal(out.result.pageConnected, undefined);
    assert.equal(app.hellos, 0);
  }
});

test("the other tray items go to the hook as one line and come back with its detail", async () => {
  const { app, ops } = fakeApp();
  for (const item of ["run-now", "pause", "resume", "quit"]) {
    const out = await ops.tray(item);
    assert.deepEqual(out, { ok: true, result: { requested: true, detail: "done" } }, item);
  }
  assert.deepEqual(app.sent, ["tray run-now", "tray pause", "tray resume", "tray quit"]);
});

test("an unknown tray item never reaches the hook", async () => {
  const { app, ops } = fakeApp();
  const out = await ops.tray("pause-or-resume");
  assert.equal(out.ok, false);
  assert.match(out.error, /unknown tray item/);
  assert.deepEqual(app.sent, []);
});

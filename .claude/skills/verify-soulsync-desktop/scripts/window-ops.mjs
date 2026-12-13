// The window operations of the drive server: close-window and the tray menu items. The hook in
// the app answers as soon as the request is queued, so each operation reads the window state
// back before it answers, and tray open waits for the new page to connect.

import { pollUntil, trayRequest } from "./dev-drive.mjs";

// `sendHook(line)` sends one request to dev_drive and answers { ok, result | error }.
// `queryStatus()` answers the hook's status object or null. `helloCount()` counts the pages
// that have connected since the server started.
export function createWindowOps({
  sendHook,
  queryStatus,
  helloCount,
  windowTimeoutMs = 5000,
  pageTimeoutMs = 20000,
  pollMs = 100,
}) {
  const windowOf = async () => (await queryStatus())?.window;

  async function closeWindow() {
    const sent = await sendHook("close-window");
    if (!sent.ok) return sent;
    const left = await pollUntil(windowOf, (w) => w !== undefined && w !== "open", {
      timeoutMs: windowTimeoutMs,
      pollMs,
    });
    if (!left.ok) {
      return {
        ok: false,
        error: `the window still reads ${left.value ?? "unknown"} ${left.waitMs} ms after close-window`,
      };
    }
    return { ok: true, result: { ...sent.result, window: left.value } };
  }

  async function openWindow() {
    const before = await windowOf();
    const helloBefore = helloCount();
    const sent = await sendHook("tray open");
    if (!sent.ok) return sent;
    const opened = await pollUntil(windowOf, (w) => w === "open", {
      timeoutMs: windowTimeoutMs,
      pollMs,
    });
    if (!opened.ok) {
      return {
        ok: false,
        error: `tray open: the window reads ${opened.value ?? "unknown"} ${opened.waitMs} ms after the request`,
      };
    }
    const result = { ...sent.result, window: "open" };
    if (before !== "closed") return { ok: true, result };
    // The window is new, so its page is new: the next page command needs that page's client.
    const connected = await pollUntil(async () => helloCount(), (n) => n > helloBefore, {
      timeoutMs: pageTimeoutMs,
      pollMs,
    });
    if (!connected.ok) {
      return {
        ok: false,
        error: `tray open: the window opened but its page did not connect within ${pageTimeoutMs} ms; read logs/app.log`,
      };
    }
    return { ok: true, result: { ...result, pageConnected: true, pageConnectMs: connected.waitMs } };
  }

  async function tray(item) {
    const request = trayRequest(item);
    if (!request.ok) return request;
    if (item === "open") return openWindow();
    return sendHook(request.command);
  }

  return { closeWindow, tray };
}

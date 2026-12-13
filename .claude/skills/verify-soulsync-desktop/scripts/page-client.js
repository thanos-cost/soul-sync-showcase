// Injected into the SoulSync page by server.mjs only. It is never part of the app bundle.
// It answers commands from the control API over Vite's HMR websocket.
//
// Locators (used by click, fill, select, wait, list):
//   label=Mute          aria-label, title, associated <label>, or placeholder equals text (case-insensitive)
//   label~=Play         aria-label, title, associated <label>, or placeholder contains text
//   text=Table          visible text equals the text (whitespace collapsed)
//   text~=Float         visible text contains the text
//   role=dialog         ARIA role (or implicit HTML role like table, row, button, link)
//   section=FLAC        visible <section> whose heading or aria-label matches
//   row=1               0-based row in the active table or dialog table (row~=text matches text)
//   css=main table tr   any CSS selector
//   nth=2               keep only the third match of the step before
// Chain steps with " >> " to search inside the previous match, for example
//   row=1 >> text=Search
//   role=dialog >> text=Add Source
// A locator must match exactly one visible element unless it ends with nth=N.

import {
  ROOT_MENTION_RE,
  checkControlAllowed,
  checkFillAllowed,
  checkSelectAllowed,
  isGuardedTauriCommand,
} from "/@soulsync-verify/control-guard";
import { createPageOps, extractEnqueueEntries } from "/@soulsync-verify/page-ops";

// Expose a guarded Tauri invoke wrapper before the app mounts as a first layer for app controls
// and drive.mjs set-root. Tauri v2 defines window.__TAURI_INTERNALS__.invoke as non-writable, so
// server.mjs routes runtime.ts through window.__SOULSYNC_VERIFY_INVOKE__ and runEval binds
// window/globalThis/self to guardedWindow. eval is not contained in the page because page scripts
// share one realm with the real Tauri bridge; the debug-only backend limit
// (SOULSYNC_VERIFY_ROOT_LIMIT) enforces library root boundaries in Rust.
let invokeGuarded = false;
const rawTauriInternals = window.__TAURI_INTERNALS__;
const rawTauriInvoke =
  rawTauriInternals && typeof rawTauriInternals.invoke === "function"
    ? rawTauriInternals.invoke.bind(rawTauriInternals)
    : null;

async function recordEnqueuedTransfers(entries) {
  let res;
  try {
    res = await fetch("/@soulsync-verify/record-enqueue", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entries }),
    });
  } catch (err) {
    throw new Error(
      `verify enqueue ledger unreachable (${err && err.message ? err.message : err})`
    );
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = await res.json();
      if (parsed && typeof parsed.error === "string") detail = parsed.error;
    } catch {}
    throw new Error(`verify enqueue ledger rejected entry: ${detail}`);
  }
}

async function guardedInvoke(cmd, args, options) {
  if (!rawTauriInvoke) {
    throw new Error("guarded Tauri invoke requires the Tauri runtime");
  }
  if (isGuardedTauriCommand(cmd)) {
    let res;
    try {
      res = await fetch("/@soulsync-verify/check-root", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cmd, args: args ?? null }),
      });
    } catch (err) {
      throw new Error(
        `blocked by verify root guard: check endpoint unreachable (${err && err.message ? err.message : err})`
      );
    }
    let verdict = null;
    try {
      verdict = await res.json();
    } catch {
      verdict = null;
    }
    if (!res.ok || !verdict || verdict.allowed !== true) {
      const reason =
        verdict && typeof verdict.error === "string"
          ? verdict.error
          : `blocked by verify root guard: command "${cmd}" refused (HTTP ${res.status})`;
      throw new Error(reason);
    }
    if (cmd === "set_library_root" || cmd === "set_share_root") {
      const nextArgs = {
        ...(args && typeof args === "object" && !Array.isArray(args) ? args : {}),
        path: verdict.canonicalPath,
      };
      return options === undefined
        ? rawTauriInvoke(cmd, nextArgs)
        : rawTauriInvoke(cmd, nextArgs, options);
    }
    throw new Error(`blocked by verify root guard: command "${cmd}" is not permitted`);
  }

  let result;
  if (args === undefined && options === undefined) {
    result = await rawTauriInvoke(cmd);
  } else if (options === undefined) {
    result = await rawTauriInvoke(cmd, args);
  } else {
    result = await rawTauriInvoke(cmd, args, options);
  }

  const enqueued = extractEnqueueEntries(cmd, args);
  if (enqueued) {
    await recordEnqueuedTransfers(enqueued);
  }
  return result;
}

if (rawTauriInvoke) {
  Object.defineProperty(window, "__SOULSYNC_VERIFY_INVOKE__", {
    value: guardedInvoke,
    writable: false,
    configurable: false,
  });
  invokeGuarded = true;
}

const guardedTauriInternals = rawTauriInternals
  ? new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "invoke") return guardedInvoke;
          if (prop === "ipc" || prop === "postMessage") {
            return () => {
              throw new Error(
                `blocked by verify root guard: direct ${String(prop)} call is disabled during verification`
              );
            };
          }
          const val = Reflect.get(rawTauriInternals, prop, rawTauriInternals);
          return typeof val === "function" ? val.bind(rawTauriInternals) : val;
        },
        has(_t, prop) {
          return prop in rawTauriInternals;
        },
      }
    )
  : undefined;

const guardedWindow = new Proxy(
  {},
  {
    get(_t, prop) {
      if (prop === "__TAURI_INTERNALS__") return guardedTauriInternals;
      if (prop === "__TAURI__") return undefined;
      if (prop === "window" || prop === "self" || prop === "globalThis") return guardedWindow;
      const val = Reflect.get(window, prop, window);
      return typeof val === "function" ? val.bind(window) : val;
    },
    set(_t, prop, value) {
      window[prop] = value;
      return true;
    },
    has(_t, prop) {
      return prop in window;
    },
  }
);

// Observe every audio element the app plays, without changing playback.
const audioEls = new Set();
const origPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function (...a) {
  audioEls.add(this);
  return origPlay.apply(this, a);
};

// A hidden page (locked screen, minimized window) does not advance CSS transitions, so a
// snapshot would show the first frame of any transition a click started. While the page
// is hidden, transitions are off and every style change lands at once.
const noTransitions = document.createElement("style");
noTransitions.textContent = "*, *::before, *::after { transition: none !important; }";
function syncTransitions() {
  if (document.visibilityState === "hidden") document.head.appendChild(noTransitions);
  else noTransitions.remove();
}
document.addEventListener("visibilitychange", syncTransitions);
syncTransitions();

// A hidden page gets no animation frames either, so a short timer stands in for them.
const nextFrame = () =>
  Promise.race([
    new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
    new Promise((r) => setTimeout(r, 100)),
  ]);

// Interactive controls (including [role=switch]) pass through pageOps guards before clicking.
const pageOps = createPageOps({
  nextFrame,
  ROOT_MENTION_RE,
  checkControlAllowed,
  checkFillAllowed,
  checkSelectAllowed,
});

async function click(locator) {
  const el = pageOps.locateOne(locator);
  const clicked = pageOps.describe(el);
  pageOps.assertControlAllowed(el);
  el.scrollIntoView({ block: "center", inline: "center" });
  await nextFrame();
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) {
    throw new Error(
      `${pageOps.describe(el)} is covered by ${hit ? pageOps.describe(hit) : "nothing"} at ${Math.round(x)},${Math.round(y)}`
    );
  }
  // The same event sequence a mouse click produces. Events are synthetic (isTrusted=false).
  const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window, button: 0 };
  const ptr = { ...base, pointerId: 1, pointerType: "mouse", isPrimary: true };
  hit.dispatchEvent(new PointerEvent("pointerover", ptr));
  hit.dispatchEvent(new MouseEvent("mouseover", base));
  hit.dispatchEvent(new PointerEvent("pointermove", ptr));
  hit.dispatchEvent(new MouseEvent("mousemove", base));
  hit.dispatchEvent(new PointerEvent("pointerdown", { ...ptr, buttons: 1 }));
  hit.dispatchEvent(new MouseEvent("mousedown", { ...base, buttons: 1 }));
  // WebKit on macOS focuses fields on mouse click but not buttons or links.
  const field = el.closest("input,textarea,select,[contenteditable=true]");
  if (field) field.focus({ preventScroll: true });
  hit.dispatchEvent(new PointerEvent("pointerup", ptr));
  hit.dispatchEvent(new MouseEvent("mouseup", base));
  hit.dispatchEvent(new MouseEvent("click", base));
  await nextFrame();
  return { clicked, at: [Math.round(x), Math.round(y)], route: location.pathname };
}

/** Scroll an element into view and return its center and the element hit there. */
async function centerHit(el) {
  el.scrollIntoView({ block: "center", inline: "center" });
  await nextFrame();
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) {
    throw new Error(
      `${pageOps.describe(el)} is covered by ${hit ? pageOps.describe(hit) : "nothing"} at ${Math.round(x)},${Math.round(y)}`
    );
  }
  return { x, y, hit };
}

// HTML5 drag and drop inside the page: dragstart on the source, then dragenter, dragover and
// drop (or dragleave when the target refuses) on the target, then dragend, all sharing one
// DataTransfer. Events are synthetic, so this proves the page's handlers, not a native drag.
async function drag(fromLocator, toLocator) {
  const from = pageOps.locateOne(fromLocator);
  const to = pageOps.locateOne(toLocator);
  for (const el of [from, to]) {
    pageOps.assertControlAllowed(el);
  }
  const start = await centerHit(from);
  const dataTransfer = new DataTransfer();
  const init = (x, y) => ({ bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, view: window, dataTransfer });
  const started = start.hit.dispatchEvent(new DragEvent("dragstart", init(start.x, start.y)));
  const types = Array.from(dataTransfer.types);
  const end = await centerHit(to);
  end.hit.dispatchEvent(new DragEvent("dragenter", init(end.x, end.y)));
  const accepted = !end.hit.dispatchEvent(new DragEvent("dragover", init(end.x, end.y)));
  if (accepted) end.hit.dispatchEvent(new DragEvent("drop", init(end.x, end.y)));
  else end.hit.dispatchEvent(new DragEvent("dragleave", init(end.x, end.y)));
  start.hit.dispatchEvent(new DragEvent("dragend", init(end.x, end.y)));
  await nextFrame();
  return {
    dragged: pageOps.describe(from),
    onto: pageOps.describe(to),
    started,
    types,
    accepted,
    dropped: accepted,
    route: location.pathname,
  };
}

async function setRoot(kind, path) {
  if (!invokeGuarded) {
    throw new Error("refused: set-root requires the guarded Tauri runtime");
  }
  if (kind === "dest") {
    await guardedInvoke("set_library_root", { path });
  } else if (kind === "share") {
    await guardedInvoke("set_share_root", { path: path ?? null });
  } else {
    throw new Error(`refused: unknown root kind "${kind}" (expected "dest" or "share")`);
  }
  await nextFrame();
  const config = await guardedInvoke("get_library_root_config");
  return { kind, path: path ?? null, config };
}

async function wait(locator, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const all = pageOps.locateAll(locator);
    if (all.length > 0) return { found: all.length, first: pageOps.describe(all[0]) };
    if (Date.now() > until) throw new Error(`timed out after ${timeoutMs} ms waiting for ${locator}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

function audio() {
  const redact = (u) => (u || "").replace(/token=[^&]+/, "token=REDACTED");
  return [...audioEls].map((el) => ({
    src: redact(el.currentSrc || el.src),
    paused: el.paused,
    muted: el.muted,
    volume: Number(el.volume.toFixed(2)),
    currentTime: Number(el.currentTime.toFixed(2)),
    duration: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : null,
    readyState: el.readyState,
    error: el.error ? `${el.error.code} ${el.error.message || ""}`.trim() : null,
  }));
}

async function runEval(js) {
  const fn = new Function("window", "globalThis", "self", `return (async () => { ${js} })()`);
  return await fn(guardedWindow, guardedWindow, guardedWindow);
}

const ops = {
  ping: () => ({ route: location.pathname, title: document.title }),
  read: () => pageOps.read(),
  outline: () => pageOps.outline(),
  rows: () => pageOps.rows(),
  audio,
  list: (a) => pageOps.locateAll(a.locator).map(pageOps.describe),
  click: (a) => click(a.locator),
  fill: (a) => pageOps.fill(a.locator, a.value ?? ""),
  select: (a) => pageOps.select(a.locator, a.value ?? ""),
  drag: (a) => drag(a.from, a.to),
  wait: (a) => wait(a.locator, a.timeoutMs),
  "set-root": (a) => setRoot(a.kind, a.path),
  eval: (a) => runEval(a.js),
};

async function runCommand({ id, op, args }) {
  try {
    if (!ops[op]) throw new Error(`unknown op "${op}". Known: ${Object.keys(ops).join(", ")}, snap`);
    const result = await ops[op](args || {});
    import.meta.hot.send("soulsync-verify:res", { id, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) });
  } catch (err) {
    import.meta.hot.send("soulsync-verify:res", { id, ok: false, error: String(err && err.message ? err.message : err) });
  }
}

if (import.meta.hot) {
  // Not awaited: Vite handles HMR messages one at a time, so a command that never
  // settles would block every command after it.
  import.meta.hot.on("soulsync-verify:cmd", (cmd) => {
    runCommand(cmd);
  });
  import.meta.hot.send("soulsync-verify:hello", {
    url: location.href,
    tauri: Boolean(window.__TAURI_INTERNALS__),
    invokeGuarded,
    userAgent: navigator.userAgent,
  });
}

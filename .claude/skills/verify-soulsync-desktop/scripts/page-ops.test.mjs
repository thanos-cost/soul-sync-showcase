import assert from "node:assert/strict";
import test from "node:test";

import {
  ROOT_MENTION_RE,
  checkControlAllowed,
  checkFillAllowed,
  checkSelectAllowed,
} from "./control-guard.mjs";
import { createPageOps, extractEnqueueEntries } from "./page-ops.mjs";

// Minimal faithful DOM harness for testing page-ops without external packages.
class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
  }
}

class FakeElement {
  constructor(tagName, attrs = {}, children = []) {
    this.tagName = tagName.toUpperCase();
    this._attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this._text = "";
    this._visible = true;
    this._events = [];
    this.focused = false;
    this.scrolled = false;

    for (const [k, v] of Object.entries(attrs)) {
      if (k === "_text") {
        this._text = String(v);
      } else if (k === "_visible") {
        this._visible = Boolean(v);
      } else if (v !== undefined && v !== null && v !== false) {
        this._attrs.set(k.toLowerCase(), v === true ? "" : String(v));
      }
    }

    for (const child of children) {
      if (typeof child === "string") {
        this._text += child;
      } else if (child) {
        this.appendChild(child);
      }
    }
  }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  get id() {
    return this._attrs.get("id") || "";
  }

  get name() {
    return this._attrs.get("name") || "";
  }

  get placeholder() {
    return this._attrs.get("placeholder") || "";
  }

  get disabled() {
    return this._attrs.has("disabled");
  }

  get readOnly() {
    return this._attrs.has("readonly");
  }

  get colSpan() {
    return Number(this._attrs.get("colspan") || "1");
  }

  getAttribute(name) {
    const key = name.toLowerCase();
    return this._attrs.has(key) ? this._attrs.get(key) : null;
  }

  hasAttribute(name) {
    return this._attrs.has(name.toLowerCase());
  }

  get textContent() {
    let out = this._text;
    for (const child of this.children) {
      const childText = child.textContent;
      if (childText) {
        out = out ? `${out} ${childText}` : childText;
      }
    }
    return out;
  }

  get innerText() {
    return this.textContent;
  }

  getBoundingClientRect() {
    if (!this._visible) return { left: 0, top: 0, width: 0, height: 0 };
    return { left: 10, top: 10, width: 120, height: 32 };
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  focus() {
    this.focused = true;
  }

  scrollIntoView() {
    this.scrolled = true;
  }

  dispatchEvent(ev) {
    this._events.push(ev.type);
    if (ev.bubbles && this.parentElement) {
      this.parentElement.dispatchEvent(ev);
    }
    return true;
  }

  matches(selector) {
    return matchesSelectorList(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (matchesSelectorList(child, selector, this)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeInputElement extends FakeElement {
  constructor(attrs = {}, children = []) {
    super("input", attrs, children);
    this._value = attrs.value !== undefined ? String(attrs.value) : "";
    this.checked = Boolean(attrs.checked);
    this.type = attrs.type ? String(attrs.type).toLowerCase() : "text";
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = String(v);
  }
}

class FakeTextAreaElement extends FakeElement {
  constructor(attrs = {}, children = []) {
    super("textarea", attrs, children);
    this._value = attrs.value !== undefined ? String(attrs.value) : "";
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = String(v);
  }
}

class FakeOptionElement extends FakeElement {
  constructor(attrs = {}, children = []) {
    super("option", attrs, children);
    this.value = attrs.value !== undefined ? String(attrs.value) : this.textContent.trim();
    this.label = attrs.label !== undefined ? String(attrs.label) : this.textContent.trim();
  }
}

class FakeSelectElement extends FakeElement {
  constructor(attrs = {}, children = []) {
    super("select", attrs, children);
    this._value = attrs.value !== undefined ? String(attrs.value) : "";
    if (!this._value && this.options.length > 0) {
      this._value = this.options[0].value;
    }
  }

  get options() {
    return this.querySelectorAll("option");
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = String(v);
  }
}

function matchesSimple(el, rawPart, scopeRoot) {
  let part = rawPart.trim();
  if (!part) return false;
  if (part === "*") return true;
  if (part === ":scope") return el === scopeRoot;

  // Split tag, #id, and [attr...] segments.
  const attrRe = /\[([^\]]+)\]/g;
  const attrs = [];
  part = part.replace(attrRe, (_, inner) => {
    attrs.push(inner);
    return "";
  });

  let idWanted = null;
  part = part.replace(/#([A-Za-z0-9_\\-]+)/g, (_, rawId) => {
    idWanted = rawId.replace(/\\/g, "");
    return "";
  });

  const tagWanted = part.trim();
  if (tagWanted && el.tagName.toLowerCase() !== tagWanted.toLowerCase()) {
    return false;
  }
  if (idWanted !== null && el.id !== idWanted) {
    return false;
  }

  for (const attrExpr of attrs) {
    const m = attrExpr.match(/^([A-Za-z0-9_-]+)(?:(\^=|=)["']?([^"']*)["']?)?$/);
    if (!m) return false;
    const [, attrName, op, want] = m;
    const actual = el.getAttribute(attrName);
    if (op === undefined) {
      if (actual === null) return false;
    } else if (op === "=") {
      if (actual !== want) return false;
    } else if (op === "^=") {
      if (actual === null || !actual.startsWith(want)) return false;
    }
  }
  return true;
}

function tokenizeSelector(selector) {
  const tokens = [];
  let cur = "";
  let bracketDepth = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[") {
      bracketDepth += 1;
      cur += ch;
    } else if (ch === "]") {
      bracketDepth = Math.max(0, bracketDepth - 1);
      cur += ch;
    } else if (bracketDepth === 0 && ch === ">") {
      if (cur.trim()) tokens.push(cur.trim());
      tokens.push(">");
      cur = "";
    } else if (bracketDepth === 0 && /\s/.test(ch)) {
      if (cur.trim()) tokens.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) tokens.push(cur.trim());
  return tokens;
}

function matchesComplex(el, selector, scopeRoot) {
  const tokens = tokenizeSelector(selector.trim());
  // Walk right-to-left over tokens with descendant or child (>) combinators.
  let idx = tokens.length - 1;
  if (!matchesSimple(el, tokens[idx], scopeRoot)) return false;
  idx -= 1;
  let current = el;

  while (idx >= 0) {
    let directChild = false;
    if (tokens[idx] === ">") {
      directChild = true;
      idx -= 1;
    }
    const targetToken = tokens[idx];
    idx -= 1;

    if (directChild) {
      if (!current.parentElement || !matchesSimple(current.parentElement, targetToken, scopeRoot)) {
        return false;
      }
      current = current.parentElement;
    } else {
      let ancestor = current.parentElement;
      let matched = null;
      while (ancestor) {
        if (matchesSimple(ancestor, targetToken, scopeRoot)) {
          matched = ancestor;
          break;
        }
        ancestor = ancestor.parentElement;
      }
      if (!matched) return false;
      current = matched;
    }
  }
  return true;
}

function matchesSelectorList(el, selectorList, scopeRoot = null) {
  return selectorList
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((sel) => matchesComplex(el, sel, scopeRoot));
}

function el(tag, attrs, children) {
  const lower = tag.toLowerCase();
  if (lower === "input") return new FakeInputElement(attrs, children);
  if (lower === "textarea") return new FakeTextAreaElement(attrs, children);
  if (lower === "select") return new FakeSelectElement(attrs, children);
  if (lower === "option") return new FakeOptionElement(attrs, children);
  return new FakeElement(tag, attrs, children);
}

function createFakeEnv(bodyChildren, pathname = "/sources") {
  const body = el("body", {}, bodyChildren);
  const documentElement = el("html", {}, [body]);
  const doc = {
    documentElement,
    body,
    visibilityState: "visible",
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    querySelector: (sel) => documentElement.querySelector(sel),
    getElementById: (id) => documentElement.querySelectorAll("*").find((n) => n.id === id) || null,
    createElement: (tag) => el(tag),
  };
  const ops = createPageOps({
    document: doc,
    window: { location: { pathname } },
    location: { pathname },
    getComputedStyle: (node) => ({
      visibility: node._visible ? "visible" : "hidden",
      display: node._visible ? "block" : "none",
    }),
    Event: FakeEvent,
    HTMLInputElement: FakeInputElement,
    HTMLTextAreaElement: FakeTextAreaElement,
    HTMLSelectElement: FakeSelectElement,
    Element: FakeElement,
    nextFrame: async () => {},
    ROOT_MENTION_RE,
    checkControlAllowed,
    checkFillAllowed,
    checkSelectAllowed,
  });
  return { doc, ops };
}

test("rows preserves Listen playlist table and stream views unchanged", () => {
  // Listen table view.
  const tableEnv = createFakeEnv(
    [
      el("main", {}, [
        el("div", { "aria-label": "Playlist view mode" }, [
          el("button", {}, ["Stream"]),
          el("button", {}, ["Table"]),
        ]),
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [el("th", {}, ["Title"]), el("th", {}, ["Artist"])]),
          ]),
          el("tbody", {}, [
            el("tr", {}, [el("td", {}, ["Float"]), el("td", {}, ["Artist A"])]),
          ]),
        ]),
      ]),
    ],
    "/listen/crate-1"
  );
  assert.deepEqual(tableEnv.ops.rows(), {
    view: "table",
    headers: ["Title", "Artist"],
    rows: [{ index: 0, cells: ["Float", "Artist A"] }],
  });

  // Listen stream view.
  const streamEnv = createFakeEnv(
    [
      el("main", {}, [
        el("div", { "aria-label": "Playlist view mode" }, [
          el("button", {}, ["Stream"]),
          el("button", {}, ["Table"]),
        ]),
        el("div", {}, [
          el("div", {}, [
            el("button", { "aria-label": "Pause Float" }, [""]),
            el("span", {}, ["Float"]),
          ]),
          el("div", {}, [
            el("button", { "aria-label": "Play Drift" }, [""]),
            el("span", {}, ["Drift"]),
          ]),
        ]),
      ]),
    ],
    "/listen/crate-1"
  );
  assert.deepEqual(streamEnv.ops.rows(), {
    view: "stream",
    rows: [
      { index: 0, playing: true, text: "Float" },
      { index: 1, playing: false, text: "Drift" },
    ],
  });
});

test("rows reads Source Detail table, Manual Search grouped sections, and Peer Folder Explorer dialog table", () => {
  // Source Detail page (/sources/1) with an expanded Discogs nested table that must not corrupt top-level rows.
  const detailEnv = createFakeEnv(
    [
      el("main", {}, [
        el("h1", {}, ["My List"]),
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [
              el("th", {}, ["Title"]),
              el("th", {}, ["Artist"]),
              el("th", {}, ["Status"]),
              el("th", {}, ["Actions"]),
            ]),
          ]),
          el("tbody", {}, [
            el("tr", {}, [
              el("td", {}, ["Creep"]),
              el("td", {}, ["Radiohead"]),
              el("td", {}, ["New"]),
              el("td", {}, [el("a", { href: "/search/song-1" }, ["Search"])]),
            ]),
            el("tr", {}, [
              el("td", {}, ["Archangel"]),
              el("td", {}, ["Burial"]),
              el("td", {}, ["New"]),
              el("td", {}, [el("a", { href: "/search/song-2" }, ["Search"])]),
            ]),
            el("tr", {}, [
              el("td", { colspan: "4" }, [
                el("table", {}, [
                  el("tbody", {}, [el("tr", {}, [el("td", {}, ["Nested Track"])])]),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ],
    "/sources/1"
  );

  const detailRows = detailEnv.ops.rows();
  assert.equal(detailRows.view, "table");
  assert.deepEqual(detailRows.headers, ["Title", "Artist", "Status", "Actions"]);
  assert.equal(detailRows.rows.length, 2);
  assert.deepEqual(detailRows.rows[0].cells, ["Creep", "Radiohead", "New", "Search"]);
  assert.equal(detailRows.rows[0].actions[0].locator, "row=0 >> text=Search");
  assert.deepEqual(detailRows.rows[1].cells, ["Archangel", "Burial", "New", "Search"]);
  assert.equal(detailRows.rows[1].actions[0].locator, "row=1 >> text=Search");

  // Picking the second row's Search link works by row index AND by row text without CSS selectors.
  const secondByIndex = detailEnv.ops.locateOne("row=1 >> text=Search");
  assert.equal(secondByIndex.getAttribute("href"), "/search/song-2");
  const secondByText = detailEnv.ops.locateOne("row~=Archangel >> text=Search");
  assert.equal(secondByText.getAttribute("href"), "/search/song-2");

  // Manual Search grouped quality tier sections (/search/song-2).
  const searchEnv = createFakeEnv(
    [
      el("main", {}, [
        el("h1", {}, ["Burial — Archangel"]),
        el("div", {}, [
          el("section", {}, [
            el("div", {}, [el("h2", {}, ["FLAC"]), el("span", {}, ["1 candidate"])]),
            el("table", {}, [
              el("thead", {}, [
                el("tr", {}, [el("th", {}, ["File"]), el("th", {}, ["Peer"]), el("th", {}, ["Actions"])]),
              ]),
              el("tbody", {}, [
                el("tr", {}, [
                  el("td", {}, ["02 - Archangel.flac"]),
                  el("td", {}, ["peer_flac"]),
                  el("td", {}, [
                    el("button", { title: "Explore peer's full folder" }, ["Folder"]),
                    el("button", {}, ["Enqueue"]),
                  ]),
                ]),
              ]),
            ]),
          ]),
          el("section", {}, [
            el("div", {}, [el("h2", {}, ["MP3 320"]), el("span", {}, ["1 candidate"])]),
            el("table", {}, [
              el("thead", {}, [
                el("tr", {}, [el("th", {}, ["File"]), el("th", {}, ["Peer"]), el("th", {}, ["Actions"])]),
              ]),
              el("tbody", {}, [
                el("tr", {}, [
                  el("td", {}, ["02 - Archangel.mp3"]),
                  el("td", {}, ["peer_mp3"]),
                  el("td", {}, [
                    el("button", { title: "Explore peer's full folder" }, ["Folder"]),
                    el("button", {}, ["Enqueue"]),
                  ]),
                ]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ],
    "/search/song-2"
  );

  const grouped = searchEnv.ops.rows();
  assert.equal(grouped.view, "grouped-table");
  assert.equal(grouped.groups.length, 2);
  assert.equal(grouped.groups[0].heading, "FLAC");
  assert.equal(grouped.groups[1].heading, "MP3 320");
  assert.equal(grouped.rows.length, 2);
  assert.equal(grouped.rows[0].group, "FLAC");
  assert.equal(grouped.rows[1].group, "MP3 320");
  assert.equal(grouped.rows[1].index, 1);
  assert.equal(grouped.rows[1].actions[1].locator, "row=1 >> text=Enqueue");

  // Can target second group by section heading or global row index without CSS selectors.
  const mp3Enqueue = searchEnv.ops.locateOne("section=MP3 320 >> row=0 >> text=Enqueue");
  const mp3EnqueueGlobal = searchEnv.ops.locateOne("row=1 >> text=Enqueue");
  assert.equal(mp3Enqueue, mp3EnqueueGlobal);

  // When a row has a "Queued" Slot badge AND a "Queued" button, role=button scopes uniquely.
  const queuedSlotEnv = createFakeEnv(
    [
      el("main", {}, [
        el("section", {}, [
          el("h2", {}, ["FLAC"]),
          el("table", {}, [
            el("thead", {}, [el("tr", {}, [el("th", {}, ["File"]), el("th", {}, ["Slot"]), el("th", {}, ["Actions"])])]),
            el("tbody", {}, [
              el("tr", {}, [
                el("td", {}, ["02 - Archangel.flac"]),
                el("td", {}, [el("span", {}, ["Queued"])]),
                el("td", {}, [el("button", { disabled: true }, ["Queued"])]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ],
    "/search/song-2"
  );
  const queuedRows = queuedSlotEnv.ops.rows();
  assert.equal(queuedRows.rows[0].actions[0].locator, "row=0 >> role=button >> text=Queued");
  assert.equal(queuedSlotEnv.ops.locateOne("row=0 >> role=button >> text=Queued").tagName, "BUTTON");

  // Open Peer Folder Explorer dialog takes priority in rows().
  const dialogEnv = createFakeEnv(
    [
      el("main", {}, [
        el("table", {}, [
          el("thead", {}, [el("tr", {}, [el("th", {}, ["Background"])])]),
          el("tbody", {}, [el("tr", {}, [el("td", {}, ["Hidden behind modal"])])]),
        ]),
      ]),
      el("div", { role: "dialog", "aria-label": "Peer Folder Explorer" }, [
        el("h3", {}, ["Untrue (2007)"]),
        el("table", {}, [
          el("thead", {}, [
            el("tr", {}, [el("th", {}, ["File"]), el("th", {}, ["Format"]), el("th", {}, ["Single Track"])]),
          ]),
          el("tbody", {}, [
            el("tr", {}, [
              el("td", {}, ["01 - Untitled.flac"]),
              el("td", {}, ["FLAC"]),
              el("td", {}, [el("button", {}, ["Download This File"])]),
            ]),
          ]),
        ]),
      ]),
    ],
    "/search/song-2"
  );

  const dialogRows = dialogEnv.ops.rows();
  assert.equal(dialogRows.view, "dialog-table");
  assert.equal(dialogRows.dialog, "Untrue (2007)");
  assert.deepEqual(dialogRows.headers, ["File", "Format", "Single Track"]);
  assert.equal(dialogRows.rows.length, 1);
  assert.equal(dialogRows.rows[0].actions[0].locator, "role=dialog >> row=0 >> text=Download This File");
  assert.ok(dialogEnv.ops.locateOne("role=dialog >> row=0 >> text=Download This File"));
});

test("read reports visible toasts outside main and open dialog heading/text without misreading main status", () => {
  const env = createFakeEnv(
    [
      el("main", {}, [
        el("h1", {}, ["Sources"]),
        el("div", { role: "status", "aria-live": "polite" }, ["Engine status Logged in"]),
        el("p", {}, ["Your sources list"]),
      ]),
      el("div", { role: "dialog", "aria-labelledby": "source-modal-title" }, [
        el("h2", { id: "source-modal-title" }, ["Add Sync Source"]),
        el("p", {}, ["Enter one entry per line"]),
      ]),
      el("div", { "aria-live": "polite" }, [
        el("div", {}, [
          el("span", {}, ['Added source "Verify Test List"']),
          el("button", { "aria-label": "Dismiss notification" }, [""]),
        ]),
      ]),
    ],
    "/sources"
  );

  const res = env.ops.read();
  assert.equal(res.route, "/sources");
  assert.equal(res.heading, "Sources");
  assert.deepEqual(res.toasts, ['Added source "Verify Test List"']);
  assert.deepEqual(res.dialog, {
    heading: "Add Sync Source",
    text: "Add Sync Source Enter one entry per line",
  });
});

test("outline emits label locators for htmlFor/wrapping labels and placeholders, css=#id for unlabelled fields, native checked, and scoped disambiguation", () => {
  const env = createFakeEnv(
    [
      el("main", {}, [
        el("button", {}, ["Add Source"]),
        el("input", { type: "text", placeholder: "Search title or artist..." }),
        el("input", { id: "orphan-input", type: "text" }),
        el("table", {}, [
          el("tbody", {}, [
            el("tr", {}, [el("td", {}, ["Row 1"]), el("td", {}, [el("a", { href: "/search/1" }, ["Search"])])]),
            el("tr", {}, [el("td", {}, ["Row 2"]), el("td", {}, [el("a", { href: "/search/2" }, ["Search"])])]),
          ]),
        ]),
      ]),
      el("div", { role: "dialog", "aria-labelledby": "source-modal-title" }, [
        el("h2", { id: "source-modal-title" }, ["Add Sync Source"]),
        el("label", {}, [
          el("input", { type: "radio", name: "textfile_mode", value: "track", checked: true }),
          "Track (Artist - Title)",
        ]),
        el("label", {}, [
          el("input", { type: "radio", name: "textfile_mode", value: "album", checked: false }),
          "Album (Artist - Album)",
        ]),
        el("label", { for: "songs-textarea" }, ["Entries (one per line)"]),
        el("textarea", { id: "songs-textarea", placeholder: "Four Tet - Baby" }),
        el("label", { for: "source-name" }, ["Crate / Source Name"]),
        el("input", { id: "source-name", type: "text", placeholder: "e.g. Late Night House" }),
        el("button", { type: "submit" }, ["Add Source"]),
      ]),
    ],
    "/sources"
  );

  const items = env.ops.outline();
  const findByLocator = (loc) => items.find((i) => i.locator === loc);

  assert.ok(findByLocator("label=Entries (one per line)"), "textarea labelled via htmlFor");
  assert.ok(findByLocator("label=Crate / Source Name"), "input labelled via htmlFor");
  assert.ok(findByLocator("label=Search title or artist..."), "input labelled via placeholder");
  assert.ok(findByLocator("css=#orphan-input"), "unlabelled input falls back to css=#id");

  const trackRadio = findByLocator("label=Track (Artist - Title)");
  const albumRadio = findByLocator("label=Album (Artist - Album)");
  assert.equal(trackRadio?.checked, true);
  assert.equal(albumRadio?.checked, false);

  // Dialog submit button is disambiguated from the background Add Source button without CSS selectors.
  assert.ok(findByLocator("role=dialog >> text=Add Source"));
  assert.equal(env.ops.locateOne("role=dialog >> text=Add Source").getAttribute("type"), "submit");

  // Every locator emitted for form fields resolves cleanly to 1 element.
  for (const loc of [
    "label=Entries (one per line)",
    "label=Crate / Source Name",
    "label=Search title or artist...",
    "css=#orphan-input",
    "label=Track (Artist - Title)",
  ]) {
    assert.ok(env.ops.locateOne(loc), `locator ${loc} must match 1 element`);
  }

  // Row Search links in outline are disambiguated by row index.
  assert.ok(findByLocator("row=0 >> text=Search"));
  assert.ok(findByLocator("row=1 >> text=Search"));
});

test("outline disambiguates links colliding with non-interactive text and duplicate aria-label buttons", () => {
  const env = createFakeEnv(
    [
      el("main", {}, [
        el("div", {}, [
          el("a", { href: "/sources/1" }, ["Verify Scratch List"]),
          el("span", {}, ["Verify Scratch List"]),
        ]),
      ]),
      el("div", { "aria-live": "polite" }, [
        el("div", {}, [
          el("span", {}, ["Updated"]),
          el("button", { "aria-label": "Dismiss notification" }, [""]),
        ]),
        el("div", {}, [
          el("span", {}, ["Synced"]),
          el("button", { "aria-label": "Dismiss notification" }, [""]),
        ]),
      ]),
    ],
    "/sources"
  );

  const items = env.ops.outline();
  const sourceLink = items.find((i) => i.tag === "a" && i.text === "Verify Scratch List");
  assert.equal(sourceLink?.locator, "role=link >> text=Verify Scratch List");
  assert.equal(env.ops.locateOne(sourceLink.locator).getAttribute("href"), "/sources/1");

  const dismissLocators = items
    .filter((i) => i.tag === "button" && i.locator?.startsWith("label=Dismiss notification"))
    .map((i) => i.locator);
  assert.deepEqual(dismissLocators, [
    "label=Dismiss notification >> nth=0",
    "label=Dismiss notification >> nth=1",
  ]);
  for (const item of items) {
    assert.ok(item.locator, "every interactive item gets a locator");
    assert.ok(env.ops.locateOne(item.locator), `emitted locator ${item.locator} resolves uniquely`);
  }
});

test("select updates native select via prototype setter, dispatches input and change, and enforces safety guards", async () => {
  const statusSelect = el("select", { "aria-label": "Filter by status", value: "" }, [
    el("option", { value: "" }, ["All Statuses"]),
    el("option", { value: "new" }, ["New"]),
    el("option", { value: "queued" }, ["Queued"]),
    el("option", { value: "locked", disabled: true }, ["Locked"]),
  ]);
  const disabledSelect = el("select", { "aria-label": "Disabled dropdown", disabled: true }, [
    el("option", { value: "a" }, ["A"]),
  ]);
  const rootSelect = el("select", { id: "dest-root-selector", "aria-label": "Dest root choice" }, [
    el("option", { value: "a" }, ["A"]),
  ]);
  const plainButton = el("button", {}, ["Not a select"]);

  const env = createFakeEnv(
    [el("main", {}, [statusSelect, disabledSelect, rootSelect, plainButton])],
    "/sources/1"
  );

  // Select by option value.
  const byValue = await env.ops.select("label=Filter by status", "new");
  assert.equal(byValue.value, "new");
  assert.equal(byValue.label, "New");
  assert.equal(statusSelect.value, "new");
  assert.deepEqual(statusSelect._events, ["input", "change"]);

  // Select by option label.
  statusSelect._events = [];
  const byLabel = await env.ops.select("label=Filter by status", "All Statuses");
  assert.equal(byLabel.value, "");
  assert.equal(byLabel.label, "All Statuses");
  assert.deepEqual(statusSelect._events, ["input", "change"]);

  // Empty value string matches <option value="">.
  statusSelect._events = [];
  await env.ops.select("label=Filter by status", "queued");
  const backToEmpty = await env.ops.select("label=Filter by status", "");
  assert.equal(backToEmpty.value, "");
  assert.equal(backToEmpty.label, "All Statuses");

  // Unknown option fails with available options listed.
  await assert.rejects(
    () => env.ops.select("label=Filter by status", "nonexistent"),
    /option "nonexistent" not found/i
  );

  // Disabled option refused.
  await assert.rejects(
    () => env.ops.select("label=Filter by status", "locked"),
    /disabled/i
  );

  // Non-select element refused.
  await assert.rejects(
    () => env.ops.select("text=Not a select", "a"),
    /not a select/i
  );

  // Safety guards: disabled and library root selects are refused.
  await assert.rejects(() => env.ops.select("label=Disabled dropdown", "a"), /disabled/i);
  await assert.rejects(() => env.ops.select("label=Dest root choice", "a"), /safety guard/i);
});

test("extractEnqueueEntries parses single-file and peer-folder enqueues and ignores other commands", () => {
  assert.deepEqual(
    extractEnqueueEntries("enqueue_search_result", {
      songId: "txt:abc",
      payload: {
        username: "peer one",
        filename: "@@peer1\\Music\\02 - Creep.flac",
        size: 28412345,
      },
    }),
    [
      {
        cmd: "enqueue_search_result",
        songId: "txt:abc",
        username: "peer one",
        filename: "@@peer1\\Music\\02 - Creep.flac",
        size: 28412345,
      },
    ]
  );

  assert.deepEqual(
    extractEnqueueEntries("enqueue_peer_folder", {
      songId: "txt:album",
      payload: {
        username: "peer_two",
        files: [
          { filename: "@@p\\01.flac", size: 1000 },
          { filename: "@@p\\02.flac", size: 2000 },
        ],
      },
    }),
    [
      {
        cmd: "enqueue_peer_folder",
        songId: "txt:album",
        username: "peer_two",
        filename: "@@p\\01.flac",
        size: 1000,
      },
      {
        cmd: "enqueue_peer_folder",
        songId: "txt:album",
        username: "peer_two",
        filename: "@@p\\02.flac",
        size: 2000,
      },
    ]
  );

  assert.equal(extractEnqueueEntries("list_sources", {}), null);
  assert.equal(extractEnqueueEntries("enqueue_search_result", { songId: "", payload: {} }), null);
});

// Made-up values. A leak of any of them into op output fails the assertions below.
const FAKE_PASSWORD = "made-up-password-4417";
const FAKE_USERNAME = "made-up-slsk-user";
const FAKE_REDIRECT = "http://127.0.0.1:8888/callback?code=made-up-code-9021&state=x";

function credentialForm() {
  return createFakeEnv(
    [
      el("main", {}, [
        el("label", { for: "discogs-token" }, ["Discogs personal access token"]),
        el("input", { id: "discogs-token", type: "password" }),
        el("label", { for: "soulseek-username" }, ["Soulseek username"]),
        el("input", { id: "soulseek-username", type: "text" }),
        el("label", { for: "onboarding-soulseek-username" }, ["Onboarding Soulseek username"]),
        el("input", { id: "onboarding-soulseek-username", type: "text" }),
        el("label", { for: "spotify-redirect-url" }, ["Spotify redirect URL"]),
        el("input", { id: "spotify-redirect-url", type: "text" }),
        el("label", { for: "source-name" }, ["Crate / Source Name"]),
        el("input", { id: "source-name", type: "text" }),
      ]),
    ],
    "/settings"
  );
}

test("fill never returns the value of a password or credential field", async () => {
  const env = credentialForm();
  for (const [locator, secret] of [
    ["label=Discogs personal access token", FAKE_PASSWORD],
    ["label=Soulseek username", FAKE_USERNAME],
    ["label=Onboarding Soulseek username", FAKE_USERNAME],
    ["label=Spotify redirect URL", FAKE_REDIRECT],
  ]) {
    const res = await env.ops.fill(locator, secret);
    assert.equal(res.redacted, true, `${locator} reports redacted`);
    assert.equal(res.value, "[REDACTED]");
    assert.ok(!JSON.stringify(res).includes(secret), `${locator} output holds no secret`);
    assert.equal(env.ops.locateOne(locator).value, secret, "the field itself still gets the value");
  }

  const plain = await env.ops.fill("label=Crate / Source Name", "Late Night");
  assert.equal(plain.redacted, false);
  assert.equal(plain.value, "Late Night");
});

test("outline reports field values and redacts password and credential fields", async () => {
  const env = createFakeEnv(
    [
      el("main", {}, [
        el("input", { id: "discogs-token", type: "password", "aria-label": "Token", value: FAKE_PASSWORD }),
        el("input", { id: "soulseek-username", type: "text", "aria-label": "User", value: FAKE_USERNAME }),
        el("input", { id: "onboarding-soulseek-username", type: "text", "aria-label": "Onboarding user", value: FAKE_USERNAME }),
        el("input", { id: "spotify-redirect-url", type: "text", "aria-label": "Redirect", value: FAKE_REDIRECT }),
        el("input", { id: "source-name", type: "text", "aria-label": "Name", value: "Fetched Playlist" }),
        el("textarea", { "aria-label": "Entries", value: "Burial - Archangel" }),
        el("select", { "aria-label": "Filter by status", value: "new" }, [
          el("option", { value: "new" }, ["New"]),
        ]),
        el("button", {}, ["Fetch playlist name"]),
      ]),
    ],
    "/sources"
  );

  const items = env.ops.outline();
  const valueOf = (locator) => items.find((i) => i.locator === locator)?.value;
  assert.equal(valueOf("label=Name"), "Fetched Playlist");
  assert.equal(valueOf("label=Entries"), "Burial - Archangel");
  assert.equal(valueOf("label=Filter by status"), "new");
  assert.equal(valueOf("label=Token"), "[REDACTED]");
  assert.equal(valueOf("label=User"), "[REDACTED]");
  assert.equal(valueOf("label=Onboarding user"), "[REDACTED]");
  assert.equal(valueOf("label=Redirect"), "[REDACTED]");
  assert.equal(valueOf("text=Fetch playlist name"), undefined, "buttons carry no value");

  const output = JSON.stringify(items);
  for (const secret of [FAKE_PASSWORD, FAKE_USERNAME, FAKE_REDIRECT]) {
    assert.ok(!output.includes(secret), "outline output holds no secret");
  }
});

test("outline locates radios by label, and by name and value only when there is no label or id", () => {
  const env = createFakeEnv([
    el("div", { role: "dialog" }, [
      el("label", {}, [
        el("input", { type: "radio", name: "discogs_list_type", value: "wantlist" }),
        "Wantlist — albums you want",
      ]),
      el("input", { type: "radio", name: "bare", value: "one" }),
      el("input", { type: "radio", name: "bare", value: 'say "two"', checked: true }),
      el("input", { type: "checkbox", name: "flag", value: "on" }),
      el("input", { type: "radio", name: "with-id", value: "x", id: "has-id" }),
    ]),
  ]);

  const locators = env.ops.outline().map((i) => i.locator);
  assert.deepEqual(locators, [
    "label=Wantlist — albums you want",
    'css=input[name="bare"][value="one"]',
    'css=input[name="bare"][value="say \\"two\\""]',
    'css=input[name="flag"][value="on"]',
    "css=#has-id",
  ]);
  assert.equal(env.ops.locateOne('css=input[name="bare"][value="one"]').value, "one");
});

// Source Detail with two Discogs releases, the first one expanded.
function discogsDetail(expansion) {
  const release = (title) =>
    el("tr", {}, [el("td", {}, [title]), el("td", {}, [el("a", { href: "/search/x" }, ["Search"])])]);
  return createFakeEnv(
    [
      el("main", {}, [
        el("table", {}, [
          el("thead", {}, [el("tr", {}, [el("th", {}, ["Title"]), el("th", {}, ["Actions"])])]),
          el("tbody", {}, [
            release("Untrue"),
            el("tr", {}, [el("td", { colspan: "2" }, [el("div", {}, [expansion])])]),
            release("Rival Dealer"),
          ]),
        ]),
      ]),
    ],
    "/sources/1"
  );
}

test("rows reports an expanded Discogs tracklist under its release without moving other rows", () => {
  const track = (position, title) =>
    el("tr", {}, [el("td", {}, [position]), el("td", {}, [title])]);
  const env = discogsDetail(
    el("table", {}, [
      el("thead", {}, [el("tr", {}, [el("th", {}, ["#"]), el("th", {}, ["Track"])])]),
      el("tbody", {}, [track("A1", "Archangel"), track("A2", "Near Dark")]),
    ])
  );

  const { view, headers, rows } = env.ops.rows();
  assert.equal(view, "table");
  assert.deepEqual(headers, ["Title", "Actions"]);
  assert.deepEqual(
    rows.map((r) => [r.index, r.cells[0]]),
    [
      [0, "Untrue"],
      [1, "Rival Dealer"],
    ]
  );
  assert.deepEqual(rows[0].expansion, {
    headers: ["#", "Track"],
    rows: [
      { index: 0, cells: ["A1", "Archangel"] },
      { index: 1, cells: ["A2", "Near Dark"] },
    ],
  });
  assert.equal(rows[1].expansion, undefined);
  assert.ok(env.ops.locateOne("row=1").textContent.includes("Rival Dealer"));
});

test("rows reports the loading, error, or empty text of an expanded Discogs release", () => {
  const env = discogsDetail(el("p", {}, ["No tracks listed."]));
  const { rows } = env.ops.rows();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].expansion, { message: "No tracks listed." });
});

// The pages below copy the markup of DownloadsPage.tsx, ActivityPage.tsx and the built-in
// engine's schedule form. innerText applies the pages' CSS uppercase, so those strings are
// uppercase here too.
const headerRow = (...names) => el("thead", {}, [el("tr", {}, names.map((n) => el("th", {}, [n])))]);

const rowActions = (songId) =>
  el("td", {}, [
    el("div", {}, [
      el("a", { href: `/search/${encodeURIComponent(songId)}` }, ["Search"]),
      el("button", { type: "button" }, ["Retry"]),
      el("button", { type: "button" }, ["Remove"]),
    ]),
  ]);

function downloadsMain() {
  return el("main", {}, [
    el("div", {}, [
      el("button", { type: "button" }, ["Live events"]),
      el("button", { type: "button" }, ["Refresh"]),
      el("div", { role: "status" }, [el("p", {}, ["slskd is currently unreachable"])]),
      el("div", {}, [
        el("table", {}, [
          headerRow("FILE", "PEER", "STATUS ↑", "PROGRESS", "SIZE", "SPEED", "SOURCE", "ACTIONS"),
          el("tbody", {}, [
            el("tr", {}, [
              el("td", {}, ["one.flac"]),
              el("td", {}, ["peer-a"]),
              el("td", {}, ["Downloading"]),
              el("td", {}, ["45%"]),
              el("td", {}, ["30 MB"]),
              el("td", {}, ["1.2 MB/s"]),
              el("td", {}, ["Verify list"]),
              el("td", {}, []),
            ]),
            el("tr", {}, [
              el("td", {}, ["two.mp3"]),
              el("td", {}, ["peer-b"]),
              el("td", {}, ["Failed"]),
              el("td", {}, ["Timed out"]),
              el("td", {}, ["8 MB"]),
              el("td", {}, ["—"]),
              el("td", {}, ["Verify list"]),
              rowActions("tf:two"),
            ]),
          ]),
        ]),
      ]),
      el("section", {}, [
        el("div", {}, [el("h2", {}, ["NEEDS ATTENTION — STALLED OR LOST BY SLSKD"]), el("span", {}, ["1"])]),
        el("div", {}, [
          el("table", {}, [
            headerRow("SONG", "STATUS", "QUEUED AT", "ACTIONS"),
            el("tbody", {}, [
              el("tr", {}, [
                el("td", {}, ["Nobody — Three"]),
                el("td", {}, ["Stalled"]),
                el("td", {}, ["2026-12-07 19:00:00"]),
                rowActions("tf:three"),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]),
  ]);
}

test("rows reads both Downloads tables with each row's status, song ID and actions", () => {
  const { ops } = createFakeEnv([downloadsMain()], "/downloads");
  const out = ops.rows();

  assert.equal(out.view, "downloads");
  assert.equal(out.notice, "slskd is currently unreachable");
  assert.deepEqual(
    out.rows.map(({ index, group, status, songId }) => ({ index, group, status, songId })),
    [
      { index: 0, group: "transfers", status: "Downloading", songId: null },
      { index: 1, group: "transfers", status: "Failed", songId: "tf:two" },
      { index: 2, group: "needs-attention", status: "Stalled", songId: "tf:three" },
    ]
  );
  assert.equal(out.rows[0].cells[3], "45%");
  assert.deepEqual(
    out.rows[2].actions.map((a) => [a.text, a.locator]),
    [
      ["Search", "row=2 >> text=Search"],
      ["Retry", "row=2 >> text=Retry"],
      ["Remove", "row=2 >> text=Remove"],
    ]
  );

  // The row index rows() prints is the one row= clicks.
  for (const action of [...out.rows[1].actions, ...out.rows[2].actions]) {
    ops.assertControlAllowed(ops.locateOne(action.locator));
  }
  const remove = ops.locateOne("row=2 >> text=Remove");
  assert.ok(remove.closest("section"), "row=2 is the Needs Attention row");
});

test("the Remove confirm dialog resolves to Remove Song and is allowed", () => {
  const dialog = el("div", { role: "dialog" }, [
    el("div", {}, [
      el("h3", {}, ["Remove song from queue?"]),
      el("div", {}, [
        el("button", { type: "button" }, ["Cancel"]),
        el("button", { type: "button" }, ["Remove Song"]),
      ]),
    ]),
  ]);
  const { ops } = createFakeEnv([downloadsMain(), dialog], "/downloads");
  const confirm = ops.locateOne("role=dialog >> text=Remove Song");
  assert.equal(confirm.tagName, "BUTTON");
  ops.assertControlAllowed(confirm);
});

const kpiCard = (label, value, note) =>
  el("div", {}, [el("div", {}, [el("span", {}, [label])]), el("p", {}, [value]), el("p", {}, [note])]);

function activityMain({ running = false, runs = true } = {}) {
  return el("main", {}, [
    el("div", {}, [
      el("h1", {}, ["Pipeline Activity"]),
      el("button", { type: "button" }, ["Refresh"]),
      el("div", { role: "alert" }, [el("p", {}, ["slskd could not start"])]),
      el("div", {}, [
        el("div", {}, [
          el("div", {}, []),
          el("div", {}, [
            el("div", {}, [
              el("span", {}, [running ? "Pipeline Running" : "Pipeline Idle"]),
              el("span", {}, [running ? "Active · Live" : "Idle · Live"]),
            ]),
            el("p", {}, [running ? "Searching tracks" : "Next scheduled run in 3h 46m"]),
          ]),
        ]),
        el("div", {}, [
          el("button", { type: "button" }, ["Run Pipeline Now"]),
          el("button", { type: "button" }, ["Deliver Now"]),
        ]),
      ]),
      el("div", {}, [
        kpiCard("NEXT RUN", "3h 46m", "until scheduled execution"),
        kpiCard("DAILY SCHEDULE", "04:15", "24-hour local timezone"),
        kpiCard("LAST RUN", "12s", "Run #1 · completed"),
      ]),
      runs
        ? el("div", {}, [
            el("table", {}, [
              headerRow("RUN", "SUMMARY", "STARTED", "DURATION", "NEW", "QUEUED", "DELIVERED", "STATUS"),
              el("tbody", {}, [
                el("tr", {}, [
                  el("td", {}, ["#1"]),
                  el("td", {}, ["2 tracks queued"]),
                  el("td", {}, ["2026-12-07 20:13:33"]),
                  el("td", {}, ["12s"]),
                  el("td", {}, ["0"]),
                  el("td", {}, ["2"]),
                  el("td", {}, ["0"]),
                  el("td", {}, ["Completed"]),
                ]),
              ]),
            ]),
          ])
        : el("div", {}, [el("p", {}, ["No pipeline runs yet"])]),
    ]),
  ]);
}

test("rows reads the Activity page's current run summary and run history", () => {
  const { ops } = createFakeEnv([activityMain()], "/activity");
  const out = ops.rows();

  assert.equal(out.view, "activity");
  assert.deepEqual(out.current, {
    state: "Pipeline Idle",
    badge: "Idle · Live",
    detail: "Next scheduled run in 3h 46m",
  });
  assert.equal(out.nextRun, "3h 46m");
  assert.equal(out.dailySchedule, "04:15");
  assert.equal(out.lastRun, "Run #1 · completed");
  assert.deepEqual(out.errors, ["slskd could not start"]);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].run, "#1");
  assert.equal(out.rows[0].status, "Completed");
  assert.equal(out.rows[0].cells[1], "2 tracks queued");

  for (const locator of ["text=Run Pipeline Now", "text=Deliver Now", "text=Refresh"]) {
    ops.assertControlAllowed(ops.locateOne(locator));
  }
});

test("rows reports a running pipeline on Activity before any run has finished", () => {
  const { ops } = createFakeEnv([activityMain({ running: true, runs: false })], "/activity");
  const out = ops.rows();
  assert.equal(out.view, "activity");
  assert.equal(out.current.state, "Pipeline Running");
  assert.equal(out.current.detail, "Searching tracks");
  assert.deepEqual(out.rows, []);
});

test("the daily schedule can be set while the library root card on the same Settings page stays refused", async () => {
  const { ops } = createFakeEnv(
    [
      el("main", {}, [
        el("div", {}, [
          el("section", {}, [
            el("div", {}, [
              el("label", { for: "library-dest-root" }, ["Library dest root"]),
              el("input", { id: "library-dest-root", type: "text", value: "/tmp/library" }),
              el("button", { type: "button" }, ["Change"]),
              el("button", { type: "button" }, ["Apply"]),
            ]),
          ]),
          el("form", { "aria-label": "Daily schedule" }, [
            el("div", {}, [
              el("label", { for: "scheduled-time" }, ["Daily Pipeline Run Time"]),
              el("input", { id: "scheduled-time", type: "time", value: "00:00" }),
            ]),
            el("button", { type: "submit" }, ["Save Schedule"]),
          ]),
        ]),
      ]),
    ],
    "/settings"
  );

  const filled = await ops.fill("label=Daily Pipeline Run Time", "04:15");
  assert.equal(filled.value, "04:15");
  assert.equal(filled.redacted, false);
  ops.assertControlAllowed(ops.locateOne("text=Save Schedule"));
  for (const locator of ["text=Change", "text=Apply"]) {
    assert.throws(() => ops.assertControlAllowed(ops.locateOne(locator)), /safety guard/);
  }
});

// The Settings desktop card as SettingsPage.tsx renders it with the status "requiresApproval".
function desktopCard() {
  return el("main", {}, [
    el("section", { "aria-label": "Desktop" }, [
      el("div", {}, [
        el("label", { for: "hide-dock-icon-when-closed" }, [
          el("input", { id: "hide-dock-icon-when-closed", type: "checkbox" }),
          "Hide the Dock icon while the window is closed",
        ]),
      ]),
      el("div", { "data-testid": "open-at-login-setting" }, [
        el("div", {}, [
          el("label", { for: "open-at-login" }, [
            el("input", { id: "open-at-login", type: "checkbox" }),
            "Open at login",
          ]),
          el("span", { "data-testid": "open-at-login-status" }, ["Waiting for approval"]),
        ]),
        el("p", {}, ["macOS needs your approval in System Settings, Login Items."]),
        el("button", { type: "button" }, ["Open System Settings"]),
      ]),
    ]),
    el("form", { "aria-label": "Daily schedule" }, [
      el("label", { for: "scheduled-time" }, ["Daily Pipeline Run Time"]),
      el("input", { id: "scheduled-time", type: "time", value: "00:00" }),
      el("button", { type: "submit" }, ["Save Schedule"]),
    ]),
  ]);
}

test("click refuses the Open at login toggle and the System Settings button, and allows the other Settings controls", () => {
  const { ops } = createFakeEnv([desktopCard()], "/settings");

  for (const locator of [
    "label=Open at login",
    "css=#open-at-login",
    "text~=Open at login",
    "text=Open System Settings",
  ]) {
    assert.throws(
      () => ops.assertControlAllowed(ops.locateOne(locator)),
      /safety guard.*login item/is,
      locator
    );
  }
  for (const locator of ["css=#hide-dock-icon-when-closed", "label=Daily Pipeline Run Time", "text=Save Schedule"]) {
    ops.assertControlAllowed(ops.locateOne(locator));
  }
});

test("click refuses everything inside the Open at login row, so its status text is not a way in", () => {
  const { ops } = createFakeEnv([desktopCard()], "/settings");
  assert.throws(
    () => ops.assertControlAllowed(ops.locateOne("text=Waiting for approval")),
    /safety guard/
  );
});

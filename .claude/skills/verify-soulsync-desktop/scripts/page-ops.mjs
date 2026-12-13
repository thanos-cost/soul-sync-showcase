// Browser-safe DOM inspection, locator resolution, form/select/row operations, and enqueue
// extraction shared by page-client.js (served via /@soulsync-verify/page-ops) and unit tests.

const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();

export const REDACTED = "[REDACTED]";

// Escapes a value for the inside of a double-quoted CSS attribute selector.
const cssString = (s) => String(s).replace(/["\\]/g, "\\$&");

// Text inputs that hold part of a credential: the owner's Soulseek username, and the Spotify
// redirect URL with its single-use code. Every type="password" input counts without being listed.
const CREDENTIAL_FIELD_IDS = new Set(["soulseek-username", "onboarding-soulseek-username", "spotify-redirect-url"]);

const IMPLICIT_ROLE_SELECTORS = {
  table: "table,[role='table']",
  row: "tr,[role='row']",
  button: "button,[role='button']",
  link: "a[href],[role='link']",
  combobox: "select,[role='combobox']",
  navigation: "nav,[role='navigation']",
  main: "main,[role='main']",
  complementary: "aside,[role='complementary']",
};

export function extractEnqueueEntries(cmd, args) {
  if (cmd !== "enqueue_search_result" && cmd !== "enqueue_peer_folder") {
    return null;
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return null;
  }
  const songId = typeof args.songId === "string" ? args.songId.trim() : "";
  const payload = args.payload;
  if (!songId || !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const username = typeof payload.username === "string" ? payload.username.trim() : "";
  if (!username) {
    return null;
  }

  if (cmd === "enqueue_search_result") {
    const filename = typeof payload.filename === "string" ? payload.filename : "";
    const size = Number(payload.size);
    if (!filename.trim() || !Number.isFinite(size) || size <= 0) {
      return null;
    }
    return [{ cmd, songId, username, filename, size }];
  }

  if (!Array.isArray(payload.files) || payload.files.length === 0) {
    return null;
  }
  const entries = [];
  for (const file of payload.files) {
    if (!file || typeof file !== "object") continue;
    const filename = typeof file.filename === "string" ? file.filename : "";
    const size = Number(file.size);
    if (!filename.trim() || !Number.isFinite(size) || size <= 0) continue;
    entries.push({ cmd, songId, username, filename, size });
  }
  return entries.length > 0 ? entries : null;
}

export function createPageOps(env = {}) {
  const doc = env.document ?? globalThis.document;
  const win = env.window ?? globalThis.window;
  const loc = env.location ?? win.location;
  const getStyle = env.getComputedStyle ?? ((el) => win.getComputedStyle(el));
  const EventCtor = env.Event ?? globalThis.Event;
  const InputCtor = env.HTMLInputElement ?? globalThis.HTMLInputElement;
  const TextAreaCtor = env.HTMLTextAreaElement ?? globalThis.HTMLTextAreaElement;
  const SelectCtor = env.HTMLSelectElement ?? globalThis.HTMLSelectElement;
  const ElementCtor = env.Element ?? globalThis.Element;
  const cssEscape =
    env.cssEscape ??
    ((s) =>
      globalThis.CSS && typeof globalThis.CSS.escape === "function"
        ? globalThis.CSS.escape(s)
        : String(s).replace(/([^a-zA-Z0-9_-])/g, "\\$1"));
  const nextFrame = env.nextFrame ?? (() => Promise.resolve());
  const rootMentionRe = env.ROOT_MENTION_RE ?? env.rootMentionRe;
  const checkControl = env.checkControlAllowed;
  const checkFill = env.checkFillAllowed;
  const checkSelect = env.checkSelectAllowed;

  const nameOf = (el) => squash(el.getAttribute("aria-label") || el.getAttribute("title") || "");
  const textOf = (el) => squash(el.innerText || el.textContent || "");

  function isFormField(el) {
    return el instanceof InputCtor || el instanceof TextAreaCtor || el instanceof SelectCtor;
  }

  function isCredentialField(el) {
    return el instanceof InputCtor && (el.type === "password" || CREDENTIAL_FIELD_IDS.has(el.id));
  }

  // css= fallback for a native radio or checkbox that has neither a label nor an id.
  function choiceSelector(el) {
    if (!(el instanceof InputCtor) || (el.type !== "radio" && el.type !== "checkbox")) return null;
    if (!el.name) return null;
    const value = el.getAttribute("value");
    const byValue = value === null ? "" : `[value="${cssString(value)}"]`;
    return `css=input[name="${cssString(el.name)}"]${byValue}`;
  }

  function visible(el) {
    if (!(el instanceof ElementCtor)) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  function labelTextExcludingField(lbl, fieldEl) {
    if (!lbl.contains(fieldEl)) {
      return textOf(lbl);
    }
    // In real browsers, childNodes lets us skip <select>/<option> text inside wrapping labels.
    if (lbl.childNodes && typeof lbl.childNodes[Symbol.iterator] === "function") {
      const chunks = [];
      for (const node of lbl.childNodes) {
        if (node === fieldEl) continue;
        if (node instanceof ElementCtor && isFormField(node)) continue;
        if (node instanceof ElementCtor && node.contains(fieldEl)) {
          chunks.push(labelTextExcludingField(node, fieldEl));
        } else {
          chunks.push(node.textContent || "");
        }
      }
      return squash(chunks.join(" "));
    }
    return textOf(lbl);
  }

  function associatedLabelText(el) {
    const labels = new Set();
    if (el.labels && typeof el.labels[Symbol.iterator] === "function") {
      for (const lbl of el.labels) labels.add(lbl);
    }
    if (el.id) {
      const explicit = doc.querySelectorAll(`label[for="${cssEscape(el.id)}"]`);
      for (const lbl of explicit) labels.add(lbl);
    }
    const wrapping = el.closest("label");
    if (wrapping) labels.add(wrapping);
    const parts = [];
    for (const lbl of labels) {
      const text = labelTextExcludingField(lbl, el);
      if (text) parts.push(text);
    }
    return squash(parts.join(" "));
  }

  function controlLabelOf(el) {
    const direct = nameOf(el);
    if (direct) return direct;
    if (isFormField(el)) {
      const assoc = associatedLabelText(el);
      if (assoc) return assoc;
      if (el instanceof InputCtor || el instanceof TextAreaCtor) {
        const placeholder = squash(el.getAttribute("placeholder") || "");
        if (placeholder) return placeholder;
      }
    }
    return "";
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    const label = controlLabelOf(el);
    const text = textOf(el).slice(0, 60);
    return `<${tag}${label ? ` label="${label}"` : ""}>${text}`;
  }

  function isInsideRootGroup(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < 2; depth += 1, node = node.parentElement) {
      if (/^(SECTION|MAIN|FORM|BODY|HTML)$/.test(node.tagName)) break;
      const fields = node.querySelectorAll("input,textarea,select");
      for (const field of fields) {
        const attrs = `${field.id || ""} ${field.name || ""} ${nameOf(field)}`;
        if (rootMentionRe.test(attrs)) return true;
      }
      for (const child of node.children) {
        if (child.tagName === "LABEL" && rootMentionRe.test(textOf(child))) return true;
      }
    }
    return false;
  }

  // The Settings row of the Open at login toggle, with its status text and the System Settings
  // button. The app marks it with data-testid.
  function isInsideLoginItemGroup(el) {
    for (let node = el; node; node = node.parentElement) {
      if (node.getAttribute("data-testid") === "open-at-login-setting") return true;
    }
    return false;
  }

  function assertControlAllowed(el) {
    const button = el.closest("button,a,[role=button],[role=link],[role=switch]") || el;
    const verdict = checkControl({
      buttonLabel: nameOf(button),
      buttonText: textOf(button),
      targetLabel: nameOf(el),
      targetText: textOf(el),
      associatedLabel: isFormField(button) ? associatedLabelText(button) : "",
      controlId: button.id || "",
      insideRootGroup: isInsideRootGroup(button),
      insideLoginItemGroup: isInsideLoginItemGroup(button) || isInsideLoginItemGroup(el),
    });
    if (!verdict.allowed) {
      throw new Error(`${verdict.reason}: ${describe(button)}`);
    }
  }

  function visibleDialogs() {
    return [...doc.querySelectorAll('[role="dialog"]')].filter(visible);
  }

  function dialogHeading(dialogEl) {
    const labelledBy = squash(dialogEl.getAttribute("aria-labelledby") || "");
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter(Boolean)
        .map(textOf)
        .filter(Boolean);
      if (parts.length > 0) return squash(parts.join(" "));
    }
    const headingEl = dialogEl.querySelector("h1, h2, h3, h4");
    if (headingEl && visible(headingEl)) {
      const text = textOf(headingEl);
      if (text) return text;
    }
    return squash(dialogEl.getAttribute("aria-label") || "");
  }

  function topLevelTables(container) {
    return [...container.querySelectorAll("table")].filter((table) => {
      if (!visible(table)) return false;
      let parent = table.parentElement;
      while (parent && parent !== container) {
        if (parent.tagName === "TABLE") return false;
        parent = parent.parentElement;
      }
      return true;
    });
  }

  function directTableHeaders(table) {
    return [...table.querySelectorAll("thead th")]
      .filter((th) => visible(th) && th.closest("table") === table)
      .map(textOf);
  }

  function isExpansionRow(tr) {
    const cells = [...tr.children].filter(visible);
    if (cells.length !== 1) return false;
    const span = Number(cells[0].getAttribute("colspan") || cells[0].colSpan || 1);
    return Number.isFinite(span) && span > 1;
  }

  function directTableBodyRows(table) {
    // The parent check matters for a nested table: the outer <tbody> is an ancestor of its
    // header row too, so "tbody tr" alone would count the header as a body row.
    return [...table.querySelectorAll("tbody tr")].filter(
      (tr) =>
        visible(tr) &&
        tr.parentElement.tagName === "TBODY" &&
        tr.closest("table") === table &&
        !isExpansionRow(tr)
    );
  }

  const cellTexts = (tr) => [...tr.children].filter(visible).map(textOf);

  // What the full-width row right under a row shows: a nested table (a Discogs tracklist), or
  // its loading, error, or empty text. null when the row is not expanded.
  function expansionOf(tr) {
    const siblings = [...tr.parentElement.children];
    const next = siblings[siblings.indexOf(tr) + 1];
    if (!next || !visible(next) || !isExpansionRow(next)) return null;
    const [nested] = topLevelTables(next);
    if (!nested) return { message: textOf(next) };
    return {
      headers: directTableHeaders(nested),
      rows: directTableBodyRows(nested).map((row, index) => ({ index, cells: cellTexts(row) })),
    };
  }

  function sectionHeadingText(sectionEl) {
    const headings = [...sectionEl.querySelectorAll("h2, h3, h4")].filter(
      (h) => visible(h) && h.closest("section") === sectionEl
    );
    return headings.length > 0 ? textOf(headings[0]) : "";
  }

  function collectGroupedSections(main) {
    const sections = [...main.querySelectorAll("section")].filter(visible);
    const groups = [];
    for (const section of sections) {
      const tables = topLevelTables(section);
      if (tables.length === 0) continue;
      const heading = sectionHeadingText(section) || nameOf(section);
      if (!heading) continue;
      const table = tables[0];
      groups.push({
        section,
        heading,
        table,
        headers: directTableHeaders(table),
        trs: directTableBodyRows(table),
      });
    }
    return groups;
  }

  function collectListenStreamRows(main) {
    const overlay = [...main.querySelectorAll("button[aria-label]")].filter((b) => {
      if (!visible(b)) return false;
      const l = nameOf(b);
      return /^(Play|Pause) /.test(l) && !/ next$/.test(l);
    });
    const count = (node) => overlay.filter((b) => node.contains(b)).length;
    return overlay.map((btn, index) => {
      let row = btn;
      while (row.parentElement && row.parentElement !== main && count(row.parentElement) === 1) {
        row = row.parentElement;
      }
      return { index, btn, row, playing: nameOf(btn).startsWith("Pause "), text: textOf(row) };
    });
  }

  // Downloads shows two tables: slskd transfers, then a Needs Attention <section>.
  function collectDownloadsGroups(main) {
    return topLevelTables(main).map((table) => {
      const section = table.closest("section");
      const attention = section && /^needs attention/i.test(sectionHeadingText(section));
      return {
        group: attention ? "needs-attention" : "transfers",
        headers: directTableHeaders(table),
        trs: directTableBodyRows(table),
      };
    });
  }

  // A header can carry a sort arrow ("STATUS ↑"), and CSS uppercase reaches innerText.
  function cellUnder(headers, cells, name) {
    const at = headers.findIndex((h) => h.toLowerCase().startsWith(name));
    return at >= 0 ? (cells[at] ?? null) : null;
  }

  function songIdOf(tr) {
    for (const link of tr.querySelectorAll("a")) {
      const match = /^\/search\/([^/?#]+)/.exec(link.getAttribute("href") || "");
      if (match) return decodeURIComponent(match[1]);
    }
    return null;
  }

  function downloadsRows(main) {
    const notice = main && [...main.querySelectorAll('[role="status"]')].find(visible);
    const groups = main ? collectDownloadsGroups(main) : [];
    let index = 0;
    return {
      view: "downloads",
      notice: notice ? textOf(notice) : null,
      groups: groups.map(({ group, headers }) => ({ group, headers })),
      rows: groups.flatMap(({ group, headers, trs }) =>
        trs.map((tr) => {
          const cells = cellTexts(tr);
          const row = {
            index,
            group,
            status: cellUnder(headers, cells, "status"),
            songId: songIdOf(tr),
            cells,
            actions: collectRowActions(tr, index),
          };
          index += 1;
          return row;
        })
      ),
    };
  }

  function leafWithText(root, tag, pattern) {
    return [...root.querySelectorAll(tag)].find((n) => visible(n) && pattern.test(textOf(n)));
  }

  // The <p> lines of the Activity card headed by `label`.
  function activityCard(main, label) {
    const heading = leafWithText(main, "span", new RegExp(`^${label}$`, "i"));
    const card = heading?.parentElement?.parentElement;
    return card ? [...card.querySelectorAll("p")].filter(visible).map(textOf) : [];
  }

  function activityRows(main) {
    const title = main && leafWithText(main, "span", /^pipeline (running|idle)$/i);
    const titleRow = title?.parentElement;
    const badge = titleRow && [...titleRow.children][[...titleRow.children].indexOf(title) + 1];
    const detail = titleRow?.parentElement?.querySelector("p");
    const [table] = main ? topLevelTables(main) : [];
    const headers = table ? directTableHeaders(table) : [];
    return {
      view: "activity",
      current: {
        state: title ? textOf(title) : null,
        badge: badge ? textOf(badge) : null,
        detail: detail ? textOf(detail) : null,
      },
      nextRun: main ? (activityCard(main, "next run")[0] ?? null) : null,
      dailySchedule: main ? (activityCard(main, "daily schedule")[0] ?? null) : null,
      lastRun: main ? (activityCard(main, "last run")[1] ?? null) : null,
      errors: main ? [...main.querySelectorAll('[role="alert"]')].filter(visible).map(textOf) : [],
      headers,
      rows: table
        ? directTableBodyRows(table).map((tr, index) => {
            const cells = cellTexts(tr);
            return {
              index,
              run: cellUnder(headers, cells, "run"),
              status: cellUnder(headers, cells, "status"),
              cells,
              actions: collectRowActions(tr, index),
            };
          })
        : [],
    };
  }

  function collectActiveTableContext(roots) {
    const isDocumentRoot =
      roots.length === 1 && (roots[0] === doc.documentElement || roots[0] === doc.body);

    if (!isDocumentRoot) {
      const rows = [];
      for (const root of roots) {
        for (const table of topLevelTables(root)) {
          for (const tr of directTableBodyRows(table)) {
            if (!rows.includes(tr)) rows.push(tr);
          }
        }
      }
      return { mode: rows.length > 0 ? "scoped-table" : "none", allRows: rows };
    }

    const dialogs = visibleDialogs();
    for (let i = dialogs.length - 1; i >= 0; i -= 1) {
      const dialog = dialogs[i];
      const tables = topLevelTables(dialog);
      if (tables.length > 0) {
        const table = tables[0];
        const trs = directTableBodyRows(table);
        return {
          mode: "dialog-table",
          dialog,
          heading: dialogHeading(dialog),
          table,
          headers: directTableHeaders(table),
          allRows: trs,
        };
      }
    }

    const main = doc.querySelector("main");
    if (!main) {
      return { mode: "none", allRows: [] };
    }

    if (main.querySelector('[aria-label="Playlist view mode"]')) {
      const table = main.querySelector("table");
      if (table && visible(table)) {
        return {
          mode: "listen-table",
          table,
          headers: directTableHeaders(table),
          allRows: directTableBodyRows(table),
        };
      }
      const streamRows = collectListenStreamRows(main);
      return {
        mode: "listen-stream",
        streamRows,
        allRows: streamRows.map((r) => r.row),
      };
    }

    if (loc.pathname === "/downloads") {
      return { mode: "downloads", allRows: collectDownloadsGroups(main).flatMap((g) => g.trs) };
    }

    const groups = collectGroupedSections(main);
    if (groups.length > 0) {
      return {
        mode: "grouped-table",
        groups,
        allRows: groups.flatMap((g) => g.trs),
      };
    }

    const tables = topLevelTables(main);
    if (tables.length > 0) {
      const table = tables[0];
      return {
        mode: "table",
        table,
        headers: directTableHeaders(table),
        allRows: directTableBodyRows(table),
      };
    }

    return { mode: "none", allRows: [] };
  }

  function matchStep(step, roots) {
    const eq = step.indexOf("=");
    if (eq < 0) throw new Error(`bad locator step "${step}" (expected kind=value)`);
    let kind = step.slice(0, eq);
    const value = step.slice(eq + 1);
    if (kind === "nth") {
      const n = Number(value);
      return Number.isInteger(n) && n >= 0 && roots[n] ? [roots[n]] : [];
    }
    const contains = kind.endsWith("~");
    if (contains) kind = kind.slice(0, -1);
    const want = value.toLowerCase();
    const test = (s) => (contains ? s.toLowerCase().includes(want) : s.toLowerCase() === want);

    if (kind === "row") {
      const ctx = collectActiveTableContext(roots);
      const allRows = ctx.allRows || [];
      if (!contains && /^\d+$/.test(value.trim())) {
        const idx = Number(value.trim());
        return allRows[idx] ? [allRows[idx]] : [];
      }
      return allRows.filter((rowEl) => test(textOf(rowEl)));
    }

    const out = [];
    for (const root of roots) {
      let found;
      if (kind === "css") {
        found = [...root.querySelectorAll(value)];
      } else if (kind === "label") {
        found = [...root.querySelectorAll("[aria-label],[title],input,textarea,select")].filter((el) =>
          test(controlLabelOf(el))
        );
        if (
          found.length === 0 &&
          root !== doc.documentElement &&
          root !== doc.body &&
          visible(root) &&
          (root.hasAttribute("aria-label") || root.hasAttribute("title") || isFormField(root)) &&
          test(controlLabelOf(root))
        ) {
          found = [root];
        }
      } else if (kind === "role") {
        const implicitSel = !contains ? IMPLICIT_ROLE_SELECTORS[want] : null;
        if (implicitSel) {
          found = [...root.querySelectorAll(implicitSel)];
        } else {
          found = [...root.querySelectorAll("[role]")].filter((el) =>
            test(squash(el.getAttribute("role") || ""))
          );
        }
      } else if (kind === "section") {
        found = [...root.querySelectorAll("section")].filter((sec) => {
          if (!visible(sec)) return false;
          const heading = sectionHeadingText(sec);
          const aria = nameOf(sec);
          return (heading && test(heading)) || (aria && test(aria));
        });
      } else if (kind === "text") {
        // Deepest elements whose own visible text matches, so a page wrapper never wins.
        const all = [...root.querySelectorAll("*")].filter(
          (el) => !/^(SCRIPT|STYLE|HEAD|HTML|BODY)$/.test(el.tagName) && visible(el) && test(textOf(el))
        );
        found = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
        if (
          found.length === 0 &&
          root !== doc.documentElement &&
          root !== doc.body &&
          !/^(SCRIPT|STYLE|HEAD|HTML|BODY)$/.test(root.tagName) &&
          visible(root) &&
          test(textOf(root))
        ) {
          found = [root];
        }
      } else {
        throw new Error(`unknown locator kind "${kind}"`);
      }
      for (const el of found) if (!out.includes(el)) out.push(el);
    }
    return out.filter(visible);
  }

  function locateAll(locator) {
    let current = [doc.documentElement];
    for (const step of locator.split(" >> ").map((s) => s.trim())) {
      current = matchStep(step, current);
    }
    return current;
  }

  function locateOne(locator) {
    const all = locateAll(locator);
    if (all.length === 1) return all[0];
    if (all.length === 0) throw new Error(`no visible element matches ${locator}`);
    const sample = all.slice(0, 8).map(describe).join(" | ");
    throw new Error(
      `${all.length} elements match ${locator}; add " >> nth=N" or narrow it. First: ${sample}`
    );
  }

  function collectRowActions(tr, rowIndex, prefix = "") {
    const controls = [...tr.querySelectorAll("a,button,[role=button],[role=link]")].filter(visible);
    const textCounts = new Map();
    for (const ctrl of controls) {
      const t = textOf(ctrl);
      if (t) textCounts.set(t.toLowerCase(), (textCounts.get(t.toLowerCase()) || 0) + 1);
    }

    return controls.map((ctrl) => {
      const text = textOf(ctrl).slice(0, 80);
      const label = controlLabelOf(ctrl);
      let leaf = null;
      if (text && textCounts.get(text.toLowerCase()) === 1) {
        leaf = `text=${text}`;
      } else if (label) {
        leaf = `label=${label}`;
      } else if (text) {
        leaf = `text=${text}`;
      }
      let locator = leaf ? `${prefix}row=${rowIndex} >> ${leaf}` : null;
      if (locator && locateAll(locator).length > 1) {
        const tag = ctrl.tagName.toLowerCase();
        const roleHint =
          ctrl.getAttribute("role") ||
          (tag === "a" && ctrl.hasAttribute("href") ? "link" : tag === "button" ? "button" : null);
        if (roleHint) {
          const roleScoped = `${prefix}row=${rowIndex} >> role=${roleHint} >> ${leaf}`;
          if (locateAll(roleScoped).length === 1) locator = roleScoped;
        }
      }
      const action = {
        tag: ctrl.tagName.toLowerCase(),
        text,
        locator,
      };
      if (ctrl.disabled) action.disabled = true;
      return action;
    });
  }

  function rows() {
    const ctx = collectActiveTableContext([doc.documentElement]);

    // Both pages keep their summary when they have no table, so they are read by route.
    if (ctx.mode !== "dialog-table") {
      if (loc.pathname === "/downloads") return downloadsRows(doc.querySelector("main"));
      if (loc.pathname === "/activity") return activityRows(doc.querySelector("main"));
    }

    if (ctx.mode === "listen-table") {
      return {
        view: "table",
        headers: ctx.headers,
        rows: ctx.allRows.map((tr, index) => ({
          index,
          cells: [...tr.children].filter(visible).map(textOf),
        })),
      };
    }

    if (ctx.mode === "listen-stream") {
      return {
        view: ctx.streamRows.length ? "stream" : "none",
        rows: ctx.streamRows.map(({ index, playing, text }) => ({ index, playing, text })),
      };
    }

    if (ctx.mode === "dialog-table") {
      return {
        view: "dialog-table",
        dialog: ctx.heading,
        headers: ctx.headers,
        rows: ctx.allRows.map((tr, index) => ({
          index,
          cells: [...tr.children].filter(visible).map(textOf),
          actions: collectRowActions(tr, index, "role=dialog >> "),
        })),
      };
    }

    if (ctx.mode === "grouped-table") {
      let globalIndex = 0;
      const flatRows = [];
      const groups = ctx.groups.map((g) => {
        const groupRows = g.trs.map((tr, groupIndex) => {
          const index = globalIndex;
          globalIndex += 1;
          const cells = [...tr.children].filter(visible).map(textOf);
          const actions = collectRowActions(tr, index);
          flatRows.push({ index, group: g.heading, groupIndex, cells, actions });
          return { index, groupIndex, cells, actions };
        });
        return {
          heading: g.heading,
          headers: g.headers,
          rows: groupRows,
        };
      });
      return {
        view: "grouped-table",
        groups,
        headers: groups[0]?.headers || [],
        rows: flatRows,
      };
    }

    if (ctx.mode === "table") {
      return {
        view: "table",
        headers: ctx.headers,
        rows: ctx.allRows.map((tr, index) => {
          const row = { index, cells: cellTexts(tr), actions: collectRowActions(tr, index) };
          const expansion = expansionOf(tr);
          return expansion ? { ...row, expansion } : row;
        }),
      };
    }

    return {
      view: "none",
      rows: [],
      note: "no playlist or table open (route " + loc.pathname + ")",
    };
  }

  function collectToasts() {
    const out = [];
    const seen = new Set();
    const pushToastText = (text) => {
      const cleaned = squash(text);
      if (cleaned && !seen.has(cleaned)) {
        seen.add(cleaned);
        out.push(cleaned);
      }
    };

    const liveContainers = [...doc.querySelectorAll("[aria-live]")].filter(
      (container) => visible(container) && !container.closest("main")
    );
    for (const container of liveContainers) {
      const items = [...container.children].filter(visible);
      if (items.length > 0) {
        for (const item of items) {
          pushToastText(textOf(item));
        }
      } else {
        pushToastText(textOf(container));
      }
    }

    const dismissBtns = [...doc.querySelectorAll('button[aria-label="Dismiss notification"]')].filter(
      (btn) => visible(btn) && !btn.closest("main")
    );
    for (const btn of dismissBtns) {
      if (btn.parentElement) {
        pushToastText(textOf(btn.parentElement));
      }
    }

    return out;
  }

  function dock() {
    return doc.querySelector('footer[aria-label="Media Player Dock"]');
  }

  function read() {
    const main = doc.querySelector("main");
    const playlists = [
      ...doc.querySelectorAll('aside a[href^="/listen/"], nav a[href^="/listen/"]'),
    ].map((a) => ({
      name: textOf(a),
      href: a.getAttribute("href"),
      active: a.getAttribute("aria-current") === "page",
    }));

    const dialogs = visibleDialogs();
    const topDialog = dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;

    return {
      route: loc.pathname,
      visibility: doc.visibilityState,
      heading: textOf(doc.querySelector("main h1") || doc.createElement("i")),
      sidebarPlaylists: playlists,
      main: textOf(main || doc.body).slice(0, 4000),
      dock: textOf(dock() || doc.createElement("i")),
      dialog: topDialog
        ? {
            heading: dialogHeading(topDialog),
            text: textOf(topDialog).slice(0, 4000),
          }
        : null,
      toasts: collectToasts(),
    };
  }

  function outline() {
    const els = [
      ...doc.querySelectorAll(
        "a,button,input,select,textarea,[role=button],[role=switch],[role=tab],[role=group]"
      ),
    ].filter(visible);

    const activeCtx = collectActiveTableContext([doc.documentElement]);
    const activeRowMap = new Map();
    if (activeCtx.allRows) {
      activeCtx.allRows.forEach((tr, idx) => activeRowMap.set(tr, idx));
    }

    return els.map((el) => {
      const label = controlLabelOf(el);
      const text = textOf(el);
      let locator = null;
      if (label) {
        locator = `label=${label}`;
      } else if (isFormField(el) && el.id) {
        locator = `css=#${cssEscape(el.id)}`;
      } else if (choiceSelector(el)) {
        locator = choiceSelector(el);
      } else if (text) {
        locator = text.length > 80 ? `text~=${text.slice(0, 80)}` : `text=${text}`;
      }

      if (locator) {
        const matches = locateAll(locator);
        if (matches.length > 1) {
          const dialog = el.closest('[role="dialog"]');
          const tr = el.closest("tr");
          const rowIdx = tr && activeRowMap.has(tr) ? activeRowMap.get(tr) : null;
          let resolved = null;
          if (dialog && rowIdx !== null && activeCtx.mode === "dialog-table") {
            const scoped = `role=dialog >> row=${rowIdx} >> ${locator}`;
            if (locateAll(scoped).length === 1) resolved = scoped;
          } else if (dialog) {
            const scoped = `role=dialog >> ${locator}`;
            if (locateAll(scoped).length === 1) resolved = scoped;
          } else if (rowIdx !== null) {
            const scoped = `row=${rowIdx} >> ${locator}`;
            if (locateAll(scoped).length === 1) resolved = scoped;
          }
          if (!resolved) {
            const tag = el.tagName.toLowerCase();
            const roleHint =
              el.getAttribute("role") ||
              (tag === "a" && el.hasAttribute("href") ? "link" : tag === "button" ? "button" : null);
            if (roleHint) {
              const scoped = `role=${roleHint} >> ${locator}`;
              const scopedMatches = locateAll(scoped);
              if (
                scopedMatches.length === 1 &&
                (scopedMatches[0] === el || el.contains(scopedMatches[0]))
              ) {
                resolved = scoped;
              }
            }
          }
          if (!resolved) {
            const idx = matches.findIndex((m) => m === el || el.contains(m));
            if (idx >= 0) {
              resolved = `${locator} >> nth=${idx}`;
            }
          }
          if (resolved) locator = resolved;
        }
      }

      let checked;
      if (el.hasAttribute("aria-checked")) {
        checked = el.getAttribute("aria-checked") === "true";
      } else if (el instanceof InputCtor && (el.type === "checkbox" || el.type === "radio")) {
        checked = Boolean(el.checked);
      }

      let value;
      if (isFormField(el)) {
        value = isCredentialField(el) ? REDACTED : el.value;
      }

      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role") || undefined,
        checked,
        value,
        locator,
        text: text.slice(0, 80),
      };
    });
  }

  async function fill(locator, value) {
    const el = locateOne(locator);
    if (!(el instanceof InputCtor || el instanceof TextAreaCtor)) {
      throw new Error(`${describe(el)} is not a text field`);
    }
    const verdict = checkFill({
      readOnly: Boolean(el.readOnly),
      disabled: Boolean(el.disabled),
      id: el.id || "",
      name: el.name || "",
      label: nameOf(el),
      placeholder: el.placeholder || "",
      associatedLabel: associatedLabelText(el),
      insideRootGroup: isInsideRootGroup(el),
    });
    if (!verdict.allowed) {
      throw new Error(`${verdict.reason}: ${describe(el)}`);
    }
    el.focus();
    // React tracks the native value setter, so set through it and then fire input.
    const proto = el instanceof InputCtor ? InputCtor.prototype : TextAreaCtor.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new EventCtor("input", { bubbles: true }));
    await nextFrame();
    const redacted = isCredentialField(el);
    return { filled: describe(el), value: redacted ? REDACTED : el.value, redacted };
  }

  async function select(locator, rawValue) {
    const el = locateOne(locator);
    if (!(el instanceof SelectCtor)) {
      throw new Error(`${describe(el)} is not a select dropdown`);
    }
    const verdict = checkSelect({
      disabled: Boolean(el.disabled),
      id: el.id || "",
      name: el.name || "",
      label: nameOf(el),
      associatedLabel: associatedLabelText(el),
      insideRootGroup: isInsideRootGroup(el),
    });
    if (!verdict.allowed) {
      throw new Error(`${verdict.reason}: ${describe(el)}`);
    }

    const target = String(rawValue ?? "");
    const targetSquashed = squash(target);
    const options = [...el.options];

    let matched = options.find((opt) => opt.value === target);
    if (!matched && targetSquashed) {
      matched = options.find((opt) => textOf(opt) === targetSquashed);
    }
    if (!matched && target) {
      const lower = target.toLowerCase();
      matched = options.find((opt) => opt.value.toLowerCase() === lower);
    }
    if (!matched && targetSquashed) {
      const lower = targetSquashed.toLowerCase();
      matched = options.find((opt) => textOf(opt).toLowerCase() === lower);
    }

    if (!matched) {
      const available = options
        .map((opt) => `"${opt.value}" (${textOf(opt)})`)
        .join(", ");
      throw new Error(
        `option "${target}" not found in ${describe(el)}. Available: ${available || "(none)"}`
      );
    }
    if (matched.disabled) {
      throw new Error(`refused: option "${matched.value}" (${textOf(matched)}) is disabled`);
    }

    el.focus();
    Object.getOwnPropertyDescriptor(SelectCtor.prototype, "value").set.call(el, matched.value);
    el.dispatchEvent(new EventCtor("input", { bubbles: true }));
    el.dispatchEvent(new EventCtor("change", { bubbles: true }));
    await nextFrame();
    return { selected: describe(el), value: el.value, label: textOf(matched) };
  }

  return {
    squash,
    nameOf,
    textOf,
    visible,
    associatedLabelText,
    controlLabelOf,
    describe,
    isInsideRootGroup,
    assertControlAllowed,
    locateAll,
    locateOne,
    read,
    outline,
    rows,
    fill,
    select,
  };
}

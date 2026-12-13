// Safe loopback client for inspecting and cancelling downloads on the running verify session's
// supervised slskd helper. Refuses every host except 127.0.0.1, refuses slskd's default web port 5030,
// binds slskd.yml and slskd.pid to the running test app's get_engine_status, reads slskd_api_key
// strictly in-process from mode-0600 secrets.json without printing or logging it, and refuses to
// cancel any transfer that was not enqueued during the active verification run.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_SLSKD_WEB_PORT = 5030;
export const DEFAULT_SOULSEEK_LISTEN_PORT = 50300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertRegularNonSymlink(filePath, label, { requireDir = false, requireMode0600 = false } = {}) {
  let lstat;
  try {
    lstat = fs.lstatSync(filePath);
  } catch (err) {
    throw new Error(`refused: missing or unreadable ${label} at "${filePath}" (${err.code || err.message})`);
  }
  if (lstat.isSymbolicLink()) {
    throw new Error(`refused: ${label} at "${filePath}" must not be a symlink`);
  }
  if (requireDir) {
    if (!lstat.isDirectory()) {
      throw new Error(`refused: ${label} at "${filePath}" is not a directory`);
    }
    return lstat;
  }
  if (!lstat.isFile()) {
    throw new Error(`refused: ${label} at "${filePath}" is not a regular file`);
  }
  if (requireMode0600 && process.platform !== "win32") {
    const perm = lstat.mode & 0o777;
    if ((perm & 0o077) !== 0) {
      throw new Error(
        `refused: ${label} at "${filePath}" has unsafe permissions 0${perm.toString(8)} (expected 0600)`
      );
    }
  }
  return lstat;
}

export function redactSecret(text, secret) {
  const s = String(text ?? "");
  if (!secret || typeof secret !== "string") return s;
  return s.split(secret).join("[REDACTED]");
}

export function encodeSlskdPathSegment(value) {
  return encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildSlskdUrl(host, port, routePath) {
  if (host !== "127.0.0.1") {
    throw new Error(`refused: slskd loopback client only permits host 127.0.0.1 (got ${JSON.stringify(host)})`);
  }
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`refused: invalid slskd loopback port ${JSON.stringify(port)}`);
  }
  if (port === DEFAULT_SLSKD_WEB_PORT) {
    throw new Error(
      `refused: port ${DEFAULT_SLSKD_WEB_PORT} is slskd's default web port, used by a standalone slskd, and is forbidden`
    );
  }
  if (
    typeof routePath !== "string" ||
    !routePath.startsWith("/api/v0/") ||
    /[\s\r\n\0]/.test(routePath) ||
    routePath.split(/[/?]/).includes("..")
  ) {
    throw new Error(`refused: slskd API route path must start with /api/v0/ (got "${routePath}")`);
  }
  const url = new URL(`http://127.0.0.1:${port}${routePath}`);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    Number(url.port) !== port ||
    Number(url.port) === DEFAULT_SLSKD_WEB_PORT
  ) {
    throw new Error("refused: constructed slskd URL failed loopback host/port invariant");
  }
  return url;
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseSlskdYaml(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("refused: slskd.yml is empty");
  }
  let topSection = null;
  let subSection = null;
  let ipAddress = null;
  let webPort = null;
  let listenPort = null;

  for (const rawLine of raw.split(/\r?\n/)) {
    const withoutComment = rawLine.replace(/\s+#.*$/, "");
    if (!withoutComment.trim()) continue;

    const topMatch = withoutComment.match(/^([A-Za-z0-9_]+):\s*(.*)$/);
    if (topMatch) {
      topSection = topMatch[1];
      subSection = null;
      continue;
    }

    const level2Match = withoutComment.match(/^  ([A-Za-z0-9_]+):\s*(.*)$/);
    if (level2Match) {
      const key = level2Match[1];
      const val = level2Match[2].trim();
      if (!val) {
        subSection = key;
        continue;
      }
      subSection = null;
      if (topSection === "web" && key === "ip_address") {
        ipAddress = unquoteYamlScalar(val);
      } else if (topSection === "web" && key === "port") {
        const parsed = Number(unquoteYamlScalar(val));
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
          throw new Error(`refused: invalid web.port in slskd.yml: ${val}`);
        }
        webPort = parsed;
      } else if (topSection === "soulseek" && key === "listen_port") {
        const parsed = Number(unquoteYamlScalar(val));
        if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
          throw new Error(`refused: invalid soulseek.listen_port in slskd.yml: ${val}`);
        }
        listenPort = parsed;
      }
      continue;
    }

    // Deeper nested keys (such as web.https.disabled) do not alter top-level fields.
    if (/^    /.test(withoutComment) && subSection !== null) {
      continue;
    }
  }

  if (ipAddress !== "127.0.0.1") {
    throw new Error(
      `refused: slskd.yml web.ip_address must be "127.0.0.1" (got ${JSON.stringify(ipAddress)})`
    );
  }
  if (webPort === null) {
    throw new Error("refused: slskd.yml is missing web.port");
  }
  if (webPort === DEFAULT_SLSKD_WEB_PORT) {
    throw new Error(`refused: slskd.yml web.port ${DEFAULT_SLSKD_WEB_PORT} is forbidden (slskd default web port)`);
  }
  if (listenPort === null) {
    throw new Error("refused: slskd.yml is missing soulseek.listen_port");
  }
  if (webPort === listenPort) {
    throw new Error(`refused: slskd.yml web.port (${webPort}) collides with soulseek.listen_port`);
  }

  return { ipAddress, webPort, listenPort };
}

export function defaultVerifyDir() {
  const tmp = (process.env.TMPDIR || "/tmp").replace(/\/$/, "");
  return process.env.SOULSYNC_VERIFY_DIR || `${tmp}/soulsync-verify`;
}

export function readSessionState(verifyDir = defaultVerifyDir()) {
  const statePath = path.join(verifyDir, "state.env");
  let raw;
  try {
    raw = fs.readFileSync(statePath, "utf8");
  } catch {
    throw new Error(`no running verify session in ${verifyDir} (missing state.env). Run up.sh first.`);
  }
  const state = Object.fromEntries(
    raw
      .split("\n")
      .filter((line) => line.includes("="))
      .map((line) => {
        const i = line.indexOf("=");
        const val = line
          .slice(i + 1)
          .replace(/^'|'$/g, "")
          .replace(/'\\''/g, "'");
        return [line.slice(0, i), val];
      })
  );
  return state;
}

export async function queryRunningEngineStatus(ctlPort, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const port = Number(ctlPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`refused: invalid verify control port ${JSON.stringify(ctlPort)}`);
  }
  const url = `http://127.0.0.1:${port}/cmd`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      op: "eval",
      args: { js: 'return await window.__TAURI_INTERNALS__.invoke("get_engine_status")' },
    }),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`verify control API returned HTTP ${res.status} while reading engine status`);
  }
  const body = await res.json();
  if (!body || body.ok !== true || !body.result || typeof body.result !== "object") {
    throw new Error(
      `failed to read get_engine_status from running test app: ${body?.error || "unexpected reply"}`
    );
  }
  return body.result;
}

function readSlskdPidRecord(slskdDir) {
  const pidPath = path.join(slskdDir, "slskd.pid");
  assertRegularNonSymlink(pidPath, "slskd.pid");
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(pidPath, "utf8"));
  } catch (err) {
    throw new Error(`refused: corrupt slskd.pid at "${pidPath}": ${err.message}`);
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.version !== 1 ||
    !Number.isInteger(parsed.pid) ||
    parsed.pid <= 0 ||
    typeof parsed.executable_path !== "string" ||
    !parsed.executable_path.trim()
  ) {
    throw new Error(`refused: invalid slskd.pid record at "${pidPath}"`);
  }
  return parsed;
}

export function verifyPortOwnerWithLsof(webPort, pidRecord) {
  let raw;
  try {
    raw = execFileSync("lsof", ["-nP", "-t", `-iTCP:${webPort}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return false;
  }
  const pids = [
    ...new Set(
      raw
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((p) => Number.isInteger(p) && p > 0)
    ),
  ];
  return pids.length > 0 && pids.every((p) => p === pidRecord.pid);
}

function validateSlskdApiKey(raw) {
  if (typeof raw !== "string" || raw.length < 16 || raw.length > 255) {
    throw new Error("refused: slskd_api_key in secrets.json is missing or has invalid length");
  }
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x21 || code > 0x7e) {
      throw new Error("refused: slskd_api_key in secrets.json contains invalid characters");
    }
  }
  if (raw.includes(";")) {
    throw new Error("refused: slskd_api_key in secrets.json contains ';'");
  }
  const prefix = raw.slice(0, 5).toLowerCase();
  if (prefix === "role=" || prefix === "cidr=") {
    throw new Error("refused: slskd_api_key in secrets.json must not start with role= or cidr=");
  }
  return raw;
}

function readSlskdApiKey(dataDir) {
  const secretsPath = path.join(dataDir, "secrets.json");
  assertRegularNonSymlink(secretsPath, "secrets.json", { requireMode0600: true });
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
  } catch {
    throw new Error(`refused: secrets.json at "${secretsPath}" is not valid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`refused: secrets.json at "${secretsPath}" root must be a JSON object`);
  }
  return validateSlskdApiKey(parsed.slskd_api_key);
}

export async function resolveSupervisedSlskdTarget({
  verifyDir = defaultVerifyDir(),
  state = null,
  fetchEngineStatus = queryRunningEngineStatus,
  verifyPortOwner = verifyPortOwnerWithLsof,
} = {}) {
  const session = state ?? readSessionState(verifyDir);
  const ctlPort = Number(session.CTL_PORT);
  if (!Number.isInteger(ctlPort) || ctlPort < 1 || ctlPort > 65535) {
    throw new Error("refused: active session state.env is missing a valid CTL_PORT");
  }
  const testDataMode = session.TEST_DATA_MODE === "1";
  const rawDataDir = testDataMode
    ? session.DATA_DIR
    : path.join(verifyDir, "home", "Library", "Application Support", "com.soulsync.desktop");
  if (!rawDataDir || !path.isAbsolute(rawDataDir)) {
    throw new Error("refused: active verify session has no valid data folder");
  }
  const dataDir = fs.realpathSync.native(rawDataDir);
  const evidenceDir = session.EVIDENCE_DIR ? fs.realpathSync.native(session.EVIDENCE_DIR) : "";
  if (!evidenceDir) {
    throw new Error("refused: active session state.env is missing EVIDENCE_DIR");
  }

  const engineStatus = await fetchEngineStatus(ctlPort);
  if (!engineStatus || engineStatus.built_in_engine !== true) {
    throw new Error("refused: running test app reports built_in_engine is off");
  }
  const slskdState = engineStatus.slskd;
  if (!slskdState || slskdState.state !== "logged_in") {
    throw new Error(
      `refused: running test app engine status slskd state is "${slskdState?.state ?? "unknown"}" (requires "logged_in")`
    );
  }
  const engineListenPort = Number(slskdState.listen_port);
  if (!Number.isInteger(engineListenPort) || engineListenPort < 1024 || engineListenPort > 65535) {
    throw new Error(
      `refused: running test app engine status reported invalid listen_port ${JSON.stringify(slskdState.listen_port)}`
    );
  }
  if (testDataMode && engineListenPort === DEFAULT_SOULSEEK_LISTEN_PORT) {
    throw new Error(
      `refused: test-data mode engine status reported forbidden default listen_port ${DEFAULT_SOULSEEK_LISTEN_PORT}`
    );
  }
  const engineWebPort =
    slskdState.web_port !== undefined && slskdState.web_port !== null
      ? Number(slskdState.web_port)
      : undefined;
  if (engineWebPort !== undefined) {
    if (
      !Number.isInteger(engineWebPort) ||
      engineWebPort < 1 ||
      engineWebPort > 65535 ||
      engineWebPort === DEFAULT_SLSKD_WEB_PORT
    ) {
      throw new Error(`refused: invalid web_port ${JSON.stringify(slskdState.web_port)} in engine status`);
    }
  }

  const slskdDir = path.join(dataDir, "slskd");
  assertRegularNonSymlink(slskdDir, "slskd directory", { requireDir: true });
  const ymlPath = path.join(slskdDir, "slskd.yml");
  assertRegularNonSymlink(ymlPath, "slskd.yml");
  const yml = parseSlskdYaml(fs.readFileSync(ymlPath, "utf8"));

  if (yml.listenPort !== engineListenPort) {
    throw new Error(
      `refused: slskd.yml soulseek.listen_port (${yml.listenPort}) mismatch with running test app engine status listen_port (${engineListenPort})`
    );
  }
  if (engineWebPort !== undefined && yml.webPort !== engineWebPort) {
    throw new Error(
      `refused: slskd.yml web.port (${yml.webPort}) mismatch with running test app engine status web_port (${engineWebPort})`
    );
  }

  const pidRecord = readSlskdPidRecord(slskdDir);
  if (!verifyPortOwner(yml.webPort, pidRecord)) {
    throw new Error(
      `refused: slskd.pid (${pidRecord.pid}) does not own listening TCP port 127.0.0.1:${yml.webPort}`
    );
  }

  const apiKey = readSlskdApiKey(dataDir);
  buildSlskdUrl(yml.ipAddress, yml.webPort, "/api/v0/transfers/downloads");

  return {
    host: "127.0.0.1",
    webPort: yml.webPort,
    listenPort: engineListenPort,
    pid: pidRecord.pid,
    dataDir,
    evidenceDir,
    getApiKey() {
      return apiKey;
    },
  };
}

function readJsonlFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && err.code === "ENOENT") return [];
    throw err;
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") out.push(parsed);
    } catch {
      // Ignore partial trailing line.
    }
  }
  return out;
}

export function readEnqueueLedger(evidenceDir) {
  return readJsonlFile(path.join(evidenceDir, "enqueued-transfers.jsonl"));
}

export function readCancelledLedger(evidenceDir) {
  return readJsonlFile(path.join(evidenceDir, "cancelled-transfers.jsonl"));
}

function appendCancelledLedger(evidenceDir, entry) {
  fs.appendFileSync(
    path.join(evidenceDir, "cancelled-transfers.jsonl"),
    JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n"
  );
}

function matchesEnqueuedEntry(ledger, username, filename) {
  return ledger.some(
    (entry) => entry.username === username && entry.filename === filename
  );
}

async function slskdRequest(target, method, routePath, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const url = buildSlskdUrl(target.host, target.webPort, routePath);
  const apiKey = target.getApiKey();
  try {
    const res = await fetchImpl(url.href, {
      method,
      headers: {
        "X-API-Key": apiKey,
      },
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res;
  } catch (err) {
    const msg = redactSecret(err && err.message ? err.message : String(err), apiKey);
    throw new Error(`slskd loopback ${method} ${routePath} failed: ${msg}`);
  }
}

function flattenDownloadsPayload(raw, ledger) {
  if (!Array.isArray(raw)) {
    throw new Error("unexpected slskd /api/v0/transfers/downloads response (expected JSON array)");
  }
  const transfers = [];
  for (const userEntry of raw) {
    if (!userEntry || typeof userEntry !== "object") continue;
    const outerUsername = typeof userEntry.username === "string" ? userEntry.username : "";
    const dirs = Array.isArray(userEntry.directories) ? userEntry.directories : [];
    for (const dirEntry of dirs) {
      if (!dirEntry || typeof dirEntry !== "object") continue;
      const directory = typeof dirEntry.directory === "string" ? dirEntry.directory : "";
      const files = Array.isArray(dirEntry.files) ? dirEntry.files : [];
      for (const f of files) {
        if (!f || typeof f !== "object") continue;
        const username = typeof f.username === "string" && f.username ? f.username : outerUsername;
        const filename = typeof f.filename === "string" ? f.filename : "";
        transfers.push({
          id: typeof f.id === "string" ? f.id : "",
          username,
          directory,
          filename,
          size: Number(f.size ?? 0),
          state: typeof f.state === "string" ? f.state : "",
          bytesTransferred: Number(f.bytesTransferred ?? 0),
          bytesRemaining: Number(f.bytesRemaining ?? 0),
          percentComplete: Number(f.percentComplete ?? 0),
          averageSpeed: Number(f.averageSpeed ?? 0),
          attempts: Number(f.attempts ?? 0),
          removed: Boolean(f.removed),
          requestedAt: typeof f.requestedAt === "string" ? f.requestedAt : null,
          enqueuedAt: typeof f.enqueuedAt === "string" ? f.enqueuedAt : null,
          startedAt: typeof f.startedAt === "string" ? f.startedAt : null,
          endedAt: typeof f.endedAt === "string" ? f.endedAt : null,
          exception: typeof f.exception === "string" ? f.exception : null,
          enqueuedInRun: matchesEnqueuedEntry(ledger, username, filename),
        });
      }
    }
  }
  return transfers;
}

export async function listSlskdDownloads({
  target,
  includeRemoved = false,
  fetchImpl = fetch,
  timeoutMs = 10000,
} = {}) {
  const qs = includeRemoved ? "true" : "false";
  const res = await slskdRequest(
    target,
    "GET",
    `/api/v0/transfers/downloads?includeRemoved=${qs}`,
    { fetchImpl, timeoutMs }
  );
  const apiKey = target.getApiKey();
  if (!res.ok) {
    throw new Error(
      redactSecret(`slskd GET /api/v0/transfers/downloads returned HTTP ${res.status}`, apiKey)
    );
  }
  const raw = await res.json();
  const ledger = readEnqueueLedger(target.evidenceDir);
  const transfers = flattenDownloadsPayload(raw, ledger);
  const enqueuedInRunCount = transfers.filter((t) => t.enqueuedInRun).length;
  return {
    endpoint: `http://${target.host}:${target.webPort}`,
    listenPort: target.listenPort,
    count: transfers.length,
    enqueuedInRunCount,
    transfers,
  };
}

export async function cancelAndRemoveSlskdDownload({
  target,
  transferId,
  fetchImpl = fetch,
  timeoutMs = 5000,
  pollIntervalMs = 200,
} = {}) {
  const id = typeof transferId === "string" ? transferId.trim() : "";
  if (!UUID_RE.test(id)) {
    throw new Error(`refused: transfer id "${id}" is not a valid UUID/GUID`);
  }

  const ledger = readEnqueueLedger(target.evidenceDir);
  if (ledger.length === 0) {
    throw new Error(
      "refused: no transfers were enqueued in this verification run (enqueued-transfers.jsonl is empty)"
    );
  }

  const initial = await listSlskdDownloads({ target, includeRemoved: false, fetchImpl, timeoutMs });
  const active = initial.transfers.find((t) => t.id.toLowerCase() === id.toLowerCase());

  if (!active) {
    const previouslyCancelled = readCancelledLedger(target.evidenceDir).find(
      (c) => typeof c.id === "string" && c.id.toLowerCase() === id.toLowerCase()
    );
    if (
      previouslyCancelled &&
      matchesEnqueuedEntry(ledger, previouslyCancelled.username, previouslyCancelled.filename)
    ) {
      return {
        ok: true,
        id: previouslyCancelled.id,
        username: previouslyCancelled.username,
        filename: previouslyCancelled.filename,
        removed: true,
        alreadyRemoved: true,
        deleteCalls: 0,
      };
    }
    throw new Error(
      `refused: transfer ${id} is not an active transfer enqueued in this verification run`
    );
  }

  if (!matchesEnqueuedEntry(ledger, active.username, active.filename)) {
    throw new Error(
      `refused: transfer ${active.id} (${active.username} / ${active.filename}) was not enqueued in this verification run`
    );
  }

  const deleteRoute = `/api/v0/transfers/downloads/${encodeSlskdPathSegment(active.username)}/${active.id}?remove=true`;
  const apiKey = target.getApiKey();
  const deadline = Date.now() + timeoutMs;
  let deleteCalls = 0;

  while (true) {
    const delRes = await slskdRequest(target, "DELETE", deleteRoute, { fetchImpl, timeoutMs });
    deleteCalls += 1;
    if (delRes.status !== 204 && delRes.status !== 404) {
      throw new Error(
        redactSecret(
          `slskd DELETE ${deleteRoute} failed with HTTP ${delRes.status}`,
          apiKey
        )
      );
    }

    const followUp = await listSlskdDownloads({
      target,
      includeRemoved: false,
      fetchImpl,
      timeoutMs,
    });
    const stillPresent = followUp.transfers.some(
      (t) => t.id.toLowerCase() === active.id.toLowerCase()
    );
    if (!stillPresent) {
      appendCancelledLedger(target.evidenceDir, {
        id: active.id,
        username: active.username,
        filename: active.filename,
      });
      return {
        ok: true,
        id: active.id,
        username: active.username,
        filename: active.filename,
        removed: true,
        alreadyRemoved: false,
        deleteCalls,
      };
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `transfer ${active.id} still appeared in slskd downloads after ${deleteCalls} DELETE attempts over ${timeoutMs} ms`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

// Persistent test data mode validation, migration safety guard, dest-root reconciliation,
// and session slskd orphan checks for verify-soulsync-desktop.
// Shared by up.sh, doctor.sh, down.sh, and automated unit tests.

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_MUSIC_ROOT,
  resolveAllowedVerifyRoot,
  validatePlannedScratchDir,
} from "./root-guard.mjs";

export const DEFAULT_TEST_DATA_DIR = "/Volumes/SSD/dev/soulsync-testdata";
const SQLITE_BIN = "/usr/bin/sqlite3";

function tryRealpath(p) {
  if (typeof p !== "string" || !p) return null;
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function isSameOrInside(candidate, parent) {
  const rel = path.relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function isSameOrInsidePath(candidate, parent, caseInsensitive) {
  if (isSameOrInside(candidate, parent)) return true;
  if (caseInsensitive) {
    return isSameOrInside(candidate.toLowerCase(), parent.toLowerCase());
  }
  return false;
}

function pathsOverlap(a, b, caseInsensitive) {
  return isSameOrInsidePath(a, b, caseInsensitive) || isSameOrInsidePath(b, a, caseInsensitive);
}

export function pathHitsMusicRoot(rawPath, musicRoot = DEFAULT_MUSIC_ROOT) {
  if (typeof rawPath !== "string" || !rawPath.trim()) return false;
  const caseInsensitive = process.platform === "darwin";
  const musicRoots = [musicRoot];
  const realMusicRoot = tryRealpath(musicRoot);
  if (realMusicRoot && realMusicRoot !== musicRoot) {
    musicRoots.push(realMusicRoot);
  }

  const candidates = [rawPath.trim()];
  const realCandidate = tryRealpath(rawPath.trim());
  if (realCandidate && realCandidate !== candidates[0]) {
    candidates.push(realCandidate);
  }

  for (const cand of candidates) {
    for (const mr of musicRoots) {
      if (isSameOrInsidePath(cand, mr, caseInsensitive)) return true;
      if (caseInsensitive) {
        if (cand.toLowerCase().includes(mr.toLowerCase())) return true;
      } else if (cand.includes(mr)) {
        return true;
      }
    }
  }
  return false;
}

export function validateTestDataDir(rawDataDir, options = {}) {
  const planned = validatePlannedScratchDir(rawDataDir, {
    musicRoot: options.musicRoot || DEFAULT_MUSIC_ROOT,
    realHome: options.realHome,
  });

  const caseInsensitive = process.platform === "darwin";
  const overlapChecks = [
    ["isolated home", options.isoHome],
    ["test library", options.libraryDir],
  ];
  for (const [label, otherRaw] of overlapChecks) {
    if (!otherRaw) continue;
    const otherPlanned = validatePlannedScratchDir(otherRaw, {
      musicRoot: options.musicRoot || DEFAULT_MUSIC_ROOT,
      realHome: options.realHome,
    });
    if (pathsOverlap(planned, otherPlanned, caseInsensitive)) {
      throw new Error(
        `refused: test data folder "${planned}" overlaps the ${label} ("${otherPlanned}")`
      );
    }
  }

  return planned;
}

// The data folder of an up.sh --fresh-install run: a new or empty scratch folder that is not the
// shared test data folder. That folder holds the owner's Soulseek login, and a fresh install walks
// the Soulseek step of onboarding. An existing folder with files is not a fresh install either:
// its settings decide whether onboarding shows.
export function assertFreshInstallDataDir(rawDataDir, options = {}) {
  const planned = validateTestDataDir(rawDataDir, options);
  const caseInsensitive = process.platform === "darwin";
  const sharedRaw = options.sharedDataDir || DEFAULT_TEST_DATA_DIR;
  const shared = [sharedRaw, tryRealpath(sharedRaw)].filter(Boolean);
  const candidates = [planned, tryRealpath(planned)].filter(Boolean);
  for (const candidate of candidates) {
    for (const sharedDir of shared) {
      if (pathsOverlap(candidate, sharedDir, caseInsensitive)) {
        throw new Error(
          `refused: --fresh-install never runs on the shared test data folder "${sharedDir}" or a folder around or inside it ("${planned}"). It holds the owner's Soulseek login. Pass a new scratch folder.`
        );
      }
    }
  }
  let entries;
  try {
    entries = fs.readdirSync(planned);
  } catch (err) {
    if (err.code === "ENOENT") return planned;
    throw new Error(`refused: cannot read the data folder "${planned}": ${err.message}`);
  }
  if (entries.length > 0) {
    throw new Error(
      `refused: not a fresh install: "${planned}" holds files (${entries.slice(0, 3).join(", ")}${entries.length > 3 ? ", ..." : ""}). Pass a new folder.`
    );
  }
  return planned;
}

function assertNotSymlinkRegularFileIfExists(filePath, label) {
  let lstat;
  try {
    lstat = fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw new Error(`refused: cannot inspect ${label} at "${filePath}": ${err.message}`);
  }
  if (lstat.isSymbolicLink()) {
    throw new Error(`refused: ${label} at "${filePath}" is a symlink`);
  }
  if (!lstat.isFile()) {
    throw new Error(`refused: ${label} at "${filePath}" is not a regular file`);
  }
  return true;
}

function sqliteQueryJson(dbPath, sql) {
  let raw;
  try {
    raw = execFileSync(SQLITE_BIN, ["-batch", "-json", "-cmd", ".timeout 5000", dbPath, sql], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = err && err.stderr ? String(err.stderr).trim() : String(err && err.message ? err.message : err);
    throw new Error(`failed to inspect library.db at "${dbPath}": ${stderr}`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    return JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`failed to parse sqlite3 JSON output for "${dbPath}": ${err.message}`);
  }
}

function sqlQuote(value) {
  if (typeof value !== "string" || value.includes("\0")) {
    throw new Error("refused: SQL string parameter contains NUL or is not a string");
  }
  return `'${value.replace(/'/g, "''")}'`;
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`);
  let fd;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o644);
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
  }
}

export function inspectAppDatabase(dbPath) {
  const exists = assertNotSymlinkRegularFileIfExists(dbPath, "app database");
  if (!exists) {
    return {
      exists: false,
      hasFilesTable: false,
      filesCount: 0,
      hasSettingsTable: false,
      settingsCount: 0,
      destRoot: null,
      destSentinelUuid: null,
      shareRoot: null,
      rootsMigrated: null,
    };
  }

  const tables = sqliteQueryJson(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('files', 'settings');"
  );
  const tableNames = new Set(tables.map((row) => row.name));
  const hasFilesTable = tableNames.has("files");
  const hasSettingsTable = tableNames.has("settings");

  let filesCount = 0;
  if (hasFilesTable) {
    const rows = sqliteQueryJson(dbPath, "SELECT COUNT(*) AS count FROM files;");
    filesCount = Number(rows[0]?.count ?? 0);
  }

  let settingsCount = 0;
  let destRoot = null;
  let destSentinelUuid = null;
  let shareRoot = null;
  let rootsMigrated = null;
  if (hasSettingsTable) {
    const countRows = sqliteQueryJson(dbPath, "SELECT COUNT(*) AS count FROM settings;");
    settingsCount = Number(countRows[0]?.count ?? 0);

    const keyRows = sqliteQueryJson(
      dbPath,
      "SELECT key, value FROM settings WHERE key IN ('library.dest_root', 'library.dest_sentinel_uuid', 'library.share_root', 'library.roots_migrated');"
    );
    for (const row of keyRows) {
      if (row.key === "library.dest_root") destRoot = row.value;
      else if (row.key === "library.dest_sentinel_uuid") destSentinelUuid = row.value;
      else if (row.key === "library.share_root") shareRoot = row.value;
      else if (row.key === "library.roots_migrated") rootsMigrated = row.value;
    }
  }

  return {
    exists: true,
    hasFilesTable,
    filesCount,
    hasSettingsTable,
    settingsCount,
    destRoot,
    destSentinelUuid,
    shareRoot,
    rootsMigrated,
  };
}

function inspectConfigJson(configPath) {
  const exists = assertNotSymlinkRegularFileIfExists(configPath, "config.json");
  if (!exists) {
    return { exists: false, rootPath: null };
  }
  let raw;
  try {
    raw = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    throw new Error(`refused: cannot read "${configPath}": ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`refused: invalid JSON in "${configPath}": ${err.message}`);
  }
  if (!parsed || typeof parsed !== "object" || typeof parsed.root_path !== "string" || !parsed.root_path.trim()) {
    throw new Error(`refused: "${configPath}" is missing a non-empty root_path string`);
  }
  return { exists: true, rootPath: parsed.root_path.trim() };
}

export function checkTestDataSafety(dataDir, options = {}) {
  const musicRoot = options.musicRoot || DEFAULT_MUSIC_ROOT;
  const requirePopulatedSettings = Boolean(options.requirePopulatedSettings);
  const canonicalDataDir = validateTestDataDir(dataDir, options);

  const configPath = path.join(canonicalDataDir, "config.json");
  const dbPath = path.join(canonicalDataDir, "library.db");
  const secretsPath = path.join(canonicalDataDir, "secrets.json");

  assertNotSymlinkRegularFileIfExists(secretsPath, "secrets.json");
  const config = inspectConfigJson(configPath);
  if (config.exists && pathHitsMusicRoot(config.rootPath, musicRoot)) {
    throw new Error(
      `refused: config.json at "${configPath}" points inside the music library (${musicRoot}): "${config.rootPath}"`
    );
  }

  const db = inspectAppDatabase(dbPath);

  if (db.exists && db.filesCount > 0) {
    if (!db.hasSettingsTable || db.settingsCount === 0) {
      if (requirePopulatedSettings || !config.exists) {
        throw new Error(
          `refused: ${dbPath} has ${db.filesCount} files row(s) with an empty or missing settings table (unmigrated database risks Phase 1 fallback to ${musicRoot}/SoulseekSync)`
        );
      }
    } else if (db.rootsMigrated !== "1") {
      if (requirePopulatedSettings || !config.exists) {
        throw new Error(
          `refused: ${dbPath} has ${db.filesCount} files row(s) without library.roots_migrated=1`
        );
      }
    }
  }

  if (db.destRoot && pathHitsMusicRoot(db.destRoot, musicRoot)) {
    throw new Error(
      `refused: stored library.dest_root in "${dbPath}" references the music library (${musicRoot}): "${db.destRoot}"`
    );
  }
  if (db.shareRoot && pathHitsMusicRoot(db.shareRoot, musicRoot)) {
    throw new Error(
      `refused: stored library.share_root in "${dbPath}" references the music library (${musicRoot}): "${db.shareRoot}"`
    );
  }

  if (db.shareRoot && options.verifyDir) {
    resolveAllowedVerifyRoot(db.shareRoot, options.verifyDir, {
      musicRoot,
      realHome: options.realHome,
    });
  }

  // If the DB is not yet migrated, config.json will be consumed by Case 1 migration on launch;
  // verify it points strictly inside verifyDir.
  if (config.exists && (!db.exists || !db.hasSettingsTable || db.settingsCount === 0) && options.verifyDir) {
    resolveAllowedVerifyRoot(config.rootPath, options.verifyDir, {
      musicRoot,
      realHome: options.realHome,
    });
  }

  if (requirePopulatedSettings) {
    // A fresh install has no dest root until onboarding sets one, and may have no settings yet.
    // A dest root that is set is still held to the expected folder below.
    const allowUnset = Boolean(options.allowUnsetDestRoot);
    if (!db.exists) {
      throw new Error(`refused: app database missing at "${dbPath}"`);
    }
    if (!allowUnset && (!db.hasSettingsTable || db.settingsCount === 0)) {
      throw new Error(`refused: settings table is empty or missing in "${dbPath}"`);
    }
    if (!db.destRoot && !allowUnset) {
      throw new Error(`refused: library.dest_root is unset in "${dbPath}"`);
    }
    // up.sh records the dest root it kept or set in state.env. Without it, expect the test library.
    const expectedRaw = options.expectedDestRoot || options.libraryDir;
    if (expectedRaw && db.destRoot) {
      const expectedDest = tryRealpath(expectedRaw);
      const actualDest = tryRealpath(db.destRoot);
      if (!expectedDest) {
        throw new Error(`refused: expected dest root cannot be canonicalized: "${expectedRaw}"`);
      }
      if (!actualDest || actualDest !== expectedDest) {
        throw new Error(
          `refused: library.dest_root in "${dbPath}" is "${db.destRoot}" (canonical: ${actualDest}), expected "${expectedDest}"`
        );
      }
    }
  }

  return { dataDir: canonicalDataDir, config, db };
}

function readSentinelUuid(libraryDir) {
  const sentinelPath = path.join(libraryDir, ".soulsync-dest");
  assertNotSymlinkRegularFileIfExists(sentinelPath, ".soulsync-dest");
  let raw;
  try {
    raw = fs.readFileSync(sentinelPath, "utf8");
  } catch (err) {
    throw new Error(`refused: missing or unreadable dest sentinel at "${sentinelPath}": ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`refused: invalid JSON in dest sentinel "${sentinelPath}": ${err.message}`);
  }
  if (!parsed || typeof parsed.volume_uuid !== "string" || !parsed.volume_uuid.trim()) {
    throw new Error(`refused: dest sentinel "${sentinelPath}" is missing volume_uuid`);
  }
  return parsed.volume_uuid.trim();
}

// The files rows that do not lie inside the canonical verify temp area. A path counts as inside
// when its normalized text lies inside it and, if the file exists, so does its real path.
function filesRowsOutside(dbPath, canonicalVerifyDir) {
  const rows = sqliteQueryJson(dbPath, "SELECT abs_path FROM files;");
  const inside = (p) => {
    const rel = path.relative(canonicalVerifyDir, p);
    return rel !== "" && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
  };
  return rows
    .map((row) => row.abs_path)
    .filter((raw) => {
      if (typeof raw !== "string" || !path.isAbsolute(raw)) return true;
      if (!inside(path.resolve(raw))) return true;
      const real = tryRealpath(raw);
      return real !== null && !inside(real);
    });
}

// A data folder that `soulsync import` filled from a fixture keeps the dest root it records when
// that root lies inside the verify temp area and is not the session's test library. Returns null
// when up.sh sets the test library as the dest root instead. Before it keeps a root it proves from
// the database rows that the app sees nothing outside the verify temp area: the roots migration
// marker is set, the dest sentinel carries the stored identifier, and every files row lies inside
// the verify temp area. checkTestDataSafety has already refused a share root outside it.
function storedDestRootToKeep(db, dbPath, canonicalLib, options) {
  if (!db.destRoot) return null;
  let kept;
  try {
    kept = resolveAllowedVerifyRoot(db.destRoot, options.verifyDir, {
      musicRoot: options.musicRoot || DEFAULT_MUSIC_ROOT,
      realHome: options.realHome,
    });
  } catch {
    return null;
  }
  if (kept.canonicalPath === canonicalLib) return null;

  const keeping = `refused: "${dbPath}" records dest root "${db.destRoot}" inside the verify temp area`;
  if (db.rootsMigrated !== "1") {
    throw new Error(`${keeping} without library.roots_migrated=1`);
  }
  const sentinelUuid = readSentinelUuid(kept.canonicalPath);
  if (sentinelUuid !== db.destSentinelUuid) {
    throw new Error(
      `${keeping}, but its dest sentinel carries "${sentinelUuid}" and library.dest_sentinel_uuid is "${db.destSentinelUuid}"`
    );
  }
  const outside = filesRowsOutside(dbPath, kept.verifyDir);
  if (outside.length > 0) {
    throw new Error(
      `${keeping}, but it has ${outside.length} files row(s) outside the verify temp area "${kept.verifyDir}", first "${outside[0]}"`
    );
  }
  return { destRoot: kept.canonicalPath, sentinelUuid };
}

export function prepareTestDataDestRoot(dataDir, libraryDir, options = {}) {
  const musicRoot = options.musicRoot || DEFAULT_MUSIC_ROOT;
  const safety = checkTestDataSafety(dataDir, { ...options, libraryDir });
  const { canonicalPath: canonicalLib } = resolveAllowedVerifyRoot(libraryDir, options.verifyDir, {
    musicRoot,
    realHome: options.realHome,
  });
  const sentinelUuid = readSentinelUuid(canonicalLib);
  const configPath = path.join(safety.dataDir, "config.json");
  const dbPath = path.join(safety.dataDir, "library.db");

  // Fresh or unmigrated DB: write no config.json. The app's one-time legacy migration reads it
  // and, for a dest root under /Volumes, adds the parent folder as the share root. For
  // $VERIFY_DIR/library that parent is $VERIFY_DIR, which the root limit refuses. With neither
  // file present the app starts with no roots, and up.sh sets the dest root through the app.
  if (!safety.db.exists || !safety.db.hasSettingsTable || safety.db.settingsCount === 0) {
    if (safety.config.exists || safety.db.filesCount > 0) {
      throw new Error(
        `refused: "${safety.dataDir}" has no app settings but has a config.json or files rows, so the app would run its legacy root migration. Delete that scratch folder and use a fresh one.`
      );
    }
    return { action: "set_root_after_launch", destRoot: canonicalLib, sentinelUuid };
  }

  // An imported fixture folder: keep its own roots and write nothing.
  const keep = storedDestRootToKeep(safety.db, dbPath, canonicalLib, options);
  if (keep) {
    return { action: "kept_stored_roots", destRoot: keep.destRoot, sentinelUuid: keep.sentinelUuid };
  }

  // Already migrated DB: keep library.dest_root and library.dest_sentinel_uuid consistent with
  // the session's test library without touching secrets.json, files, tags, or engine.* settings.
  const currentDestReal = tryRealpath(safety.db.destRoot);
  if (
    safety.db.destRoot === canonicalLib &&
    currentDestReal === canonicalLib &&
    safety.db.destSentinelUuid === sentinelUuid &&
    safety.db.rootsMigrated === "1"
  ) {
    return { action: "unchanged", destRoot: canonicalLib, sentinelUuid };
  }

  const nowIso = new Date().toISOString();
  const upsertSql = [
    "BEGIN IMMEDIATE;",
    `INSERT INTO settings (key, value, updated_at) VALUES ('library.dest_root', ${sqlQuote(canonicalLib)}, ${sqlQuote(nowIso)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`,
    `INSERT INTO settings (key, value, updated_at) VALUES ('library.dest_sentinel_uuid', ${sqlQuote(sentinelUuid)}, ${sqlQuote(nowIso)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`,
    `INSERT INTO settings (key, value, updated_at) VALUES ('library.roots_migrated', '1', ${sqlQuote(nowIso)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`,
    "COMMIT;",
  ].join("\n");

  try {
    execFileSync(SQLITE_BIN, ["-batch", "-cmd", ".timeout 5000", dbPath, upsertSql], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    const stderr = err && err.stderr ? String(err.stderr).trim() : String(err && err.message ? err.message : err);
    throw new Error(`failed to reconcile library dest_root in "${dbPath}": ${stderr}`);
  }

  if (safety.config.exists) {
    writeFileAtomic(configPath, JSON.stringify({ root_path: canonicalLib }, null, 2) + "\n");
  }

  return { action: "synced_settings", destRoot: canonicalLib, sentinelUuid };
}

function containsEnvAssignment(commandLine, key, value) {
  const padded = ` ${commandLine} `;
  return padded.includes(` ${key}=${value} `);
}

export function findSessionSlskdOrphans({ pidRecord = null, processes = [], dataDir = "", targetDir = "" } = {}) {
  const appDirs = new Set();
  if (dataDir) {
    const normalized = dataDir.replace(/\/+$/, "");
    appDirs.add(path.join(normalized, "slskd"));
    const real = tryRealpath(normalized);
    if (real) appDirs.add(path.join(real, "slskd"));
  }

  const helperBins = new Set();
  if (targetDir) {
    const normalized = targetDir.replace(/\/+$/, "");
    helperBins.add(path.join(normalized, "slskd-helper", "slskd"));
    const real = tryRealpath(normalized);
    if (real) helperBins.add(path.join(real, "slskd-helper", "slskd"));
  }

  const orphans = [];
  for (const proc of processes) {
    const pid = Number(proc.pid);
    const cmd = String(proc.command || "");
    if (!Number.isFinite(pid) || pid <= 0 || !cmd) continue;

    const reasons = [];

    if (pidRecord && Number(pidRecord.pid) === pid) {
      const exePath = typeof pidRecord.executable_path === "string" ? pidRecord.executable_path : "";
      const argv0 = cmd.split(/\s+/)[0] || "";
      const matchesExe =
        (exePath && (cmd === exePath || cmd.startsWith(exePath + " "))) ||
        /(?:^|\/)slskd$/.test(argv0);
      if (matchesExe) {
        reasons.push("matches slskd.pid");
      }
    }

    for (const appDir of appDirs) {
      if (containsEnvAssignment(cmd, "SLSKD_APP_DIR", appDir)) {
        reasons.push(`SLSKD_APP_DIR=${appDir}`);
        break;
      }
    }

    for (const binPath of helperBins) {
      if (cmd.startsWith(binPath) && (cmd.length === binPath.length || cmd[binPath.length] === " ")) {
        reasons.push(`executable=${binPath}`);
        break;
      }
    }

    if (reasons.length > 0) {
      orphans.push({ pid, reasons, command: cmd.slice(0, 200) });
    }
  }

  return orphans;
}

export function checkLiveSessionSlskdOrphans(dataDir, targetDir) {
  let pidRecord = null;
  if (dataDir) {
    const pidPath = path.join(dataDir, "slskd", "slskd.pid");
    try {
      const raw = fs.readFileSync(pidPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.pid === "number" && parsed.pid > 0) {
        pidRecord = parsed;
      }
    } catch {
      pidRecord = null;
    }
  }

  const pids = new Set();
  if (pidRecord) pids.add(pidRecord.pid);

  try {
    const pgrepOut = execFileSync("pgrep", ["-x", "slskd"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of pgrepOut.split("\n")) {
      const p = Number(line.trim());
      if (Number.isFinite(p) && p > 0) pids.add(p);
    }
  } catch {
    // pgrep exits 1 when no slskd process is running.
  }

  if (pids.size === 0) {
    return [];
  }

  const processes = [];
  for (const pid of pids) {
    try {
      const cmd = execFileSync("ps", ["eww", "-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (cmd) processes.push({ pid, command: cmd });
    } catch {
      // Process exited before ps ran.
    }
  }

  return findSessionSlskdOrphans({ pidRecord, processes, dataDir, targetDir });
}

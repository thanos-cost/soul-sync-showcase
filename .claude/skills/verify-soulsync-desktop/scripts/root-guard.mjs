// Authoritative host-side path and command guard for verify-soulsync-desktop.
// Every root path is canonicalized with fs.realpathSync.native and must resolve to an existing
// directory strictly inside the session's VERIFY_DIR derived by lib.sh. Fails closed on every error.

import fs from "node:fs";
import path from "node:path";

export const DEFAULT_MUSIC_ROOT = "/Volumes/SSD/MUSIC";

function isSameOrInside(candidate, parent) {
  const rel = path.relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel));
}

function tryRealpath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function isSameOrInsidePath(candidate, parent, caseInsensitive) {
  if (isSameOrInside(candidate, parent)) return true;
  if (caseInsensitive) {
    return isSameOrInside(candidate.toLowerCase(), parent.toLowerCase());
  }
  return false;
}

function checkNotForbiddenBase(resolvedPath, label, options = {}, { caseInsensitive = false } = {}) {
  if (resolvedPath === "/") {
    throw new Error(`refused: ${label} cannot be /`);
  }

  const musicRoot = options.musicRoot || DEFAULT_MUSIC_ROOT;
  const musicRoots = [musicRoot];
  const realMusicRoot = tryRealpath(musicRoot);
  if (realMusicRoot && realMusicRoot !== musicRoot) musicRoots.push(realMusicRoot);
  for (const mr of musicRoots) {
    if (isSameOrInsidePath(resolvedPath, mr, caseInsensitive)) {
      throw new Error(`refused: ${label} "${resolvedPath}" sits inside the music library (${mr})`);
    }
  }

  if (options.realHome) {
    const homePaths = [options.realHome, path.join(options.realHome, "Library")];
    for (const hp of homePaths) {
      const candidates = [hp];
      const realHp = tryRealpath(hp);
      if (realHp && realHp !== hp) candidates.push(realHp);
      for (const c of candidates) {
        const forbidden =
          hp === options.realHome
            ? resolvedPath === c ||
              (caseInsensitive && resolvedPath.toLowerCase() === c.toLowerCase())
            : isSameOrInsidePath(resolvedPath, c, caseInsensitive);
        if (forbidden) {
          throw new Error(`refused: ${label} "${resolvedPath}" overlaps the real home or ~/Library`);
        }
      }
    }
  }
}

export function validatePlannedScratchDir(rawPath, options = {}) {
  if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) {
    throw new Error("refused: scratch path is unset or invalid");
  }
  const trimmed = rawPath.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`refused: scratch path must be an absolute path: ${trimmed}`);
  }
  const normalized = trimmed.replace(/\/+$/, "") || "/";
  if (normalized === "/") {
    throw new Error("refused: scratch path cannot be /");
  }

  let resolvedAncestor = null;
  const tail = [];
  let cur = normalized;
  let checkedDirectly = false;

  while (true) {
    try {
      resolvedAncestor = fs.realpathSync.native(cur);
      break;
    } catch (err) {
      if (!err || (err.code !== "ENOENT" && err.code !== "ENOTDIR")) {
        throw new Error(
          `refused: cannot resolve scratch path "${trimmed}" (${err && err.code ? err.code : err})`
        );
      }
      if (!checkedDirectly && normalized.split(path.sep).includes("..")) {
        throw new Error(`refused: non-existent scratch path cannot contain "..": ${trimmed}`);
      }
      checkedDirectly = true;

      let lst = null;
      try {
        lst = fs.lstatSync(cur);
      } catch (lerr) {
        if (!lerr || (lerr.code !== "ENOENT" && lerr.code !== "ENOTDIR")) {
          throw new Error(
            `refused: cannot inspect scratch path "${cur}" (${lerr && lerr.code ? lerr.code : lerr})`
          );
        }
      }
      if (lst && lst.isSymbolicLink()) {
        throw new Error(`refused: scratch path contains an unresolvable symlink: "${cur}"`);
      }

      const parent = path.dirname(cur);
      if (parent === cur) {
        throw new Error(`refused: cannot resolve any ancestor of scratch path "${trimmed}"`);
      }
      tail.push(path.basename(cur));
      cur = parent;
    }
  }

  let stat;
  try {
    stat = fs.statSync(resolvedAncestor);
  } catch (err) {
    throw new Error(
      `refused: cannot inspect scratch path "${resolvedAncestor}" (${err && err.code ? err.code : err})`
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(`refused: scratch path is not a directory: ${resolvedAncestor}`);
  }

  const candidate =
    tail.length > 0 ? path.join(resolvedAncestor, ...tail.reverse()) : resolvedAncestor;
  checkNotForbiddenBase(candidate, "scratch path", options, {
    caseInsensitive: process.platform === "darwin",
  });
  return candidate;
}

export function validateVerifyDir(verifyDir, options = {}) {
  if (typeof verifyDir !== "string" || !verifyDir.trim() || verifyDir.includes("\0")) {
    throw new Error("refused: verify temp area is unset or invalid");
  }
  const trimmed = verifyDir.trim();
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`refused: verify temp area must be an absolute path: ${trimmed}`);
  }
  let realVerifyDir;
  try {
    realVerifyDir = fs.realpathSync.native(trimmed);
  } catch (err) {
    throw new Error(
      `refused: cannot resolve verify temp area "${trimmed}" (${err && err.code ? err.code : err})`
    );
  }
  let stat;
  try {
    stat = fs.statSync(realVerifyDir);
  } catch (err) {
    throw new Error(
      `refused: cannot inspect verify temp area "${realVerifyDir}" (${err && err.code ? err.code : err})`
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(`refused: verify temp area is not a directory: ${realVerifyDir}`);
  }
  if (realVerifyDir === "/") {
    throw new Error("refused: verify temp area cannot be /");
  }

  if (options.pinnedVerifyDir !== undefined) {
    if (
      typeof options.pinnedVerifyDir !== "string" ||
      !options.pinnedVerifyDir.trim() ||
      options.pinnedVerifyDir.includes("\0") ||
      !path.isAbsolute(options.pinnedVerifyDir)
    ) {
      throw new Error("refused: pinned verify temp area is invalid");
    }
    if (realVerifyDir !== options.pinnedVerifyDir) {
      throw new Error(
        `refused: verify temp area changed after startup: expected "${options.pinnedVerifyDir}", now resolves to "${realVerifyDir}"`
      );
    }
  }

  checkNotForbiddenBase(realVerifyDir, "verify temp area", options);

  return realVerifyDir;
}

export function resolveAllowedVerifyRoot(rawPath, verifyDir, options = {}) {
  const realVerifyDir = validateVerifyDir(verifyDir, options);

  if (typeof rawPath !== "string") {
    throw new Error("refused: root path must be a non-empty string");
  }
  if (rawPath.includes("\0")) {
    throw new Error("refused: root path contains a NUL byte");
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("refused: root path cannot be empty");
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`refused: root path must be an absolute path: "${trimmed}"`);
  }

  let realTarget;
  try {
    realTarget = fs.realpathSync.native(trimmed);
  } catch (err) {
    throw new Error(
      `refused: cannot resolve root path "${trimmed}" (${err && err.code ? err.code : err})`
    );
  }

  let stat;
  try {
    stat = fs.statSync(realTarget);
  } catch (err) {
    throw new Error(
      `refused: cannot inspect root path "${realTarget}" (${err && err.code ? err.code : err})`
    );
  }
  if (!stat.isDirectory()) {
    throw new Error(`refused: root path is not a directory: "${realTarget}"`);
  }

  const rel = path.relative(realVerifyDir, realTarget);
  if (rel === "") {
    throw new Error(
      `refused: root path must be a folder inside the verify temp area "${realVerifyDir}", not the verify temp area itself`
    );
  }
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) {
    throw new Error(
      `refused: root path "${realTarget}" is outside the verify temp area "${realVerifyDir}"`
    );
  }

  const musicRoot = options.musicRoot || DEFAULT_MUSIC_ROOT;
  const musicRoots = [musicRoot];
  const realMusicRoot = tryRealpath(musicRoot);
  if (realMusicRoot && realMusicRoot !== musicRoot) musicRoots.push(realMusicRoot);
  for (const mr of musicRoots) {
    if (isSameOrInside(realTarget, mr)) {
      throw new Error(`refused: root path "${realTarget}" sits inside the music library (${mr})`);
    }
  }

  return { canonicalPath: realTarget, verifyDir: realVerifyDir };
}

export function guardTauriInvokeRequest(cmd, args, verifyDir, options = {}) {
  // Always validate verifyDir first so a misconfigured session fails closed.
  validateVerifyDir(verifyDir, options);

  if (typeof cmd !== "string" || !cmd.trim()) {
    throw new Error("blocked by safety guard: missing Tauri command name");
  }

  if (cmd === "pick_folder" || cmd.startsWith("plugin:dialog|")) {
    throw new Error(
      `blocked by safety guard: native folder dialog command "${cmd}" is disabled during verification`
    );
  }

  if (cmd === "set_library_root") {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new Error("refused: set_library_root requires an arguments object with path");
    }
    const { canonicalPath } = resolveAllowedVerifyRoot(args.path, verifyDir, options);
    return { allowed: true, canonicalPath };
  }

  if (cmd === "set_share_root") {
    if (
      !args ||
      typeof args !== "object" ||
      Array.isArray(args) ||
      !Object.prototype.hasOwnProperty.call(args, "path")
    ) {
      throw new Error("refused: set_share_root requires an explicit path or null");
    }
    if (args.path === null) {
      return { allowed: true, canonicalPath: null };
    }
    const { canonicalPath } = resolveAllowedVerifyRoot(args.path, verifyDir, options);
    return { allowed: true, canonicalPath };
  }

  throw new Error(
    `blocked by safety guard: unknown root-setting or guarded command "${cmd}" is refused`
  );
}

export function guardSetRootOp(args, verifyDir, options = {}) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("refused: set-root requires {kind, path}");
  }
  const { kind, path: rawPath, clear } = args;
  if (kind === "dest") {
    const { canonicalPath } = guardTauriInvokeRequest(
      "set_library_root",
      { path: rawPath },
      verifyDir,
      options
    );
    return { kind: "dest", cmd: "set_library_root", canonicalPath };
  }
  if (kind === "share") {
    if (clear === true && rawPath === null) {
      const { canonicalPath } = guardTauriInvokeRequest(
        "set_share_root",
        { path: null },
        verifyDir,
        options
      );
      return { kind: "share", cmd: "set_share_root", canonicalPath };
    }
    if (typeof rawPath !== "string") {
      throw new Error("refused: set-root share requires a path inside the verify temp area (or --clear)");
    }
    const { canonicalPath } = guardTauriInvokeRequest(
      "set_share_root",
      { path: rawPath },
      verifyDir,
      options
    );
    return { kind: "share", cmd: "set_share_root", canonicalPath };
  }
  throw new Error(`refused: unknown root kind "${kind}" (expected "dest" or "share")`);
}

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkControlAllowed,
  checkFillAllowed,
  checkSelectAllowed,
  isGuardedTauriCommand,
} from "./control-guard.mjs";
import {
  guardSetRootOp,
  guardTauriInvokeRequest,
  resolveAllowedVerifyRoot,
  validatePlannedScratchDir,
  validateVerifyDir,
} from "./root-guard.mjs";

function makeTempSandbox() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "soulsync-root-guard-test-"));
  const verifyDir = path.join(base, "soulsync-verify");
  const insideLib = path.join(verifyDir, "library");
  const insideNested = path.join(verifyDir, "shares", "crate-a");
  const outsideDir = path.join(base, "outside");
  const siblingPrefixDir = path.join(base, "soulsync-verify-other", "music");
  const fakeMusicRoot = path.join(base, "FakeMusic", "MUSIC");
  const fakeMusicSub = path.join(fakeMusicRoot, "SubDir");
  const fakeHome = path.join(base, "FakeHome");
  const fakeHomeLibrary = path.join(fakeHome, "Library");

  fs.mkdirSync(insideLib, { recursive: true });
  fs.mkdirSync(insideNested, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(siblingPrefixDir, { recursive: true });
  fs.mkdirSync(fakeMusicSub, { recursive: true });
  fs.mkdirSync(fakeHomeLibrary, { recursive: true });

  const insideFile = path.join(verifyDir, "not-a-dir.txt");
  fs.writeFileSync(insideFile, "hello");

  const escapeSymlink = path.join(verifyDir, "escape-link");
  fs.symlinkSync(outsideDir, escapeSymlink);

  const validSymlink = path.join(verifyDir, "inside-link");
  fs.symlinkSync(insideNested, validSymlink);

  const danglingSymlink = path.join(verifyDir, "dangling-link");
  fs.symlinkSync(path.join(verifyDir, "missing-target"), danglingSymlink);

  const verifyAlias = path.join(base, "verify-alias");
  fs.symlinkSync(verifyDir, verifyAlias);

  return {
    base,
    verifyDir,
    verifyAlias,
    insideLib,
    insideNested,
    insideFile,
    outsideDir,
    siblingPrefixDir,
    fakeMusicRoot,
    fakeMusicSub,
    fakeHome,
    fakeHomeLibrary,
    escapeSymlink,
    validSymlink,
    danglingSymlink,
    cleanup() {
      fs.rmSync(base, { recursive: true, force: true });
    },
  };
}

test("resolveAllowedVerifyRoot allows existing folders inside verifyDir and returns canonical paths", () => {
  const s = makeTempSandbox();
  try {
    const res1 = resolveAllowedVerifyRoot(s.insideLib, s.verifyDir, {
      musicRoot: s.fakeMusicRoot,
      realHome: s.fakeHome,
    });
    assert.equal(res1.canonicalPath, fs.realpathSync.native(s.insideLib));
    assert.equal(res1.verifyDir, fs.realpathSync.native(s.verifyDir));

    // Works through symlinked verifyDir (like macOS /var -> /private/var) and internal symlinks.
    const res2 = resolveAllowedVerifyRoot(path.join(s.verifyAlias, "shares", "crate-a"), s.verifyDir, {
      musicRoot: s.fakeMusicRoot,
      realHome: s.fakeHome,
    });
    assert.equal(res2.canonicalPath, fs.realpathSync.native(s.insideNested));

    const res3 = resolveAllowedVerifyRoot(s.validSymlink, s.verifyAlias, {
      musicRoot: s.fakeMusicRoot,
      realHome: s.fakeHome,
    });
    assert.equal(res3.canonicalPath, fs.realpathSync.native(s.insideNested));
  } finally {
    s.cleanup();
  }
});

test("resolveAllowedVerifyRoot fails closed on outside folders, escapes, traversal, files, and unresolvable paths", () => {
  const s = makeTempSandbox();
  const opts = { musicRoot: s.fakeMusicRoot, realHome: s.fakeHome };
  try {
    // Verify dir itself cannot be a library root.
    assert.throws(() => resolveAllowedVerifyRoot(s.verifyDir, s.verifyDir, opts), /inside the verify temp area/i);

    // Outside directory.
    assert.throws(() => resolveAllowedVerifyRoot(s.outsideDir, s.verifyDir, opts), /outside the verify temp area/i);

    // Sibling prefix collision (<verifyDir>-other).
    assert.throws(() => resolveAllowedVerifyRoot(s.siblingPrefixDir, s.verifyDir, opts), /outside the verify temp area/i);

    // Dot-dot traversal escaping verifyDir.
    assert.throws(
      () => resolveAllowedVerifyRoot(path.join(s.verifyDir, "..", "outside"), s.verifyDir, opts),
      /outside the verify temp area/i
    );

    // Symlink inside verifyDir pointing outside.
    assert.throws(() => resolveAllowedVerifyRoot(s.escapeSymlink, s.verifyDir, opts), /outside the verify temp area/i);

    // Non-existent path inside verifyDir fails closed (cannot resolve).
    assert.throws(
      () => resolveAllowedVerifyRoot(path.join(s.verifyDir, "does-not-exist"), s.verifyDir, opts),
      /cannot resolve/i
    );

    // Dangling symlink fails closed.
    assert.throws(() => resolveAllowedVerifyRoot(s.danglingSymlink, s.verifyDir, opts), /cannot resolve/i);

    // Regular file inside verifyDir fails closed.
    assert.throws(() => resolveAllowedVerifyRoot(s.insideFile, s.verifyDir, opts), /not a directory/i);

    // Relative, empty, whitespace, NUL, non-string paths fail closed.
    for (const bad of ["", "   ", "relative/dir", "./library", "\0/tmp", null, undefined, 42]) {
      assert.throws(() => resolveAllowedVerifyRoot(bad, s.verifyDir, opts), /refused/i);
    }

    // Invalid or unsafe verifyDir itself fails closed.
    assert.throws(() => resolveAllowedVerifyRoot(s.insideLib, "", opts), /verify temp area/i);
    assert.throws(() => resolveAllowedVerifyRoot(s.insideLib, "/", opts), /verify temp area/i);
    assert.throws(() => resolveAllowedVerifyRoot(s.insideLib, path.join(s.base, "missing-verify"), opts), /verify temp area/i);
    assert.throws(
      () => resolveAllowedVerifyRoot(s.fakeMusicRoot, s.fakeMusicRoot, opts),
      /music library/i
    );
    assert.throws(
      () => resolveAllowedVerifyRoot(s.fakeHomeLibrary, s.fakeHomeLibrary, opts),
      /real home/i
    );
  } finally {
    s.cleanup();
  }
});

test("guardTauriInvokeRequest and guardSetRootOp enforce path rules and fail closed on unknown commands", () => {
  const s = makeTempSandbox();
  const opts = { musicRoot: s.fakeMusicRoot, realHome: s.fakeHome };
  try {
    // set_library_root inside verifyDir allowed.
    const destOk = guardTauriInvokeRequest("set_library_root", { path: s.insideLib }, s.verifyDir, opts);
    assert.deepEqual(destOk, { allowed: true, canonicalPath: fs.realpathSync.native(s.insideLib) });

    // set_library_root refuses null or outside path.
    assert.throws(() => guardTauriInvokeRequest("set_library_root", { path: null }, s.verifyDir, opts), /refused/i);
    assert.throws(() => guardTauriInvokeRequest("set_library_root", { path: s.outsideDir }, s.verifyDir, opts), /outside/i);

    // set_share_root allows inside path and explicit null clear; refuses missing key or outside path.
    const shareOk = guardTauriInvokeRequest("set_share_root", { path: s.insideNested }, s.verifyDir, opts);
    assert.deepEqual(shareOk, { allowed: true, canonicalPath: fs.realpathSync.native(s.insideNested) });

    const shareClear = guardTauriInvokeRequest("set_share_root", { path: null }, s.verifyDir, opts);
    assert.deepEqual(shareClear, { allowed: true, canonicalPath: null });

    assert.throws(() => guardTauriInvokeRequest("set_share_root", {}, s.verifyDir, opts), /refused/i);
    assert.throws(() => guardTauriInvokeRequest("set_share_root", { path: s.outsideDir }, s.verifyDir, opts), /outside/i);

    // Native picker commands always refused.
    for (const blockedCmd of ["pick_folder", "plugin:dialog|open"]) {
      assert.throws(() => guardTauriInvokeRequest(blockedCmd, {}, s.verifyDir, opts), /blocked by safety guard/i);
    }

    // Unknown command fails closed.
    assert.throws(
      () => guardTauriInvokeRequest("set_custom_root", { path: s.insideLib }, s.verifyDir, opts),
      /unknown/i
    );

    // guardSetRootOp handles dest, share, share --clear, and fails closed on missing args or unknown kind.
    assert.deepEqual(
      guardSetRootOp({ kind: "dest", path: s.insideLib }, s.verifyDir, opts),
      { kind: "dest", cmd: "set_library_root", canonicalPath: fs.realpathSync.native(s.insideLib) }
    );
    assert.deepEqual(
      guardSetRootOp({ kind: "share", clear: false, path: s.insideNested }, s.verifyDir, opts),
      { kind: "share", cmd: "set_share_root", canonicalPath: fs.realpathSync.native(s.insideNested) }
    );
    assert.deepEqual(
      guardSetRootOp({ kind: "share", clear: true, path: null }, s.verifyDir, opts),
      { kind: "share", cmd: "set_share_root", canonicalPath: null }
    );
    assert.throws(
      () => guardSetRootOp({ kind: "share" }, s.verifyDir, opts),
      /refused/i
    );
    assert.throws(
      () => guardSetRootOp({ kind: "share", clear: false, path: null }, s.verifyDir, opts),
      /refused/i
    );
    assert.throws(
      () => guardSetRootOp({ kind: "unknown", path: s.insideLib }, s.verifyDir, opts),
      /unknown root kind/i
    );
  } finally {
    s.cleanup();
  }
});

test("control-guard blocks root-setting controls and unknown root commands while allowing Clear share root and normal UI", () => {
  // Guarded Tauri commands.
  assert.equal(isGuardedTauriCommand("set_library_root"), true);
  assert.equal(isGuardedTauriCommand("set_share_root"), true);
  assert.equal(isGuardedTauriCommand("pick_folder"), true);
  assert.equal(isGuardedTauriCommand("plugin:dialog|open"), true);
  // Unknown root-mutating commands fail closed.
  assert.equal(isGuardedTauriCommand("set_dest_root"), true);
  assert.equal(isGuardedTauriCommand("update_share_root"), true);
  assert.equal(isGuardedTauriCommand("apply_library_root"), true);
  assert.equal(isGuardedTauriCommand(""), true);
  // Read-only and ordinary library commands stay unblocked.
  assert.equal(isGuardedTauriCommand("list_roots"), false);
  assert.equal(isGuardedTauriCommand("get_library_root_config"), false);
  assert.equal(isGuardedTauriCommand("list_playlists"), false);
  assert.equal(isGuardedTauriCommand("rescan_library"), false);

  // Blocked controls.
  assert.equal(
    checkControlAllowed({ buttonLabel: "Choose dest root folder", buttonText: "Choose Folder..." }).allowed,
    false
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "Choose share root folder", buttonText: "Choose Folder..." }).allowed,
    false
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "Apply dest root", buttonText: "Apply" }).allowed,
    false
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "Apply share root", buttonText: "Apply" }).allowed,
    false
  );
  // Unknown button that mentions a root or sits inside a root input group fails closed.
  assert.equal(
    checkControlAllowed({ buttonLabel: "Save dest root", buttonText: "Save" }).allowed,
    false
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "", buttonText: "Apply", insideRootGroup: true }).allowed,
    false
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "", buttonText: "Change…", insideRootGroup: true }).allowed,
    false
  );

  // Allowed controls: Clear share root and normal navigation / playback.
  assert.equal(
    checkControlAllowed({ buttonLabel: "Clear share root", buttonText: "Clear", insideRootGroup: true }).allowed,
    true
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "All Playlists", buttonText: "All Playlists" }).allowed,
    true
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "Mute", buttonText: "" }).allowed,
    true
  );
  assert.equal(
    checkControlAllowed({ buttonLabel: "", buttonText: "Rescan" }).allowed,
    true
  );
  // Built-in engine switch is allowed while library root controls remain blocked.
  assert.equal(
    checkControlAllowed({
      buttonLabel: "Built-in engine (experimental)",
      buttonText: "",
    }).allowed,
    true
  );
  assert.equal(
    checkControlAllowed({
      buttonLabel: "Library root switch",
      buttonText: "",
      insideRootGroup: true,
    }).allowed,
    false
  );
  const pageClientSrc = fs.readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "page-client.js"),
    "utf8"
  );
  assert.match(pageClientSrc, /\[role=switch\]/);

  // Fill guard: refuses read-only, disabled, and root fields; allows normal fields.
  assert.equal(checkFillAllowed({ readOnly: true, id: "desktop-dest-root" }).allowed, false);
  assert.equal(checkFillAllowed({ readOnly: false, id: "desktop-share-root", associatedLabel: "Share Root (Optional)" }).allowed, false);
  assert.equal(checkFillAllowed({ readOnly: false, id: "custom-root", associatedLabel: "Dest Root" }).allowed, false);
  assert.equal(checkFillAllowed({ readOnly: false, disabled: true, id: "filter" }).allowed, false);
  assert.equal(
    checkFillAllowed({
      readOnly: false,
      disabled: false,
      id: "",
      placeholder: "Filter tracks in crate...",
    }).allowed,
    true
  );
});

test("root-guard uses on-disk case canonicalization for music folder and inside root checks", () => {
  const s = makeTempSandbox();
  const opts = { musicRoot: s.fakeMusicRoot, realHome: s.fakeHome };
  try {
    const wrongCaseMusicSub = path.join(s.base, "fakemusic", "music", "subdir");
    const wrongCaseHomeLibrary = path.join(s.base, "fakehome", "library");
    const wrongCaseInside = path.join(s.base, "SOULSYNC-VERIFY", "LIBRARY");
    const wrongCaseVerifyDir = path.join(s.base, "SOULSYNC-VERIFY");

    if (fs.existsSync(wrongCaseMusicSub)) {
      // Wrong-case spelling of a folder inside the music library must be refused.
      assert.throws(
        () => validateVerifyDir(wrongCaseMusicSub, opts),
        /music library/i
      );
      assert.throws(
        () => resolveAllowedVerifyRoot(wrongCaseMusicSub, s.verifyDir, opts),
        /outside the verify temp area/i
      );
      // Wrong-case spelling of real ~/Library must also be refused.
      assert.throws(
        () => validateVerifyDir(wrongCaseHomeLibrary, opts),
        /real home/i
      );
      // Wrong-case spelling of a valid inside folder resolves to its on-disk canonical case.
      const res = resolveAllowedVerifyRoot(wrongCaseInside, s.verifyDir, opts);
      assert.equal(res.canonicalPath, fs.realpathSync.native(s.insideLib));
      // Wrong-case spelling of the verifyDir itself is still refused as not strictly inside.
      assert.throws(
        () => resolveAllowedVerifyRoot(wrongCaseVerifyDir, s.verifyDir, opts),
        /inside the verify temp area/i
      );
    }
  } finally {
    s.cleanup();
  }
});

test("pinned verifyDir fails closed when verifyDir is swapped for a symlink after startup", () => {
  const s = makeTempSandbox();
  const opts = { musicRoot: s.fakeMusicRoot, realHome: s.fakeHome };
  try {
    const pinnedVerifyDir = validateVerifyDir(s.verifyDir, opts);
    const pinnedOpts = { ...opts, pinnedVerifyDir };

    // Before swap, guarded commands inside verifyDir pass.
    assert.deepEqual(
      guardTauriInvokeRequest("set_library_root", { path: s.insideLib }, s.verifyDir, pinnedOpts),
      { allowed: true, canonicalPath: fs.realpathSync.native(s.insideLib) }
    );
    assert.deepEqual(
      guardSetRootOp({ kind: "share", clear: false, path: s.insideNested }, s.verifyDir, pinnedOpts),
      { kind: "share", cmd: "set_share_root", canonicalPath: fs.realpathSync.native(s.insideNested) }
    );

    // Move verifyDir aside and replace it with a symlink pointing to an outside folder.
    const movedVerifyDir = path.join(s.base, "soulsync-verify.moved");
    const outsideSub = path.join(s.outsideDir, "SubCrate");
    fs.mkdirSync(outsideSub, { recursive: true });
    fs.renameSync(s.verifyDir, movedVerifyDir);
    fs.symlinkSync(s.outsideDir, s.verifyDir);

    assert.throws(() => validateVerifyDir(s.verifyDir, pinnedOpts), /changed after startup/i);
    assert.throws(
      () =>
        guardTauriInvokeRequest(
          "set_library_root",
          { path: path.join(s.verifyDir, "SubCrate") },
          s.verifyDir,
          pinnedOpts
        ),
      /changed after startup/i
    );
    assert.throws(
      () => guardTauriInvokeRequest("set_share_root", { path: null }, s.verifyDir, pinnedOpts),
      /changed after startup/i
    );
    assert.throws(
      () =>
        guardSetRootOp(
          { kind: "dest", path: path.join(s.verifyDir, "SubCrate") },
          s.verifyDir,
          pinnedOpts
        ),
      /changed after startup/i
    );

    // Invalid pinnedVerifyDir fails closed.
    for (const badPinned of ["", "relative/path", "\0/tmp", null]) {
      assert.throws(
        () => validateVerifyDir(movedVerifyDir, { ...opts, pinnedVerifyDir: badPinned }),
        /pinned verify temp area/i
      );
    }
  } finally {
    s.cleanup();
  }
});

test("validatePlannedScratchDir checks nearest existing ancestor and up.sh refuses unsafe paths before mkdir or rm", () => {
  const s = makeTempSandbox();
  const opts = { musicRoot: s.fakeMusicRoot, realHome: s.fakeHome };
  try {
    // Safe existing and planned (not-yet-created) scratch folders pass.
    assert.equal(
      validatePlannedScratchDir(s.verifyDir, opts),
      fs.realpathSync.native(s.verifyDir)
    );
    const plannedSafe = path.join(s.base, "fresh-verify", "nested");
    assert.equal(
      validatePlannedScratchDir(plannedSafe, opts),
      path.join(fs.realpathSync.native(s.base), "fresh-verify", "nested")
    );

    // Symlink to music library or real ~/Library is refused, including non-existent children.
    const musicLink = path.join(s.base, "link-to-music");
    const homeLibLink = path.join(s.base, "link-to-home-lib");
    fs.symlinkSync(s.fakeMusicRoot, musicLink);
    fs.symlinkSync(s.fakeHomeLibrary, homeLibLink);

    assert.throws(() => validatePlannedScratchDir(musicLink, opts), /music library/i);
    assert.throws(
      () => validatePlannedScratchDir(path.join(musicLink, "new-sub"), opts),
      /music library/i
    );
    assert.throws(() => validatePlannedScratchDir(homeLibLink, opts), /real home/i);
    assert.throws(
      () => validatePlannedScratchDir(path.join(homeLibLink, "new-sub"), opts),
      /real home/i
    );

    // Wrong-case spellings of music library and ~/Library are refused even when child does not exist.
    const wrongCaseMusicPlanned = path.join(s.base, "fakemusic", "music", "not-created-yet");
    const wrongCaseHomeLibPlanned = path.join(s.base, "fakehome", "library", "not-created-yet");
    if (fs.existsSync(path.join(s.base, "fakemusic", "music"))) {
      assert.throws(() => validatePlannedScratchDir(wrongCaseMusicPlanned, opts), /music library/i);
      assert.throws(() => validatePlannedScratchDir(wrongCaseHomeLibPlanned, opts), /real home/i);
    }

    // Dangling symlink, existing regular file, relative, empty, root, and non-existent `..` fail closed.
    assert.throws(() => validatePlannedScratchDir(s.danglingSymlink, opts), /symlink/i);
    assert.throws(() => validatePlannedScratchDir(s.insideFile, opts), /not a directory/i);
    assert.throws(
      () => validatePlannedScratchDir(path.join(s.insideFile, "child"), opts),
      /not a directory/i
    );
    assert.throws(
      () => validatePlannedScratchDir(`${s.base}/missing/../x`, opts),
      /\.\./
    );
    for (const bad of ["", "   ", "/", "relative/verify", "\0/tmp"]) {
      assert.throws(() => validatePlannedScratchDir(bad, opts), /refused/i);
    }

    // up.sh runs this pre-check before mkdir or rm: a dangling symlink SOULSYNC_VERIFY_DIR fails
    // immediately without creating the target or touching any files.
    const upSh = path.join(path.dirname(fileURLToPath(import.meta.url)), "up.sh");
    const danglingTarget = path.join(s.base, "should-never-be-created");
    const danglingVerify = path.join(s.base, "dangling-verify");
    fs.symlinkSync(danglingTarget, danglingVerify);
    assert.throws(
      () =>
        execFileSync("bash", [upSh, "--no-build"], {
          env: {
            ...process.env,
            SOULSYNC_VERIFY_DIR: danglingVerify,
          },
          stdio: "pipe",
        }),
      (err) => err && err.status !== 0
    );
    assert.equal(fs.existsSync(danglingTarget), false);
  } finally {
    s.cleanup();
  }
});

test("control-guard allows Phase 3 engine commands, controls, fills, and selects while blocking root targets", () => {
  // Phase 3 sync engine Tauri commands must pass unblocked.
  for (const allowedCmd of [
    "list_sources",
    "create_source",
    "update_source",
    "delete_source",
    "sync_source",
    "get_source_songs",
    "manual_search_song",
    "browse_peer_folder",
    "enqueue_search_result",
    "enqueue_peer_folder",
    "get_engine_status",
    "get_engine_settings",
    "set_built_in_engine",
    "get_soulseek_account_status",
    "set_soulseek_credentials",
  ]) {
    assert.equal(isGuardedTauriCommand(allowedCmd), false, `expected ${allowedCmd} to be allowed`);
  }

  // Sensitive root and dialog commands stay guarded.
  for (const guardedCmd of [
    "set_library_root",
    "set_share_root",
    "pick_folder",
    "plugin:dialog|open",
    "reset_library_root",
  ]) {
    assert.equal(isGuardedTauriCommand(guardedCmd), true, `expected ${guardedCmd} to be guarded`);
  }

  // Phase 3 engine page UI controls must pass.
  for (const control of [
    { buttonLabel: "Sources", buttonText: "Sources" },
    { buttonText: "Add Source" },
    { buttonText: "Add First Source" },
    { buttonText: "Text File List" },
    { buttonText: "Edit" },
    { buttonText: "Save Changes" },
    { buttonText: "Delete" },
    { buttonText: "Delete Source" },
    { buttonText: "Sync source" },
    { buttonText: "Disable" },
    { buttonText: "Enable" },
    { buttonText: "Filter" },
    { buttonText: "Search" },
    { buttonText: "Search Soulseek" },
    { buttonText: "Back to Source" },
    { buttonLabel: "Explore peer's full folder", buttonText: "Folder" },
    { buttonText: "Enqueue" },
    { buttonText: "Download Entire Album Folder (3)" },
    { buttonText: "Download This File" },
    { buttonLabel: "Close folder explorer", buttonText: "" },
    { buttonLabel: "Close modal", buttonText: "" },
  ]) {
    assert.equal(
      checkControlAllowed(control).allowed,
      true,
      `expected control ${JSON.stringify(control)} to be allowed`
    );
  }

  // Phase 3 form fills pass while group-scoped root fills fail closed.
  for (const field of [
    { id: "songs-textarea", associatedLabel: "Entries (one per line)" },
    { id: "source-name", associatedLabel: "Crate / Source Name", placeholder: "e.g. Late Night House" },
    { placeholder: "Search title or artist..." },
    { placeholder: "Override Soulseek search query (e.g. Artist Title FLAC)..." },
  ]) {
    assert.equal(
      checkFillAllowed(field).allowed,
      true,
      `expected fill ${JSON.stringify(field)} to be allowed`
    );
  }
  assert.equal(checkFillAllowed({ id: "plain", insideRootGroup: true }).allowed, false);

  // checkSelectAllowed allows engine selects and blocks disabled and root selects.
  assert.equal(checkSelectAllowed({ label: "Filter by status" }).allowed, true);
  assert.equal(checkSelectAllowed({ label: "Sort search results" }).allowed, true);
  assert.equal(checkSelectAllowed({ disabled: true, label: "Filter by status" }).allowed, false);
  assert.equal(checkSelectAllowed({ id: "dest-root-mode", label: "Dest root" }).allowed, false);
  assert.equal(checkSelectAllowed({ associatedLabel: "Share root preset" }).allowed, false);
  assert.equal(checkSelectAllowed({ id: "plain", insideRootGroup: true }).allowed, false);
});

test("control-guard allows Phase 4 source and provider commands and controls while staying fail-closed", () => {
  for (const cmd of [
    "probe_source",
    "get_song_tracklist",
    "get_provider_credentials_status",
    "set_anthropic_api_key",
    "set_discogs_token",
    "set_spotify_app_credentials",
    "start_spotify_auth",
    "complete_spotify_auth_url",
    "cancel_spotify_auth",
    "disconnect_spotify",
  ]) {
    // A guarded command also gets its arguments written to drive-log.jsonl, so a secret setter
    // must never become one.
    assert.equal(isGuardedTauriCommand(cmd), false, `expected ${cmd} to be allowed`);
  }
  for (const cmd of ["set_share_root", "pick_folder"]) {
    assert.equal(isGuardedTauriCommand(cmd), true, `expected ${cmd} to be guarded`);
  }

  for (const control of [
    { buttonText: "YouTube Playlist Sync tracks from a public YouTube playlist" },
    {
      buttonText:
        "Spotify Playlist A playlist you own or collaborate on. Other users' public playlists and Spotify editorial playlists are unavailable in Spotify Development Mode.",
    },
    { buttonText: "Discogs Collection / Wantlist Sync full albums from a Discogs user" },
    { targetLabel: "Collection — albums you own" },
    { targetLabel: "Wantlist — albums you want" },
    { buttonText: "Fetch playlist name" },
    { buttonText: "Sync source" },
    // A click on a Discogs release row expands its tracklist.
    { buttonText: "Untrue Burial New — 6 Dec Search" },
    { buttonLabel: "Save Anthropic API key", buttonText: "Save" },
    { buttonLabel: "Clear Anthropic API key", buttonText: "Clear" },
    { buttonLabel: "Save Discogs token", buttonText: "Save" },
    { buttonLabel: "Clear Discogs token", buttonText: "Clear" },
    { buttonLabel: "Save Spotify app credentials", buttonText: "Save" },
    { buttonLabel: "Clear Spotify app credentials", buttonText: "Clear" },
    { buttonText: "Connect Spotify" },
    { buttonText: "Disconnect Spotify" },
    { buttonLabel: "Finish Spotify sign-in", buttonText: "Finish" },
    { buttonLabel: "Cancel Spotify sign-in", buttonText: "Cancel" },
  ]) {
    assert.equal(checkControlAllowed(control).allowed, true, `expected ${JSON.stringify(control)} to be allowed`);
  }
  for (const control of [
    { buttonText: "Choose Folder..." },
    { buttonText: "Save", insideRootGroup: true },
  ]) {
    assert.equal(checkControlAllowed(control).allowed, false, `expected ${JSON.stringify(control)} to be blocked`);
  }

  for (const id of [
    "source-playlist-url",
    "discogs-username",
    "anthropic-api-key",
    "discogs-token",
    "spotify-client-id",
    "spotify-client-secret",
    "spotify-redirect-url",
  ]) {
    assert.equal(checkFillAllowed({ id }).allowed, true, `expected fill of #${id} to be allowed`);
  }
  assert.equal(checkFillAllowed({ id: "discogs-token", insideRootGroup: true }).allowed, false);
});

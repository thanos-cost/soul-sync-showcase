#!/usr/bin/env bash
# Read-only health check: is the running session worth driving, and is it isolated?
# Usage:
#   doctor.sh                       check the running session from state.env
#   doctor.sh --check-data-dir <p>  read-only safety check of a test data folder before launch
# Exit 0 when every check passes.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

CHECK_ONLY_DATA_DIR=""
if [ "$#" -gt 0 ]; then
  case "$1" in
    --check-data-dir)
      [ "$#" -eq 2 ] && [ -n "$2" ] || die "--check-data-dir requires a path argument"
      CHECK_ONLY_DATA_DIR="$2"
      ;;
    --check-data-dir=*)
      [ "$#" -eq 1 ] || die "unexpected extra arguments after $1"
      CHECK_ONLY_DATA_DIR="${1#--check-data-dir=}"
      [ -n "$CHECK_ONLY_DATA_DIR" ] || die "--check-data-dir requires a path argument"
      ;;
    *)
      die "unknown option $1"
      ;;
  esac
fi

fail=0
ok() { echo "ok:   $*"; }
bad() { echo "FAIL: $*"; fail=1; }

if [ -n "$CHECK_ONLY_DATA_DIR" ]; then
  check_out="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, isoHome, libraryDir, realHome, musicRoot] = process.argv.slice(1);
    const { checkTestDataSafety } = await import(pathToFileURL(guardPath).href);
    try {
      const res = checkTestDataSafety(dataDir, {
        isoHome,
        libraryDir,
        realHome,
        musicRoot,
      });
      if (res.db.exists) {
        if (res.db.filesCount > 0 && (!res.db.hasSettingsTable || res.db.settingsCount === 0)) {
          console.log(`bad\trefused: ${res.dataDir}/library.db has ${res.db.filesCount} files row(s) with an empty or missing settings table`);
        } else {
          console.log(`ok\ttest data folder safe (${res.dataDir}/library.db: ${res.db.filesCount} files, ${res.db.settingsCount} settings)`);
        }
      } else {
        console.log(`ok\ttest data folder safe (${res.dataDir}: fresh, no library.db yet)`);
      }
    } catch (err) {
      console.log(`bad\t${err && err.message ? err.message : err}`);
    }
  ' "$SCRIPTS/test-data-guard.mjs" "$CHECK_ONLY_DATA_DIR" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT" 2>&1 || printf 'bad\tfailed to inspect test data folder\n')"
  while IFS=$'\t' read -r kind msg; do
    [ -n "$kind" ] || continue
    if [ "$kind" = "ok" ]; then ok "$msg"; else bad "$msg"; fi
  done <<< "$check_out"
  exit $fail
fi

load_state

TEST_DATA_MODE="${TEST_DATA_MODE:-0}"
DATA_DIR="${DATA_DIR:-}"
SLSKD_BIN_OVERRIDE="${SLSKD_BIN_OVERRIDE:-}"
STUB_SLSKD="${STUB_SLSKD:-0}"
BACKGROUND="${BACKGROUND:-0}"
FRESH_INSTALL="${FRESH_INSTALL:-0}"
# The dest root up.sh kept or set. Sessions started before up.sh recorded it use the test library.
# After --fresh-install it is empty: the app has none until onboarding sets one.
DEST_ROOT="${DEST_ROOT-$LIBRARY_DIR}"

status="$(curl -sf "http://127.0.0.1:$CTL_PORT/status" || true)"
window_state="$(node -e '
  try { const w = JSON.parse(process.argv[1])?.app?.window; if (typeof w === "string") process.stdout.write(w); } catch {}
' "$status")"
# A --background launch has no window and so no page. The page checks wait until a window is open.
page_checks=1
if [ "$BACKGROUND" = "1" ] && [ "$window_state" = "closed" ]; then
  page_checks=0
fi
# The dest root may be unset after --fresh-install (onboarding sets it), and in a background launch
# while no window is open (setting it takes a page). Once set it is still checked.
allow_unset_dest_root=0
if [ "$FRESH_INSTALL" = "1" ] || [ "$page_checks" = "0" ]; then allow_unset_dest_root=1; fi
pid_matches "$SERVER_PID" "$SCRIPTS/server.mjs" && ok "server pid $SERVER_PID alive" || bad "server pid $SERVER_PID not running"
pid_matches "$APP_PID" "$APP_BIN" && ok "app pid $APP_PID alive ($APP_BIN)" || bad "app pid $APP_PID not running"

vite_owner="$(lsof -nP -t -iTCP:$VITE_PORT -sTCP:LISTEN 2>/dev/null | head -1 || true)"
[ "$vite_owner" = "$SERVER_PID" ] && ok "port $VITE_PORT owned by our server" || bad "port $VITE_PORT owned by pid '${vite_owner:-none}', not $SERVER_PID"

snap_owner="$(lsof -nP -t -iTCP:"$SNAP_PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)"
[ "$snap_owner" = "$APP_PID" ] && ok "snapshot hook listening on $SNAP_PORT" || bad "snapshot hook not listening on $SNAP_PORT (release build, or hook failed?)"

if [ "$TEST_DATA_MODE" = "1" ]; then
  [ -f "$DATA_DIR/caches/library_cache.db" ] && ok "cache DB is in test data folder ($DATA_DIR/caches/library_cache.db)" \
    || bad "no cache DB under $DATA_DIR/caches/library_cache.db (is the app writing elsewhere?)"

  [ ! -e "$ISO_CACHE_DIR/library_cache.db" ] && ok "isolated HOME has no library_cache.db" \
    || bad "unexpected library_cache.db inside $ISO_CACHE_DIR during test data mode"

  if [ -n "$SLSKD_BIN_OVERRIDE" ]; then
    [ -x "$SLSKD_BIN_OVERRIDE" ] && ok "SOULSYNC_SLSKD_BIN is executable ($SLSKD_BIN_OVERRIDE)" \
      || bad "SOULSYNC_SLSKD_BIN is missing or not executable ($SLSKD_BIN_OVERRIDE)"
    if [ "$STUB_SLSKD" = "1" ]; then
      # No real slskd, so no Soulseek login can be made with the credentials this run enters.
      [ "$(cat "$SLSKD_BIN_OVERRIDE" 2>/dev/null)" = "$(printf '#!/bin/sh\nexit 1')" ] \
        && ok "slskd is the stub: it exits 1 at once and opens no connection" \
        || bad "--stub-slskd was given, but $SLSKD_BIN_OVERRIDE is not the stub"
    fi
  else
    [ -x "$TARGET_DIR/slskd-helper/slskd" ] && ok "staged slskd helper present ($TARGET_DIR/slskd-helper/slskd)" \
      || bad "staged slskd helper missing at $TARGET_DIR/slskd-helper/slskd"
  fi

  db_check="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, verifyDir, isoHome, libraryDir, realHome, musicRoot, expectedDestRoot, allowUnset] = process.argv.slice(1);
    const { checkTestDataSafety } = await import(pathToFileURL(guardPath).href);
    try {
      const res = checkTestDataSafety(dataDir, {
        verifyDir,
        isoHome,
        libraryDir,
        realHome,
        musicRoot,
        requirePopulatedSettings: true,
        expectedDestRoot,
        // A fresh install has no dest root until onboarding sets it. Once set it is still checked.
        allowUnsetDestRoot: allowUnset === "1",
      });
      console.log(`ok\ttest data app DB safe (${res.dataDir}/library.db: ${res.db.filesCount} files, ${res.db.settingsCount} settings)`);
    } catch (err) {
      console.log(`bad\t${err && err.message ? err.message : err}`);
    }
  ' "$SCRIPTS/test-data-guard.mjs" "$DATA_DIR" "$VERIFY_DIR" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT" "${DEST_ROOT:-$LIBRARY_DIR}" "$allow_unset_dest_root" 2>&1 || printf 'bad\tfailed to inspect test data app DB\n')"
  while IFS=$'\t' read -r kind msg; do
    [ -n "$kind" ] || continue
    if [ "$kind" = "ok" ]; then ok "$msg"; else bad "$msg"; fi
  done <<< "$db_check"
else
  [ -f "$ISO_CACHE_DIR/library_cache.db" ] && ok "cache DB is in the isolated HOME" \
    || bad "no cache DB under $ISO_CACHE_DIR (is the app writing elsewhere?)"

  iso_db_check="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dbPath, musicRoot] = process.argv.slice(1);
    const { inspectAppDatabase, pathHitsMusicRoot } = await import(pathToFileURL(guardPath).href);
    try {
      const db = inspectAppDatabase(dbPath);
      if (!db.exists) {
        console.log(`bad\tisolated app DB missing at ${dbPath}`);
      } else if (db.filesCount > 0 && (!db.hasSettingsTable || db.settingsCount === 0)) {
        console.log(`bad\tisolated app DB ${dbPath} has ${db.filesCount} files rows with an empty settings table`);
      } else if (db.destRoot && pathHitsMusicRoot(db.destRoot, musicRoot)) {
        console.log(`bad\tisolated app DB dest_root references ${musicRoot}: ${db.destRoot}`);
      } else if (db.shareRoot && pathHitsMusicRoot(db.shareRoot, musicRoot)) {
        console.log(`bad\tisolated app DB share_root references ${musicRoot}: ${db.shareRoot}`);
      } else {
        console.log(`ok\tisolated app DB safe (${db.filesCount} files, ${db.settingsCount} settings)`);
      }
    } catch (err) {
      console.log(`bad\t${err && err.message ? err.message : err}`);
    }
  ' "$SCRIPTS/test-data-guard.mjs" "$ISO_DATA_DIR/library.db" "$MUSIC_ROOT" 2>&1 || printf 'bad\tfailed to inspect isolated app DB\n')"
  while IFS=$'\t' read -r kind msg; do
    [ -n "$kind" ] || continue
    if [ "$kind" = "ok" ]; then ok "$msg"; else bad "$msg"; fi
  done <<< "$iso_db_check"
fi

if [ "$page_checks" = "0" ]; then
  ok "background launch: status reports window: closed, so the page checks wait for drive.mjs tray open"
else
  [[ "$status" == *'"tauri":true'* ]] && ok "page connected inside Tauri" || bad "page not connected (status: ${status:-none}, window: ${window_state:-unknown})"
  [[ "$status" == *'"invokeGuarded":true'* ]] && ok "Tauri root guard active in page" || bad "Tauri root guard is not active in page"
fi

limit_check="$(node -e '
  const fs = require("node:fs");
  const [rawStatus, verifyDir] = process.argv.slice(1);
  let parsed;
  try { parsed = JSON.parse(rawStatus); } catch { parsed = null; }
  let expectedLimit;
  try { expectedLimit = fs.realpathSync.native(verifyDir); } catch { expectedLimit = null; }
  const limit = parsed && parsed.app && parsed.app.verify_root_limit;
  if (!expectedLimit) {
    console.log(`bad\tverify temp area cannot be canonicalized: ${verifyDir}`);
  } else if (!limit || typeof limit !== "object") {
    console.log("bad\trunning app did not report backend verify root limit status");
  } else if (limit.active === true && limit.status === "active" && limit.limit === expectedLimit) {
    console.log(`ok\tbackend verify root limit active (${limit.limit})`);
  } else {
    console.log(`bad\tbackend verify root limit not active for ${expectedLimit} (got ${JSON.stringify(limit)})`);
  }
' "$status" "$VERIFY_DIR" 2>&1 || printf 'bad\tfailed to validate backend verify root limit status\n')"
while IFS=$'\t' read -r kind msg; do
  [ -n "$kind" ] || continue
  if [ "$kind" = "ok" ]; then ok "$msg"; else bad "$msg"; fi
done <<< "$limit_check"

# Ask the real Rust command which library roots the app is using. Needs a page.
root_check=""
if [ "$page_checks" = "1" ]; then
root_json="$(node "$SCRIPTS/drive.mjs" eval 'return await window.__TAURI_INTERNALS__.invoke("get_library_root_config")' 2>&1 || true)"
root_check="$(node -e '
  const fs = require("node:fs");
  const [raw, expectedLib, musicRoot, freshInstall] = process.argv.slice(1);
  const out = [];
  const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const realOrNull = (p) => {
    if (typeof p !== "string" || !p) return null;
    try { return fs.realpathSync.native(p); } catch { return null; }
  };
  const musicRoots = [musicRoot];
  const musicReal = realOrNull(musicRoot);
  if (musicReal && musicReal !== musicRoot) musicRoots.push(musicReal);
  const hitsMusicRoot = (p) => {
    if (typeof p !== "string" || !p) return false;
    return musicRoots.some((mr) => p === mr || p.startsWith(mr + "/") || p.includes(mr));
  };

  let musicLeak = musicRoots.some((mr) => raw.includes(mr));
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof parsed.error === "string") {
    out.push(["bad", `get_library_root_config failed or returned invalid JSON: ${oneLine(raw)}`]);
  } else {
    const expectedReal = realOrNull(expectedLib);
    const destRoot = parsed.dest_root;
    const destReal = realOrNull(destRoot);
    const shareRoot = parsed.share_root;
    const shareReal = realOrNull(shareRoot);

    if (hitsMusicRoot(destRoot) || hitsMusicRoot(destReal) || hitsMusicRoot(shareRoot) || hitsMusicRoot(shareReal)) {
      musicLeak = true;
    }

    if ((typeof destRoot !== "string" || !destRoot) && freshInstall === "1") {
      out.push(["ok", "app dest_root is unset (fresh install: onboarding sets it)"]);
    } else if (typeof destRoot !== "string" || !destRoot) {
      out.push(["bad", `app dest_root is unset (expected ${expectedReal || expectedLib})`]);
    } else if (!expectedReal) {
      out.push(["bad", `expected dest root cannot be canonicalized: ${expectedLib}`]);
    } else if (!destReal) {
      out.push(["bad", `app dest_root does not exist on disk: ${oneLine(destRoot)} (expected ${expectedReal})`]);
    } else if (destReal === expectedReal) {
      out.push(["ok", `app dest_root is ${destReal}`]);
    } else {
      out.push(["bad", `app dest_root is ${destReal} (raw: ${oneLine(destRoot)}), expected ${expectedReal}`]);
    }

    if (freshInstall === "1" && (typeof destRoot !== "string" || !destRoot)) {
      // No dest root, so nothing to be available.
    } else if (parsed.dest_available === true) {
      out.push(["ok", "app dest_available is true"]);
    } else {
      out.push(["bad", `app dest_available is ${JSON.stringify(parsed.dest_available)} (expected true)`]);
    }
  }

  if (musicLeak) {
    out.push(["bad", `APP IS POINTED AT THE MUSIC LIBRARY (${musicRoot}). Run down.sh now.`]);
  }

  for (const [kind, msg] of out) {
    process.stdout.write(`${kind}\t${msg}\n`);
  }
' "$root_json" "${DEST_ROOT:-$LIBRARY_DIR}" "$MUSIC_ROOT" "$FRESH_INSTALL" 2>&1 || printf 'bad\tfailed to validate get_library_root_config output\n')"
fi

while IFS=$'\t' read -r kind msg; do
  [ -n "$kind" ] || continue
  if [ "$kind" = "ok" ]; then
    ok "$msg"
  else
    bad "$msg"
  fi
done <<< "$root_check"

# Environment, log lines, single-instance socket, and lsof over the app and its children.
isolation_status=0
isolation="$(node "$SCRIPTS/process-isolation-cli.mjs" check "$VERIFY_DIR" 2>&1)" || isolation_status=$?
while IFS=$'\t' read -r kind msg; do
  [ -n "$kind" ] || continue
  if [ "$kind" = "ok" ]; then ok "$msg"; else bad "${msg:-$kind}"; fi
done <<< "$isolation"
[ "$isolation_status" -eq 0 ] || fail=1

exit $fail

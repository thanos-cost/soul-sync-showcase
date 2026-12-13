#!/usr/bin/env bash
# Start an isolated SoulSync debug app for verification.
# Usage:
#   up.sh [--fresh-library] [--no-build] [--test-data [--data-dir <path>]]
#         [--background] [--fresh-install] [--stub-slskd]
#   up.sh --second-instance [--background]
#   up.sh --relaunch-app
# --background launches the app with --background: the tray only, no window, so no page connects.
# --fresh-install (with --test-data --data-dir <new scratch folder>) leaves the dest root unset, so
#   onboarding shows. --stub-slskd makes SOULSYNC_SLSKD_BIN a stub that exits 1 at once, so fake
#   Soulseek credentials never reach a Soulseek server.
# Prints the evidence folder on success. Stop it with down.sh.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

FRESH_LIBRARY=0
BUILD=1
TEST_DATA_MODE=0
CLI_DATA_DIR=""
SECOND_INSTANCE=0
RELAUNCH_APP=0
BACKGROUND=0
FRESH_INSTALL=0
STUB_SLSKD=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --fresh-library)
      FRESH_LIBRARY=1
      shift
      ;;
    --no-build)
      BUILD=0
      shift
      ;;
    --test-data)
      TEST_DATA_MODE=1
      shift
      ;;
    --data-dir)
      [ "$#" -ge 2 ] || die "--data-dir requires a path argument"
      [ -n "$2" ] || die "--data-dir requires a non-empty path argument"
      CLI_DATA_DIR="$2"
      shift 2
      ;;
    --data-dir=*)
      CLI_DATA_DIR="${1#--data-dir=}"
      [ -n "$CLI_DATA_DIR" ] || die "--data-dir requires a non-empty path argument"
      shift
      ;;
    --second-instance)
      SECOND_INSTANCE=1
      shift
      ;;
    --relaunch-app)
      RELAUNCH_APP=1
      shift
      ;;
    --background)
      BACKGROUND=1
      shift
      ;;
    --fresh-install)
      FRESH_INSTALL=1
      shift
      ;;
    --stub-slskd)
      STUB_SLSKD=1
      shift
      ;;
    *)
      die "unknown option $1"
      ;;
  esac
done

if [ "$SECOND_INSTANCE" = 1 ] && [ "$RELAUNCH_APP" = 1 ]; then
  die "--second-instance and --relaunch-app cannot be combined"
fi
if [ "$SECOND_INSTANCE" = 1 ] || [ "$RELAUNCH_APP" = 1 ]; then
  if [ "$TEST_DATA_MODE" = 1 ] || [ -n "$CLI_DATA_DIR" ] || [ "$FRESH_LIBRARY" = 1 ] \
    || [ "$FRESH_INSTALL" = 1 ] || [ "$STUB_SLSKD" = 1 ]; then
    die "--second-instance and --relaunch-app reuse the active session from $STATE_FILE and cannot be combined with --test-data, --data-dir, --fresh-library, --fresh-install, or --stub-slskd"
  fi
fi
if [ "$RELAUNCH_APP" = 1 ] && [ "$BACKGROUND" = 1 ]; then
  die "--relaunch-app keeps the session's launch mode and cannot be combined with --background"
fi
if [ -n "$CLI_DATA_DIR" ] && [ "$TEST_DATA_MODE" != 1 ]; then
  die "--data-dir requires --test-data"
fi
if [ "$FRESH_INSTALL" = 1 ] && { [ "$TEST_DATA_MODE" != 1 ] || [ -z "$CLI_DATA_DIR" ]; }; then
  die "--fresh-install requires --test-data and --data-dir <new scratch folder>"
fi
if [ "$STUB_SLSKD" = 1 ] && [ -n "${SOULSYNC_SLSKD_BIN:-}" ]; then
  die "--stub-slskd cannot be combined with SOULSYNC_SLSKD_BIN: unset it, so no real slskd is chosen by accident"
fi
# A fresh install never runs on the shared test data folder (it holds the owner's Soulseek login)
# and never on a folder that already holds files. Checked before up.sh creates anything.
if [ "$FRESH_INSTALL" = 1 ]; then
  node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, isoHome, libraryDir, realHome, musicRoot] = process.argv.slice(1);
    const { assertFreshInstallDataDir } = await import(pathToFileURL(guardPath).href);
    try {
      assertFreshInstallDataDir(dataDir, { isoHome, libraryDir, realHome, musicRoot });
    } catch (err) {
      console.error("error: " + (err && err.message ? err.message : err));
      process.exit(1);
    }
  ' "$SCRIPTS/test-data-guard.mjs" "$CLI_DATA_DIR" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT" \
    || exit 1
fi

# detach starts each process in its own session, so it survives the shell that ran up.sh.
detach() { exec perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV or die "exec: $!"' "$@"; }

write_state() {
  {
    write_env_var RUN_ID "$RUN_ID"
    write_env_var EVIDENCE_DIR "$EVIDENCE_DIR"
    write_env_var SERVER_PID "$SERVER_PID"
    write_env_var APP_PID "${APP_PID:-}"
    write_env_var CTL_PORT "$CTL_PORT"
    write_env_var SNAP_PORT "$SNAP_PORT"
    write_env_var APP_BIN "$APP_BIN"
    write_env_var TARGET_DIR "$TARGET_DIR"
    write_env_var TEST_DATA_MODE "${TEST_DATA_MODE:-0}"
    write_env_var DATA_DIR "${DATA_DIR:-}"
    # Empty on purpose after --fresh-install: the dest root is unset.
    write_env_var DEST_ROOT "${DEST_ROOT-$LIBRARY_DIR}"
    write_env_var SLSKD_BIN_OVERRIDE "${SLSKD_BIN_OVERRIDE:-}"
    write_env_var STUB_SLSKD "${STUB_SLSKD:-0}"
    write_env_var BACKGROUND "${BACKGROUND:-0}"
    write_env_var FRESH_INSTALL "${FRESH_INSTALL:-0}"
  } > "$STATE_FILE"
}

# What the app was started with, for the isolation check. $1 is its pid.
record_launch() {
  node "$SCRIPTS/process-isolation-cli.mjs" record-launch "$VERIFY_DIR" "$1" "${APP_ENV_ARGS[@]}" \
    || die "could not record the launch for the isolation check; run down.sh"
}

validate_test_data_folder() {
  local raw_dir="$1"
  assert_scratch_path "$raw_dir"
  node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, isoHome, libraryDir, realHome, musicRoot] = process.argv.slice(1);
    const { validateTestDataDir } = await import(pathToFileURL(guardPath).href);
    validateTestDataDir(dataDir, { isoHome, libraryDir, realHome, musicRoot });
  ' "$SCRIPTS/test-data-guard.mjs" "$raw_dir" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT"
}

check_test_data_safety() {
  local dir="$1"
  local verify_arg="${2:-}"
  node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, verifyDir, isoHome, libraryDir, realHome, musicRoot] = process.argv.slice(1);
    const { checkTestDataSafety } = await import(pathToFileURL(guardPath).href);
    checkTestDataSafety(dataDir, {
      verifyDir: verifyDir || undefined,
      isoHome,
      libraryDir,
      realHome,
      musicRoot,
    });
  ' "$SCRIPTS/test-data-guard.mjs" "$dir" "$verify_arg" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT"
}

# Sets DEST_ROOT to the dest root the app gets: the test library, or the dest root an imported
# fixture folder keeps inside $VERIFY_DIR. doctor.sh reads it from state.env.
reconcile_test_data_dest_root() {
  local dir="$1" out
  out="$(node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const [guardPath, dataDir, verifyDir, isoHome, libraryDir, realHome, musicRoot] = process.argv.slice(1);
    const { prepareTestDataDestRoot } = await import(pathToFileURL(guardPath).href);
    const result = prepareTestDataDestRoot(dataDir, libraryDir, {
      verifyDir,
      isoHome,
      realHome,
      musicRoot,
    });
    process.stdout.write(result.action + "\t" + result.destRoot);
  ' "$SCRIPTS/test-data-guard.mjs" "$dir" "$VERIFY_DIR" "$ISO_HOME" "$LIBRARY_DIR" "$REAL_HOME" "$MUSIC_ROOT")" || return 1
  DEST_ROOT="${out#*$'\t'}"
  echo "   test data dest root (${out%%$'\t'*}): $DEST_ROOT"
}

ensure_staged_slskd_helper() {
  if [ -n "${SLSKD_BIN_OVERRIDE:-}" ]; then
    [ -f "$SLSKD_BIN_OVERRIDE" ] && [ -x "$SLSKD_BIN_OVERRIDE" ] \
      || die "SOULSYNC_SLSKD_BIN is not an executable file: $SLSKD_BIN_OVERRIDE"
    echo "== using SOULSYNC_SLSKD_BIN=$SLSKD_BIN_OVERRIDE"
    return 0
  fi
  local staged_slskd="$TARGET_DIR/slskd-helper/slskd"
  if [ ! -x "$staged_slskd" ]; then
    echo "== staging slskd helper via scripts/prepare-slskd.sh (CARGO_TARGET_DIR=$TARGET_DIR)"
    CARGO_TARGET_DIR="$TARGET_DIR" "$REPO/scripts/prepare-slskd.sh"
  fi
  [ -x "$staged_slskd" ] || die "staged slskd helper missing at $staged_slskd"
  echo "== staged slskd helper ready at $staged_slskd"
}

# Build env arguments for launching the debug app in the active session's isolated environment.
# First parameter: "primary" (includes SOULSYNC_DEV_SNAPSHOT_PORT) or "secondary" (unsets it).
build_app_env_args() {
  local role="$1"
  APP_ENV_ARGS=(
    "HOME=$ISO_HOME"
    "CFFIXED_USER_HOME=$ISO_HOME"
    "SOULSYNC_VERIFY_ROOT_LIMIT=$VERIFY_DIR"
    "CARGO_TARGET_DIR=$TARGET_DIR"
    "RUST_LOG=${RUST_LOG:-info}"
  )
  if [ "$role" = "primary" ]; then
    APP_ENV_ARGS+=("SOULSYNC_DEV_SNAPSHOT_PORT=$SNAP_PORT")
  else
    APP_ENV_ARGS=("-u" "SOULSYNC_DEV_SNAPSHOT_PORT" "${APP_ENV_ARGS[@]}")
  fi
  if [ "${TEST_DATA_MODE:-0}" = "1" ]; then
    [ -n "${DATA_DIR:-}" ] || die "DATA_DIR is unset in test data mode"
    APP_ENV_ARGS+=("SOULSYNC_DATA_DIR=$DATA_DIR")
  else
    APP_ENV_ARGS=("-u" "SOULSYNC_DATA_DIR" "${APP_ENV_ARGS[@]}")
  fi
  if [ -n "${SLSKD_BIN_OVERRIDE:-}" ]; then
    APP_ENV_ARGS+=("SOULSYNC_SLSKD_BIN=$SLSKD_BIN_OVERRIDE")
  else
    APP_ENV_ARGS=("-u" "SOULSYNC_SLSKD_BIN" "${APP_ENV_ARGS[@]}")
  fi
}

# A fresh data folder starts with no library roots. Set the test library as the dest root with
# the command behind "Choose Folder", through the host guard and the backend root limit. It
# adopts the .soulsync-dest sentinel and derives no share root, on any volume. A root that is
# already set is left alone, and doctor.sh checks that it is $DEST_ROOT.
set_test_dest_root_if_unset() {
  local current
  current="$(node "$SCRIPTS/drive.mjs" eval 'return (await window.__TAURI_INTERNALS__.invoke("get_library_root_config")).dest_root ?? null' 2>/dev/null || true)"
  if [ "$current" = "null" ]; then
    echo "== setting the test library as the dest root"
    node "$SCRIPTS/drive.mjs" set-root dest "$LIBRARY_DIR" >/dev/null || echo "set-root failed; doctor.sh reports the result"
    reload_page
  fi
}

# The page reads whether onboarding is due once, when it loads, and a launch on a data folder with
# no dest root finds none. Reload it after the dest root is set, so the window shows the app and
# not onboarding.
reload_page() {
  local before after
  before="$(read_page_hello_at)"
  echo "== reloading the page, so it reads the dest root"
  node "$SCRIPTS/drive.mjs" eval 'setTimeout(() => window.location.reload(), 200); return "reloading"' >/dev/null 2>&1 \
    || echo "reload request failed; waiting for the page anyway"
  for _ in $(seq 1 120); do
    after="$(read_page_hello_at)"
    if [ -n "$after" ] && [ "$after" != "$before" ]; then return 0; fi
    sleep 0.5
  done
  die "the page did not reconnect within 60s after the reload"
}

# The window state the app's hook reports through the control server: open, hidden or closed.
# Empty while the hook does not answer.
read_window_state() {
  local raw
  raw="$(curl -sf "http://127.0.0.1:$CTL_PORT/status" 2>/dev/null || true)"
  node -e '
    try {
      const window = JSON.parse(process.argv[1])?.app?.window;
      if (typeof window === "string") process.stdout.write(window);
    } catch {}
  ' "$raw"
}

# A --background launch starts the tray only. No page connects, so wait for the hook, and require
# the window to start closed.
wait_for_background_launch() {
  local state=""
  for _ in $(seq 1 120); do
    pid_matches "$APP_PID" "$APP_BIN" || { tail -30 "$LOG_DIR/app.log"; die "app exited during launch"; }
    state="$(read_window_state)"
    [ -n "$state" ] && break
    sleep 0.5
  done
  [ -n "$state" ] || { tail -30 "$LOG_DIR/app.log"; die "the app's hook did not answer within 60s"; }
  [ "$state" = closed ] || die "a --background launch must start with the window closed, but the app reports window: $state"
  echo "   background launch: window is $state; page checks wait for 'drive.mjs tray open'"
}

read_page_hello_at() {
  local raw
  raw="$(curl -sf "http://127.0.0.1:$CTL_PORT/status" 2>/dev/null || true)"
  node -e '
    const raw = process.argv[1];
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.page && parsed.page.tauri === true && typeof parsed.page.at === "string") {
        process.stdout.write(parsed.page.at);
      }
    } catch {}
  ' "$raw"
}

run_second_instance() {
  local second_args=()
  [ "$BACKGROUND" = 1 ] && second_args=(--background)
  load_state
  TEST_DATA_MODE="${TEST_DATA_MODE:-0}"
  DATA_DIR="${DATA_DIR:-}"
  SLSKD_BIN_OVERRIDE="${SLSKD_BIN_OVERRIDE:-}"

  pid_matches "$APP_PID" "$APP_BIN" || die "primary app (pid ${APP_PID:-?}) is not running"
  [ -x "$APP_BIN" ] || die "missing $APP_BIN"
  assert_scratch_path "$ISO_HOME"
  if [ "$TEST_DATA_MODE" = "1" ]; then
    validate_test_data_folder "$DATA_DIR" || die "unsafe test data folder $DATA_DIR"
  fi

  build_app_env_args secondary
  local second_log="$LOG_DIR/second-instance.log"
  echo "== launching second instance in isolated session env -> $second_log"
  ( cd "$TAURI_DIR" && env "${APP_ENV_ARGS[@]}" "$APP_BIN" ${second_args[@]+"${second_args[@]}"} ) > "$second_log" 2>&1 < /dev/null &
  local second_pid=$!
  record_launch "$second_pid"

  local rc=0
  local exited=0
  for _ in $(seq 1 30); do
    if ! kill -0 "$second_pid" 2>/dev/null; then
      wait "$second_pid" || rc=$?
      exited=1
      break
    fi
    sleep 0.5
  done

  if [ "$exited" != "1" ]; then
    kill -TERM "$second_pid" 2>/dev/null || true
    sleep 1
    kill -KILL "$second_pid" 2>/dev/null || true
    wait "$second_pid" 2>/dev/null || true
    tail -30 "$second_log" >&2 || true
    die "second instance (pid $second_pid) did not exit within 15s; single-instance guard failed"
  fi

  if [ "$rc" -ne 0 ]; then
    tail -30 "$second_log" >&2 || true
    die "second instance exited with code $rc"
  fi

  pid_matches "$APP_PID" "$APP_BIN" || die "primary app (pid $APP_PID) exited unexpectedly during second-instance handoff"
  echo "second instance exited 0; primary app (pid $APP_PID) still running"
  exit 0
}

run_relaunch_app() {
  load_state
  DEST_ROOT="${DEST_ROOT-$LIBRARY_DIR}"
  TEST_DATA_MODE="${TEST_DATA_MODE:-0}"
  DATA_DIR="${DATA_DIR:-}"
  SLSKD_BIN_OVERRIDE="${SLSKD_BIN_OVERRIDE:-}"
  STUB_SLSKD="${STUB_SLSKD:-0}"
  BACKGROUND="${BACKGROUND:-0}"
  FRESH_INSTALL="${FRESH_INSTALL:-0}"
  local launch_args=()
  [ "$BACKGROUND" = 1 ] && launch_args=(--background)

  pid_matches "$SERVER_PID" "$SCRIPTS/server.mjs" || die "control server (pid ${SERVER_PID:-?}) is not running; run up.sh instead"
  if pid_matches "${APP_PID:-}" "$APP_BIN"; then
    die "app (pid $APP_PID) is still running; stop it before --relaunch-app or use --second-instance"
  fi
  [ -x "$APP_BIN" ] || die "missing $APP_BIN"
  assert_scratch_path "$ISO_HOME"

  if [ "$TEST_DATA_MODE" = "1" ]; then
    validate_test_data_folder "$DATA_DIR" || die "unsafe test data folder $DATA_DIR"
    if [ "$FRESH_INSTALL" != 1 ]; then
      reconcile_test_data_dest_root "$DATA_DIR" || die "test data safety check failed for $DATA_DIR"
    fi
    ensure_staged_slskd_helper
  fi

  local prev_hello_at
  prev_hello_at="$(read_page_hello_at)"

  build_app_env_args primary
  echo "== relaunching debug app in existing session -> $LOG_DIR/app.log"
  ( cd "$TAURI_DIR" && detach env "${APP_ENV_ARGS[@]}" "$APP_BIN" ${launch_args[@]+"${launch_args[@]}"} ) >> "$LOG_DIR/app.log" 2>&1 < /dev/null &
  APP_PID=$!
  write_state
  record_launch "$APP_PID"

  if [ "$BACKGROUND" = 1 ]; then
    echo "== waiting for relaunched app (background launch)"
    wait_for_background_launch
    "$SCRIPTS/doctor.sh" || die "doctor failed after relaunch; run down.sh"
    echo "RELAUNCHED_APP_PID=$APP_PID"
    echo "EVIDENCE_DIR=$EVIDENCE_DIR"
    exit 0
  fi

  echo "== waiting for relaunched app to connect"
  local connected=0
  for _ in $(seq 1 120); do
    pid_matches "$APP_PID" "$APP_BIN" || { tail -30 "$LOG_DIR/app.log"; die "relaunched app exited during launch"; }
    local snap_owner hello_at
    snap_owner="$(lsof -nP -t -iTCP:"$SNAP_PORT" -sTCP:LISTEN 2>/dev/null | head -1 || true)"
    hello_at="$(read_page_hello_at)"
    if [ "$snap_owner" = "$APP_PID" ] && [ -n "$hello_at" ] && [ "$hello_at" != "$prev_hello_at" ]; then
      connected=1
      break
    fi
    sleep 0.5
  done
  [ "$connected" = "1" ] || { tail -30 "$LOG_DIR/app.log"; die "relaunched app did not reconnect within 60s"; }

  [ "$FRESH_INSTALL" = 1 ] || set_test_dest_root_if_unset
  "$SCRIPTS/doctor.sh" || die "doctor failed after relaunch; run down.sh"
  echo "RELAUNCHED_APP_PID=$APP_PID"
  echo "EVIDENCE_DIR=$EVIDENCE_DIR"
  exit 0
}

if [ "$SECOND_INSTANCE" = 1 ]; then
  run_second_instance
fi
if [ "$RELAUNCH_APP" = 1 ]; then
  run_relaunch_app
fi

# Resolve the nearest existing ancestor of VERIFY_DIR and EVIDENCE_ROOT with native realpath
# before any mkdir or rm, catching wrong-case paths and symlinks into the music library or ~/Library.
node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const [guardPath, verifyDir, evidenceRoot, realHome, musicRoot] = process.argv.slice(1);
  const { validatePlannedScratchDir } = await import(pathToFileURL(guardPath).href);
  const opts = { realHome, musicRoot };
  validatePlannedScratchDir(verifyDir, opts);
  validatePlannedScratchDir(evidenceRoot, opts);
' "$SCRIPTS/root-guard.mjs" "$VERIFY_DIR" "$EVIDENCE_ROOT" "$REAL_HOME" "$MUSIC_ROOT" \
  || die "unsafe scratch path"

DATA_DIR=""
DEST_ROOT="$LIBRARY_DIR"
# A fresh install has no dest root yet: onboarding sets it.
[ "$FRESH_INSTALL" = 1 ] && DEST_ROOT=""
SLSKD_BIN_OVERRIDE="${SOULSYNC_SLSKD_BIN:-}"
if [ "$TEST_DATA_MODE" = 1 ]; then
  if [ -n "$CLI_DATA_DIR" ]; then
    DATA_DIR="$CLI_DATA_DIR"
  elif [ -n "${SOULSYNC_TEST_DATA_DIR:-}" ]; then
    DATA_DIR="$SOULSYNC_TEST_DATA_DIR"
  else
    DATA_DIR="$DEFAULT_TEST_DATA_DIR"
  fi
  validate_test_data_folder "$DATA_DIR" || die "unsafe test data folder: $DATA_DIR"
  # If the persistent test data folder already exists, inspect library.db and config.json
  # BEFORE creating or modifying any files.
  if [ -d "$DATA_DIR" ]; then
    DATA_DIR="$(node -e 'process.stdout.write(require("node:fs").realpathSync.native(process.argv[1]))' "$DATA_DIR")"
    check_test_data_safety "$DATA_DIR" || die "test data migration safety guard refused $DATA_DIR"
  fi
fi

if [ -f "$STATE_FILE" ]; then
  # A subshell, so the old session's APP_BIN does not replace the one this run builds.
  if ( source "$STATE_FILE"
       pid_matches "${APP_PID:-}" "$APP_BIN" || pid_matches "${SERVER_PID:-}" "$SCRIPTS/server.mjs" ); then
    die "a session is already running (state in $STATE_FILE). Run doctor.sh or down.sh."
  fi
  rm -f "$STATE_FILE"
fi
if lsof -nP -iTCP:$VITE_PORT -sTCP:LISTEN >/dev/null 2>&1; then
  die "port $VITE_PORT is in use (another 'npm run dev' or 'tauri dev'?). The debug app only loads http://localhost:$VITE_PORT, so stop that first."
fi

RUN_ID="$(date +%Y%m%d-%H%M%S)"
EVIDENCE_DIR="$EVIDENCE_ROOT/$RUN_ID"
mkdir -p "$VERIFY_DIR" "$LOG_DIR" "$EVIDENCE_DIR"
if [ "$STUB_SLSKD" = 1 ]; then
  SLSKD_BIN_OVERRIDE="$(write_stub_slskd)"
  echo "== stub slskd (exits 1 at once, opens no connection): $SLSKD_BIN_OVERRIDE"
fi

if [ "$TEST_DATA_MODE" = 1 ]; then
  mkdir -p "$DATA_DIR"
  DATA_DIR="$(node -e 'process.stdout.write(require("node:fs").realpathSync.native(process.argv[1]))' "$DATA_DIR")"
  validate_test_data_folder "$DATA_DIR" || die "unsafe test data folder: $DATA_DIR"
fi

# The isolation check reads this session's lines only.
rm -f "$LOG_DIR/app.log" "$LOG_DIR/second-instance.log"

# Test library: copies only. The source is read, never written.
if [ "$FRESH_LIBRARY" = 1 ]; then rm -rf "$LIBRARY_DIR"; fi
if [ ! -d "$LIBRARY_DIR" ]; then
  echo "== building test library in $LIBRARY_DIR"
  partial="$LIBRARY_DIR.partial"
  rm -rf "$partial"
  mkdir -p "$partial"
  if [ -d "$LIBRARY_SOURCE" ]; then
    picked=0
    while IFS= read -r -d '' dir; do
      name="$(basename "$dir")"
      case "$name" in .*|Unsorted|[0-9][0-9][0-9][0-9]-[0-9][0-9]) continue ;; esac
      files="$(find "$dir" -maxdepth 1 -type f \( -iname '*.mp3' -o -iname '*.flac' -o -iname '*.m4a' \) ! -name '.*' -print0 \
        | xargs -0 stat -f '%z%t%N' | sort -n | head -3 | cut -f2-)"
      [ -n "$files" ] || continue
      mkdir -p "$partial/$name"
      while IFS= read -r f; do cp "$f" "$partial/$name/"; done <<< "$files"
      picked=$((picked + 1))
      [ "$picked" -ge 3 ] && break
    done < <(find "$LIBRARY_SOURCE" -mindepth 1 -maxdepth 1 -type d -print0 | sort -z)
    echo "   copied 3 smallest tracks from each of $picked playlists in $LIBRARY_SOURCE"
  else
    echo "   $LIBRARY_SOURCE not found; library holds only the repo fixture"
  fi
  # A loose track at the root, so the library is never empty.
  cp "$REPO/shared/fixtures/waveform_golden.wav" "$partial/Fixture Tone.wav"
  mv "$partial" "$LIBRARY_DIR"
fi

# Ensure a valid .soulsync-dest sentinel exists in the test library without overwriting an existing one.
# Startup settings migration adopts its volume_uuid so dest_available is true.
node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const crypto = require("node:crypto");
  const { execFileSync } = require("node:child_process");

  const libraryDir = process.argv[1];
  const sentinelPath = path.join(libraryDir, ".soulsync-dest");

  try {
    fs.lstatSync(sentinelPath);
    console.log(`   kept existing ${sentinelPath}`);
    process.exit(0);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }

  const realLib = fs.realpathSync(libraryDir);
  const parts = realLib.split(path.sep).filter(Boolean);
  let volumeUuid;
  if (process.platform === "darwin" && parts.length >= 2 && parts[0] === "Volumes") {
    const volMount = path.join("/Volumes", parts[1]);
    const out = execFileSync("/usr/sbin/diskutil", ["info", volMount], { encoding: "utf8" });
    const match = out.match(/^\s*Volume UUID:\s*(.+?)\s*$/m);
    if (!match || !match[1]) {
      throw new Error(`cannot read macOS Volume UUID for ${volMount}`);
    }
    volumeUuid = match[1];
  } else {
    volumeUuid = crypto.randomUUID();
  }

  const createdAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const payload = JSON.stringify({ volume_uuid: volumeUuid, created_at: createdAt }, null, 2) + "\n";
  const tmpPath = path.join(
    libraryDir,
    `.soulsync-dest.tmp.${process.pid}.${crypto.randomBytes(8).toString("hex")}`
  );

  let fd;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o644);
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.linkSync(tmpPath, sentinelPath);
      console.log(`   created ${sentinelPath}`);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      console.log(`   kept existing ${sentinelPath}`);
    }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
  }
' "$LIBRARY_DIR"

echo "== fresh isolated HOME in $ISO_HOME"
rm -rf "$ISO_HOME"
mkdir -p "$ISO_HOME"
if [ "$TEST_DATA_MODE" = 1 ]; then
  echo "== checking and preparing persistent test data folder in $DATA_DIR"
  if [ "$FRESH_INSTALL" = 1 ]; then
    check_test_data_safety "$DATA_DIR" "$VERIFY_DIR" || die "test data safety check failed for $DATA_DIR"
    echo "   fresh install: the dest root stays unset, so onboarding shows"
  else
    reconcile_test_data_dest_root "$DATA_DIR" || die "test data preparation failed for $DATA_DIR"
  fi
fi

if [ "$BUILD" = 1 ]; then
  echo "== cargo build (debug) into $TARGET_DIR -> $LOG_DIR/build.log"
  if ! "$CARGO" build --manifest-path "$TAURI_DIR/Cargo.toml" > "$LOG_DIR/build.log" 2>&1; then
    tail -30 "$LOG_DIR/build.log"
    die "cargo build failed"
  fi
fi
[ -x "$APP_BIN" ] || die "missing $APP_BIN; run without --no-build"

if [ "$TEST_DATA_MODE" = 1 ]; then
  ensure_staged_slskd_helper
fi

CTL_PORT="$(free_port)"
SNAP_PORT="$(free_port)"

echo "== starting Vite + control server -> $LOG_DIR/server.log"
( detach node "$SCRIPTS/server.mjs" --webapp "$WEBAPP" --ctl-port "$CTL_PORT" --snap-port "$SNAP_PORT" \
  --evidence "$EVIDENCE_DIR" --verify-dir "$VERIFY_DIR" --real-home "$REAL_HOME" ) > "$LOG_DIR/server.log" 2>&1 < /dev/null &
SERVER_PID=$!
write_state

# The first Vite start in a fresh checkout pre-bundles the app's dependencies and took 40 s on
# 2026-12-12, so wait up to 120 s.
for _ in $(seq 1 240); do
  curl -sf "http://127.0.0.1:$CTL_PORT/status" >/dev/null 2>&1 && break
  pid_matches "$SERVER_PID" "$SCRIPTS/server.mjs" || { tail -30 "$LOG_DIR/server.log"; die "server exited"; }
  sleep 0.5
done
curl -sf "http://127.0.0.1:$CTL_PORT/status" >/dev/null || { tail -30 "$LOG_DIR/server.log"; die "control API did not come up"; }

build_app_env_args primary
if [ "$TEST_DATA_MODE" = 1 ]; then
  echo "== launching debug app with HOME=$ISO_HOME SOULSYNC_DATA_DIR=$DATA_DIR -> $LOG_DIR/app.log"
else
  echo "== launching debug app with HOME=$ISO_HOME -> $LOG_DIR/app.log"
fi
# HOME moves Tauri's app data and cache dirs. CFFIXED_USER_HOME moves what AppKit and
# WebKit derive from NSHomeDirectory (WebKit storage, saved window state).
# In test data mode, SOULSYNC_DATA_DIR redirects library.db, secrets.json, and caches/ to DATA_DIR.
# The exec chain keeps one PID from the subshell through perl and env to the app itself.
LAUNCH_ARGS=()
[ "$BACKGROUND" = 1 ] && LAUNCH_ARGS=(--background)
( cd "$TAURI_DIR" && detach env "${APP_ENV_ARGS[@]}" "$APP_BIN" ${LAUNCH_ARGS[@]+"${LAUNCH_ARGS[@]}"} ) > "$LOG_DIR/app.log" 2>&1 < /dev/null &
APP_PID=$!
write_state
record_launch "$APP_PID"

if [ "$BACKGROUND" = 1 ]; then
  echo "== waiting for the app (background launch)"
  wait_for_background_launch
else
  echo "== waiting for the page to connect"
  for _ in $(seq 1 120); do
    if curl -sf "http://127.0.0.1:$CTL_PORT/status" | grep -q '"tauri":true'; then break; fi
    pid_matches "$APP_PID" "$APP_BIN" || { tail -30 "$LOG_DIR/app.log"; die "app exited during launch"; }
    sleep 0.5
  done
  # A fresh install keeps the dest root unset; a background launch has no page to set it through.
  [ "$FRESH_INSTALL" = 1 ] || set_test_dest_root_if_unset
fi
"$SCRIPTS/doctor.sh" || die "doctor failed right after launch; run down.sh"
echo "EVIDENCE_DIR=$EVIDENCE_DIR"
if [ "$TEST_DATA_MODE" = 1 ]; then
  echo "DATA_DIR=$DATA_DIR"
fi

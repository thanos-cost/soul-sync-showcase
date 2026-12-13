#!/usr/bin/env bash
# Shared settings for the verify-soulsync-desktop scripts. Source it; do not run it.
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPTS="$SKILL_DIR/scripts"
REPO="$(cd "$SKILL_DIR/../../.." && pwd)"
WEBAPP="$REPO/webapp"
TAURI_DIR="$WEBAPP/src-tauri"
# cargo builds into $CARGO_TARGET_DIR when it is set, else into the workspace root target/.
# A relative value is resolved from the current folder, as cargo does, and exported
# absolute so the cargo build in up.sh uses the same folder.
if [ -n "${CARGO_TARGET_DIR:-}" ]; then
  case "$CARGO_TARGET_DIR" in /*) ;; *) CARGO_TARGET_DIR="$PWD/$CARGO_TARGET_DIR" ;; esac
  export CARGO_TARGET_DIR="${CARGO_TARGET_DIR%/}"
  TARGET_DIR="$CARGO_TARGET_DIR"
else
  TARGET_DIR="$REPO/target"
fi
APP_BIN="$TARGET_DIR/debug/soulsync"
# load_state replaces APP_BIN with the binary the running session launched.

# The real user's home, read from the directory service so an overridden $HOME cannot fool it.
REAL_HOME="$(dscl . -read "/Users/$(id -un)" NFSHomeDirectory | awk '{print $2}')"
CARGO="${CARGO:-$REAL_HOME/.cargo/bin/cargo}"

_tmp="${TMPDIR:-/tmp}"
VERIFY_DIR="${SOULSYNC_VERIFY_DIR:-${_tmp%/}/soulsync-verify}"
STATE_FILE="$VERIFY_DIR/state.env"
ISO_HOME="$VERIFY_DIR/home"
LIBRARY_DIR="$VERIFY_DIR/library"
LOG_DIR="$VERIFY_DIR/logs"
EVIDENCE_ROOT="${SOULSYNC_EVIDENCE_DIR:-$VERIFY_DIR/evidence}"

MUSIC_ROOT="/Volumes/SSD/MUSIC"
LIBRARY_SOURCE="${SOULSYNC_VERIFY_SOURCE:-$MUSIC_ROOT/SoulseekSync}"
DEFAULT_TEST_DATA_DIR="/Volumes/SSD/dev/soulsync-testdata"
VITE_PORT=5173
APP_ID="com.soulsync.desktop"
ISO_DATA_DIR="$ISO_HOME/Library/Application Support/$APP_ID"
ISO_CACHE_DIR="$ISO_HOME/Library/Caches/$APP_ID"

die() { echo "error: $*" >&2; exit 1; }

# Refuse any scratch path that could touch the music library or the real ~/Library.
assert_scratch_path() {
  local p="$1"
  case "$p" in
    "$MUSIC_ROOT"|"$MUSIC_ROOT"/*) die "refusing to use $p: it is inside $MUSIC_ROOT" ;;
    "$REAL_HOME"|"$REAL_HOME/Library"|"$REAL_HOME/Library/"*) die "refusing to use $p: it is the real home or ~/Library" ;;
    ""|"/") die "refusing to use an empty or root path" ;;
  esac
}
assert_scratch_path "$VERIFY_DIR"
assert_scratch_path "$EVIDENCE_ROOT"

free_port() {
  node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'
}

load_state() {
  [ -f "$STATE_FILE" ] || die "no running session (missing $STATE_FILE). Run up.sh first."
  # shellcheck disable=SC1090
  source "$STATE_FILE"
}

# Safely quote a single key=value line for state.env.
write_env_var() {
  local name="$1" val="$2"
  printf "%s='%s'\n" "$name" "${val//\'/\'\\\'\'}"
}

# Active durable data folder for the loaded session (test data folder or isolated HOME).
active_data_dir() {
  if [ "${TEST_DATA_MODE:-0}" = "1" ] && [ -n "${DATA_DIR:-}" ]; then
    printf '%s\n' "$DATA_DIR"
  else
    printf '%s\n' "$ISO_DATA_DIR"
  fi
}

# Active cache folder for the loaded session.
active_cache_dir() {
  if [ "${TEST_DATA_MODE:-0}" = "1" ] && [ -n "${DATA_DIR:-}" ]; then
    printf '%s\n' "$DATA_DIR/caches"
  else
    printf '%s\n' "$ISO_CACHE_DIR"
  fi
}

# True when PID is alive and its command line contains the expected text.
pid_matches() {
  local pid="$1" expect="$2" cmd
  [ -n "$pid" ] || return 1
  cmd="$(ps -o command= -p "$pid" 2>/dev/null || true)"
  [ -n "$cmd" ] && [[ "$cmd" == *"$expect"* ]]
}

# Writes the stub slskd that --stub-slskd uses, and prints its path. The stub exits 1 at once, prints
# nothing and opens no connection, so fake Soulseek credentials entered in a verify run never reach
# a Soulseek server. The file is written under a temporary name and renamed, so a rerun leaves one
# complete executable in place.
write_stub_slskd() {
  local dir="$VERIFY_DIR/slskd-stub" tmp
  mkdir -p "$dir"
  tmp="$dir/slskd.$$"
  printf '#!/bin/sh\nexit 1\n' > "$tmp"
  chmod 755 "$tmp"
  mv -f "$tmp" "$dir/slskd"
  printf '%s\n' "$dir/slskd"
}

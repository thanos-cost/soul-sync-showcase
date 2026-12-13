#!/usr/bin/env bash
# Stop what up.sh started, wipe the isolated HOME (keeping persistent test data intact),
# confirm no session slskd remains, and check that the test app stayed isolated.
# Usage: down.sh [--purge-library]
# Evidence (screenshots, drive-log.jsonl, isolation records) is never deleted.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

PURGE_LIBRARY=0
for a in "$@"; do
  case "$a" in
    --purge-library) PURGE_LIBRARY=1 ;;
    *) die "unknown option $a" ;;
  esac
done

load_state
TEST_DATA_MODE="${TEST_DATA_MODE:-0}"
DATA_DIR="${DATA_DIR:-}"
SESSION_DATA_DIR="$(active_data_dir)"

stop_pid() {
  local pid="$1" expect="$2" name="$3" max_polls="${4:-20}"
  if pid_matches "$pid" "$expect"; then
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 "$max_polls"); do pid_matches "$pid" "$expect" || break; sleep 0.5; done
    pid_matches "$pid" "$expect" && kill -KILL "$pid" 2>/dev/null || true
    echo "stopped $name (pid $pid)"
  else
    echo "$name (pid ${pid:-?}) already gone"
  fi
}

isolation_check() { node "$SCRIPTS/process-isolation-cli.mjs" check "$VERIFY_DIR" 2>&1; }

# While the app still runs, so lsof sees what it and its children hold.
running_status=0
running="$(isolation_check)" || running_status=$?

# Allow 15s (30 x 0.5s) for SoulSync's SIGTERM handler to stop any slskd helper (10s grace)
# and checkpoint AppDb WAL before falling back to SIGKILL.
stop_pid "${APP_PID:-}" "$APP_BIN" "app" 30
stop_pid "${SERVER_PID:-}" "$SCRIPTS/server.mjs" "server" 20

# Check for any orphan slskd spawned by this session before wiping ISO_HOME.
orphan_status=0
orphan_report="$(node --input-type=module -e '
  import { pathToFileURL } from "node:url";
  const [guardPath, dataDir, targetDir] = process.argv.slice(1);
  const { checkLiveSessionSlskdOrphans } = await import(pathToFileURL(guardPath).href);
  const orphans = checkLiveSessionSlskdOrphans(dataDir, targetDir);
  if (orphans.length > 0) {
    for (const o of orphans) {
      console.log(`ORPHAN\tpid=${o.pid} (${o.reasons.join(", ")}): ${o.command}`);
    }
    process.exit(1);
  }
' "$SCRIPTS/test-data-guard.mjs" "$SESSION_DATA_DIR" "$TARGET_DIR" 2>&1)" || orphan_status=$?

if [ "$orphan_status" -eq 0 ]; then
  echo "slskd: no session slskd process remaining"
else
  echo "ORPHAN PROCESS FAILURE: session slskd remained running after kill -TERM:"
  printf '%s\n' "$orphan_report"
fi

# Again after the stop, for a child that outlived the app. It also returns every failure the
# session has had, including what the server saw while the app quit.
stopped_status=0
stopped="$(isolation_check)" || stopped_status=$?

rm -f "$STATE_FILE"

assert_scratch_path "$ISO_HOME"
# WebKit's XPC networking helper can flush NetworkCache files briefly after the app exits.
for _ in $(seq 1 10); do
  rm -rf "$ISO_HOME" 2>/dev/null || true
  [ ! -e "$ISO_HOME" ] && break
  sleep 0.3
done
[ ! -e "$ISO_HOME" ] || rm -rf "$ISO_HOME"

if [ "$TEST_DATA_MODE" = "1" ] && [ -n "$DATA_DIR" ]; then
  echo "test data kept in $DATA_DIR"
fi

if [ "$PURGE_LIBRARY" = 1 ]; then
  assert_scratch_path "$LIBRARY_DIR"
  rm -rf "$LIBRARY_DIR"
  echo "removed test library"
fi

if [ "$running_status" -eq 0 ] && [ "$stopped_status" -eq 0 ]; then
  echo "isolation: ok"
  printf '%s\n' "$running" | cut -f2- | sed 's/^/  /'
  isolation_status=0
else
  echo "ISOLATION FAILURE: see $EVIDENCE_DIR/isolation-failures.txt"
  printf '%s\n%s\n' "$running" "$stopped" | { grep -v '^ok' || true; } | cut -f2- | sort -u | sed 's/^/  /'
  isolation_status=1
fi

echo "evidence kept in $EVIDENCE_DIR:"
ls -1 "$EVIDENCE_DIR"

if [ "$isolation_status" -ne 0 ] || [ "$orphan_status" -ne 0 ]; then
  exit 1
fi
exit 0

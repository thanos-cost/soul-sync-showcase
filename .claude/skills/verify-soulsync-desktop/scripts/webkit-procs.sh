#!/usr/bin/env bash
# List the WebKit processes of the running session's app with their RSS, for example before and
# after drive.mjs close-window. Usage: webkit-procs.sh [--json]
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ -f "$STATE_FILE" ] || die "no running session (missing $STATE_FILE). Run up.sh first."
exec node "$SCRIPTS/webkit-procs.mjs" "$VERIFY_DIR" "$@"

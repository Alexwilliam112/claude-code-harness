#!/usr/bin/env bash
# Keepalive launcher for the sprint runner (supervise.js).
#
# supervise.js survives its own cycle errors, but not a process death (OOM
# kill, a laptop sleep that breaks a child pipe, an unhandled rejection in a
# dependency). This restarts it, so the only ways a sprint ends are: the scope
# drains, the sprint budget runs out, `--stop`, or the restart budget runs out.
#
# Exit codes from supervise.js that are NOT restarted:
#   0  scope drained (or budget exhausted) — report written
#   3  fatal configuration error — restarting cannot fix it
# Everything else (crash, 75 = reload after SIGTERM) restarts.
#
# Usage (what /sprint runs — one simple command, so it can be allowlisted):
#   .claude/harness/runner/sprint.sh --detach [--only IDS] [--concurrency K] [--budget USD]
# --detach re-launches this script under nohup, logging to
# .claude/backlog/runs/<date>-sprint.log, prints the pid and returns at once.
set -uo pipefail

cd "$(dirname "$0")/../../.." || exit 1

RUNS=".claude/backlog/runs"
mkdir -p "$RUNS"

if [ "${1:-}" = "--detach" ]; then
  shift
  LOG="$RUNS/$(date +%Y-%m-%d)-sprint.log"
  nohup "$0" "$@" >> "$LOG" 2>&1 < /dev/null &
  echo "sprint launched (keepalive pid $!) — log: $LOG"
  echo "status: node .claude/harness/runner/supervise.js --status · stop: node .claude/harness/runner/supervise.js --stop"
  exit 0
fi
echo $$ > "$RUNS/.keepalive.pid"
trap 'rm -f "$RUNS/.keepalive.pid"' EXIT

# One id for the whole sprint, so a restarted runner resumes its counters
# instead of starting a new sprint.
export HARNESS_SPRINT_ID="${HARNESS_SPRINT_ID:-$(date +%Y-%m-%d-%H%M%S)}"

MAX_RESTARTS=${MAX_RESTARTS:-50}
RESTART_BACKOFF=${RESTART_BACKOFF:-30}
restarts=0

echo "[keepalive] sprint $HARNESS_SPRINT_ID starting (pid $$)"
while :; do
  node .claude/harness/runner/supervise.js "$@"
  code=$?

  case "$code" in
    0) echo "[keepalive] sprint finished — see $RUNS/*-sprint.md. Stopping."; exit 0 ;;
    3) echo "[keepalive] fatal configuration error (exit 3) — not restarting."; exit 3 ;;
  esac

  restarts=$((restarts + 1))
  if [ "$restarts" -ge "$MAX_RESTARTS" ]; then
    echo "[keepalive] runner died $restarts times (last exit $code) — giving up so a broken loop cannot burn the night."
    exit 1
  fi
  echo "[keepalive] runner exited $code — restart $restarts/$MAX_RESTARTS in ${RESTART_BACKOFF}s"
  sleep "$RESTART_BACKOFF"
done

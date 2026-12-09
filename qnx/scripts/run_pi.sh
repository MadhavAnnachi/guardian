#!/bin/sh
# Guardian run recipe for the QNX 8.0 Pi (build first with: make pi).
#
#   scripts/run_pi.sh                                  # local wall demo, 8 s
#   scripts/run_pi.sh --lab 192.168.1.25:47470         # laptop simulator over UDP
#   scripts/run_pi.sh --lab 192.168.1.25:47470 --seconds 60
#
# Arguments go to guardian_rt. The supervisor runs at a higher priority than
# the controller, logs only arm/fault changes plus a 1 Hz summary, and is
# stopped when guardian_rt exits or the script is interrupted.
#
# Environment overrides:
#   SUP_PRIO (20)  RT_PRIO (15)  SUP_ARGS ("")  e.g. SUP_ARGS="--verbose"
#   GUARDIAN_BIN (bin/pi)  GUARDIAN_LOGS (../logs)

HERE=$(cd "$(dirname "$0")/.." && pwd)
BIN=${GUARDIAN_BIN:-$HERE/bin/pi}
LOGS=${GUARDIAN_LOGS:-$HERE/../logs}
SUP_PRIO=${SUP_PRIO:-20}
RT_PRIO=${RT_PRIO:-15}

if [ "$SUP_PRIO" -le "$RT_PRIO" ]; then
  echo "run_pi: SUP_PRIO ($SUP_PRIO) must be above RT_PRIO ($RT_PRIO)" >&2
  exit 2
fi
for b in guardian_supervisor guardian_rt; do
  if [ ! -x "$BIN/$b" ]; then
    echo "run_pi: $BIN/$b missing; run 'make pi' in $HERE" >&2
    exit 2
  fi
done

mkdir -p "$LOGS"
STAMP=$(date +%Y%m%d-%H%M%S)
SUP_LOG="$LOGS/supervisor-$STAMP.log"

# shellcheck disable=SC2086
on -p "$SUP_PRIO" "$BIN/guardian_supervisor" $SUP_ARGS 2>"$SUP_LOG" &
SUP_PID=$!

cleanup() {
  kill "$SUP_PID" 2>/dev/null
  wait "$SUP_PID" 2>/dev/null
  echo "run_pi: supervisor log $SUP_LOG" >&2
}
trap cleanup EXIT
trap 'exit 130' INT TERM

sleep 1
if ! kill -0 "$SUP_PID" 2>/dev/null; then
  echo "run_pi: supervisor failed to start:" >&2
  cat "$SUP_LOG" >&2
  exit 1
fi

on -p "$RT_PRIO" "$BIN/guardian_rt" "$@"

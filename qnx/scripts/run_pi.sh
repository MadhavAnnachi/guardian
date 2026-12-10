#!/bin/sh
# Guardian run recipe for the QNX 8.0 Pi (build first with: make pi).
#
#   scripts/run_pi.sh                                  # local wall demo, 8 s
#   scripts/run_pi.sh --lab 192.168.1.25:47470         # laptop simulator over UDP
#   scripts/run_pi.sh --lab 192.168.1.25:47470 --seconds 60
#   scripts/run_pi.sh --cable --seconds 60             # direct Ethernet, laptop 10.47.0.1
#   scripts/run_pi.sh --host 192.168.1.25 --seconds 60 # same as --lab 192.168.1.25:47470
#   GUARDIAN_HOST=10.47.0.1 scripts/run_pi.sh          # laptop address from the environment
#
# Laptop address (where the lab listens), first match wins:
#   --lab IP[:PORT]       passed straight to guardian_rt
#   --cable               the direct Ethernet cable address, 10.47.0.1
#   --host IP[:PORT]      any laptop address
#   GUARDIAN_HOST         same as --host; the value "cable" means 10.47.0.1
# With none of them the controller runs the local wall demo. The port defaults
# to GUARDIAN_PORT (47470). The other arguments go to guardian_rt. The supervisor runs at a higher priority than
# the controller, logs only arm/fault changes plus a 1 Hz summary, and is
# stopped when guardian_rt exits or the script is interrupted.
#
# Priorities: the supervisor must be built with the fixed-priority channel
# (guardian_ipc_qnx.c). Without it QNX lowers the supervisor to the
# controller's priority on every message, whatever "on -p" asked for.
# A non-root user may not be allowed to start above its own priority; in that
# case the supervisor is started with "sudo -n on -p" and stopped with sudo
# on exit. If sudo is unavailable the script warns and runs without it.
#
# Environment overrides:
#   SUP_PRIO (20)  RT_PRIO (15)  SUP_ARGS ("")  e.g. SUP_ARGS="--verbose"
#   GUARDIAN_BIN (bin/pi)  GUARDIAN_LOGS (../logs)  USE_SUDO (auto|never)
#   GUARDIAN_HOST ("")  GUARDIAN_PORT (47470)  LINK_CHECK (1; 0 skips the ping preflight)

HERE=$(cd "$(dirname "$0")/.." && pwd)
BIN=${GUARDIAN_BIN:-$HERE/bin/pi}
LOGS=${GUARDIAN_LOGS:-$HERE/../logs}
SUP_PRIO=${SUP_PRIO:-20}
RT_PRIO=${RT_PRIO:-15}
USE_SUDO=${USE_SUDO:-auto}
CABLE_HOST=10.47.0.1
LAB_HOST=${GUARDIAN_HOST:-}
LAB_PORT=${GUARDIAN_PORT:-47470}
HAVE_LAB=0

# Pull --cable / --host out of the arguments; everything else is kept in order.
n=$#
while [ "$n" -gt 0 ]; do
  a=$1
  shift
  n=$((n - 1))
  case "$a" in
    --cable) LAB_HOST=$CABLE_HOST ;;
    --host)
      if [ "$n" -eq 0 ]; then
        echo "run_pi: --host expects IP[:PORT]" >&2
        exit 2
      fi
      LAB_HOST=$1
      shift
      n=$((n - 1))
      ;;
    --lab)
      HAVE_LAB=1
      set -- "$@" "$a"
      ;;
    *) set -- "$@" "$a" ;;
  esac
done
[ "$LAB_HOST" = cable ] && LAB_HOST=$CABLE_HOST
if [ -n "$LAB_HOST" ]; then
  if [ "$HAVE_LAB" = 1 ]; then
    echo "run_pi: --lab given, ignoring laptop host $LAB_HOST" >&2
  else
    case "$LAB_HOST" in
      *:*) ;;
      *) LAB_HOST=$LAB_HOST:$LAB_PORT ;;
    esac
    set -- --lab "$LAB_HOST" "$@"
    echo "run_pi: laptop simulator at $LAB_HOST" >&2
  fi
fi

# Link preflight: a slow or lossy Wi-Fi hop shows up as multi-second information
# ages and STALE_INFO disarms that no code change can fix. Three pings to the
# laptop make that visible before the run. LINK_CHECK=0 skips it.
LAB_TARGET=""
prev=""
for a in "$@"; do
  [ "$prev" = --lab ] && LAB_TARGET=${a%%:*}
  prev=$a
done
if [ -n "$LAB_TARGET" ] && [ "${LINK_CHECK:-1}" != 0 ]; then
  stats=$(ping -c 3 -t 6 "$LAB_TARGET" 2>&1 | awk '/round-trip/ { split($0, p, "="); split(p[2], v, "/"); printf "%.1f %.1f", v[2], v[3] }')
  if [ -z "$stats" ]; then
    echo "run_pi: WARNING no ping reply from $LAB_TARGET (wrong address, cable, or firewall?)" >&2
  else
    echo "run_pi: ping $LAB_TARGET avg/max ms: $(echo "$stats" | awk '{print $1 "/" $2}')" >&2
    if [ -n "$(echo "$stats" | awk '$1 > 20 || $2 > 100 { print "bad" }')" ]; then
      echo "run_pi: WARNING slow link to the laptop; expect STALE_INFO (try the cable: --cable)" >&2
    fi
  fi
fi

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
SUP_PID=""
SUP_SUDO=0
RT_PID=""

# Priority of the guardian_supervisor thread, e.g. "20r". A root-owned
# supervisor is invisible to a normal user's pidin, so fall back to sudo -n.
supervisor_prio() {
  p=$(pidin 2>/dev/null | awk '/guardian_supervisor/ && !/awk|pidin/ {print $4; exit}')
  if [ -z "$p" ] && sudo -n true 2>/dev/null; then
    p=$(sudo -n pidin 2>/dev/null | awk '/guardian_supervisor/ && !/awk|pidin/ {print $4; exit}')
  fi
  echo "$p"
}

start_supervisor() {
  # shellcheck disable=SC2086
  if [ "$1" = sudo ]; then
    sudo -n on -p "$SUP_PRIO" "$BIN/guardian_supervisor" $SUP_ARGS 2>"$SUP_LOG" &
  else
    on -p "$SUP_PRIO" "$BIN/guardian_supervisor" $SUP_ARGS 2>"$SUP_LOG" &
  fi
  SUP_PID=$!
  sleep 1
}

stop_supervisor() {
  [ -n "$SUP_PID" ] || return 0
  if [ "$SUP_SUDO" = 1 ]; then
    sudo -n kill "$SUP_PID" 2>/dev/null
  else
    kill "$SUP_PID" 2>/dev/null
  fi
  wait "$SUP_PID" 2>/dev/null
}

cleanup() {
  if [ -n "$RT_PID" ]; then
    kill "$RT_PID" 2>/dev/null
    wait "$RT_PID" 2>/dev/null
  fi
  stop_supervisor
  echo "run_pi: supervisor log $SUP_LOG" >&2
}
trap cleanup EXIT
trap 'exit 130' INT TERM

start_supervisor plain
if ! kill -0 "$SUP_PID" 2>/dev/null; then
  echo "run_pi: supervisor failed to start:" >&2
  cat "$SUP_LOG" >&2
  exit 1
fi

SUP_SEEN=$(supervisor_prio)
case "$SUP_SEEN" in
  "$SUP_PRIO"*) ;;
  *)
    if [ "$USE_SUDO" != never ] && sudo -n true 2>/dev/null; then
      echo "run_pi: supervisor at priority ${SUP_SEEN:-unknown}, retrying with sudo -n on -p $SUP_PRIO" >&2
      stop_supervisor
      start_supervisor sudo
      SUP_SUDO=1
      SUP_SEEN=$(supervisor_prio)
    fi
    ;;
esac

on -p "$RT_PRIO" "$BIN/guardian_rt" "$@" &
RT_PID=$!
sleep 1

SUP_SEEN=$(supervisor_prio)
RT_SEEN=$(pidin 2>/dev/null | awk '/guardian_rt/ && !/awk|pidin/ {print $4; exit}')
echo "run_pi: priorities supervisor=${SUP_SEEN:-exited} (want $SUP_PRIO) rt=${RT_SEEN:-exited} (want $RT_PRIO)" >&2
case "$SUP_SEEN" in
  "$SUP_PRIO"*) ;;
  *) echo "run_pi: WARNING supervisor is not at priority $SUP_PRIO" >&2 ;;
esac

wait "$RT_PID"
RT_PID=""

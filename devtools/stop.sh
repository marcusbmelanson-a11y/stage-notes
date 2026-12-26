#!/usr/bin/env bash
# Stop the test-bed server that start.sh launched (identified by devtools/server.pid).
set -u
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PIDFILE="$DEVTOOLS/server.pid"

if [ ! -f "$PIDFILE" ]; then
  echo "not running (no $PIDFILE)"
  exit 0
fi
PID="$(tr -d '[:space:]' < "$PIDFILE")"
if [ -z "$PID" ] || ! kill -0 "$PID" 2>/dev/null; then
  echo "not running (stale pid file removed)"
  rm -f "$PIDFILE"
  exit 0
fi
if ! tr '\0' ' ' < "/proc/$PID/cmdline" 2>/dev/null | grep -q "server.py"; then
  echo "pid $PID is not the test-bed server; leaving it alone and removing the stale pid file" >&2
  rm -f "$PIDFILE"
  exit 1
fi
kill "$PID"
for _ in $(seq 1 40); do
  if ! kill -0 "$PID" 2>/dev/null; then
    rm -f "$PIDFILE"
    echo "stopped (pid $PID)"
    exit 0
  fi
  sleep 0.25
done
echo "pid $PID did not exit after 10 s; sending SIGKILL" >&2
kill -9 "$PID" 2>/dev/null
rm -f "$PIDFILE"
exit 0

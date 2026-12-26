#!/usr/bin/env bash
# Start the Stage Notes test-bed server in the background (idempotent).
#   ./start.sh            -> starts it if http://127.0.0.1:8787/health is not answering, waits until healthy
# Environment: STAGENOTES_HOST (127.0.0.1), STAGENOTES_PORT (8787), STAGENOTES_PYTHON (python3)
set -u
DEVTOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST="${STAGENOTES_HOST:-127.0.0.1}"
PORT="${STAGENOTES_PORT:-8787}"
PYTHON="${STAGENOTES_PYTHON:-python3}"
URL="http://$HOST:$PORT"
PIDFILE="$DEVTOOLS/server.pid"

healthy() { curl -fsS --noproxy '*' -m 2 "$URL/health" 2>/dev/null | grep -q '"ok"'; }

if healthy; then
  echo "already running: $URL (pid $(cat "$PIDFILE" 2>/dev/null || echo unknown))"
  echo "app:   $URL/app/index.html"
  exit 0
fi

cd "$DEVTOOLS" || exit 1
nohup "$PYTHON" "$DEVTOOLS/server.py" --host "$HOST" --port "$PORT" >> "$DEVTOOLS/server.out" 2>&1 < /dev/null &
CHILD=$!
disown "$CHILD" 2>/dev/null || true

for _ in $(seq 1 240); do
  if healthy; then
    echo "started: $URL (pid $(cat "$PIDFILE" 2>/dev/null || echo "$CHILD"))"
    echo "app:   $URL/app/index.html"
    echo "smoke: $URL/devtools-smoke/index.html"
    echo "log:   $DEVTOOLS/server.log"
    exit 0
  fi
  if ! kill -0 "$CHILD" 2>/dev/null; then
    echo "server exited during start, last lines of $DEVTOOLS/server.out:" >&2
    tail -n 20 "$DEVTOOLS/server.out" >&2
    exit 1
  fi
  sleep 0.25
done
echo "timed out waiting for $URL/health (see $DEVTOOLS/server.out)" >&2
exit 1

#!/bin/sh
set -eu

# JSON-encode ABS_PUBLIC_URL safely so quotes or backslashes cannot break /koalashelf.json.
ABS_PUBLIC_URL_JSON="$(node -e 'process.stdout.write(JSON.stringify(process.env.ABS_PUBLIC_URL || ""))')"
export ABS_PUBLIC_URL_JSON

node /etc/caddy/proxy.mjs &
PROXY_PID=$!

caddy run --config /etc/caddy/Caddyfile --adapter caddyfile &
CADDY_PID=$!

cleanup() {
	kill -TERM "$PROXY_PID" "$CADDY_PID" 2>/dev/null || true
	wait "$PROXY_PID" "$CADDY_PID" 2>/dev/null || true
}
trap cleanup INT TERM

# Supervise both processes: if either exits, terminate the other so Docker restarts cleanly.
while kill -0 "$PROXY_PID" 2>/dev/null && kill -0 "$CADDY_PID" 2>/dev/null; do
	sleep 2
done

STATUS=0
if ! kill -0 "$PROXY_PID" 2>/dev/null; then
	wait "$PROXY_PID" || STATUS=$?
	kill -TERM "$CADDY_PID" 2>/dev/null || true
elif ! kill -0 "$CADDY_PID" 2>/dev/null; then
	wait "$CADDY_PID" || STATUS=$?
	kill -TERM "$PROXY_PID" 2>/dev/null || true
fi
exit "${STATUS:-1}"

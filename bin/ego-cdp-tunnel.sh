#!/bin/sh
# ego CDP tunnel — multi-routive (see ego-cdp-tunnel.mjs).
# Races ssh-forward / LAN portproxy / tailnet portproxy to ego's real CDP
# (snackyslaptop 127.0.0.1:9223), first-valid-wins on /json/version,
# auto-failover, drover helper-cdp shim fallback. Binds 127.0.0.1:25223
# and 127.0.0.1:9223 on pens. GET /healthz = route status.
set -u
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
# drop stale single-route tunnels from previous versions
pkill -f "ssh -N.*25223" 2>/dev/null
exec node "$DIR/ego-cdp-tunnel.mjs"

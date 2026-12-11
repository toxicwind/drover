#!/bin/sh
# ego lite CDP tunnel — persistent, self-checking, restart-safe.
# Binds 127.0.0.1:25223 on pens to the ego lite proxy on snackyslaptop
# (127.0.0.1:9222 via Windows portproxy 0.0.0.0:9222 -> 127.0.0.1:9223), plus
# 127.0.0.1:9223 -> laptop 127.0.0.1:9223 for the CDP websocket endpoint
# that /json/version returns (ws://127.0.0.1:9223/...).
# Exits non-zero when the forward cannot be established, so the supervisor restarts it.
set -u
HOST=snackyslaptop
LOCAL=25223
REMOTE=127.0.0.1:9222
WS_LOCAL=9223
WS_REMOTE=127.0.0.1:9223
# drop a stale tunnel from a previous run
pkill -f "ssh -N.*25223" 2>/dev/null
sleep 1
exec ssh -N \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -o StrictHostKeyChecking=accept-new \
  -o ConnectTimeout=10 \
  -L "${LOCAL}:${REMOTE}" -L "${WS_LOCAL}:${WS_REMOTE}" "${HOST}"

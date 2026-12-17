#!/bin/sh
# drover-launch.sh — WS token from kryptos at runtime (never in toml/argv).
export DROVER_TOKEN="$(/home/toxic/.local/bin/kryptos get DROVER_TOKEN 2>/dev/null)"
export EGO_BROWSER_BIN=/home/toxic/pens/control-plane/product/drover/bin/ego-ssh
cd /home/toxic/pens/control-plane/product/drover
exec /usr/bin/node bin/drover-host.mjs --ws --port 25222

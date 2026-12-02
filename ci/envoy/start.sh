#!/bin/bash
# Native gap: Envoy and Lighttpd need shared process supervision in the frontend image.
set -eu

lighttpd -D -f "$1" &
origin=$!
envoy -c /etc/portfolio/envoy.yaml --concurrency 1 --disable-hot-restart &
proxy=$!

trap 'kill "$proxy" "$origin" 2>/dev/null || true; wait "$proxy" "$origin" || true' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
wait -n "$origin" "$proxy"

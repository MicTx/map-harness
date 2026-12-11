#!/bin/sh
# Install map-harness dependencies (prebuilt release; no compilation).
# Usage: ./install.sh [--registry <url>]
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 24.22.3+ in 24.x or 26.13.1+ is required: https://nodejs.org (mirror: https://npmmirror.com/mirrors/node/)" >&2
  exit 1
fi
exec node map/bin/setup.mjs "$@"

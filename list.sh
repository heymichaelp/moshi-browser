#!/usr/bin/env bash
# List running Moshi-browser instances: name, URL, CDP endpoint, tabs.  list.sh [--json]
exec node "$(cd "$(dirname "$0")" && pwd)/mb.mjs" list "$@"

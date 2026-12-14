#!/bin/sh
cd "$(dirname "$0")" || exit 1
exec node --disable-warning=ExperimentalWarning _hub/src/server.mjs

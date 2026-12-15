#!/bin/sh
# Started by launchd as the worker's own account (see agent-runs-worker.plist).
# Loads the settings file, refusing one that another account could read (it
# holds the worker token), records the pid for log rotation, then becomes the
# worker process itself.
set -eu

ENV_FILE="${AGENT_RUNS_ENV_FILE:-$HOME/.config/agent-runs-worker/env}"
PID_FILE="${AGENT_RUNS_PID_FILE:-$HOME/logs/worker.pid}"

if [ ! -f "$ENV_FILE" ]; then
  echo "start.sh: no settings file at $ENV_FILE" >&2
  exit 1
fi
owner=$(stat -f '%Su' "$ENV_FILE")
mode=$(stat -f '%Lp' "$ENV_FILE")
if [ "$owner" != "$(id -un)" ]; then
  echo "start.sh: $ENV_FILE belongs to $owner, not $(id -un)" >&2
  exit 1
fi
case "$mode" in
  600 | 400) ;;
  *)
    echo "start.sh: $ENV_FILE is mode $mode; other accounts could read the token (chmod 600 it)" >&2
    exit 1
    ;;
esac

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

cd "$(dirname "$0")/.."
echo $$ >"$PID_FILE"
exec node index.mjs

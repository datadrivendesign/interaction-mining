#!/bin/sh
# Runs the dcc updater (update-dcc.mjs) with its settings loaded. launchd calls
# it every few minutes as the worker's account (see dcc-update.plist); by hand:
#
#   sudo -u agentruns -H /Users/agentruns/app/dcc-worker/deploy/update.sh --status
#   sudo -u agentruns -H /Users/agentruns/app/dcc-worker/deploy/update.sh --rollback
#
# The settings file holds no secret (the deploy key it names is a separate
# file), but it decides which code the worker runs, so it must belong to this
# account and nobody else may write to it.
set -eu

# The same PATH as dcc-update.plist, so a run by hand through sudo (which keeps
# the caller's PATH) still finds this account's Node 22 and corepack.
PATH="$HOME/node22/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PATH

ENV_FILE="${DCC_UPDATE_ENV_FILE:-$HOME/.config/agent-runs-worker/update.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "update.sh: no settings file at $ENV_FILE" >&2
  exit 1
fi
owner=$(stat -f '%Su' "$ENV_FILE")
mode=$(stat -f '%Lp' "$ENV_FILE")
if [ "$owner" != "$(id -un)" ]; then
  echo "update.sh: $ENV_FILE belongs to $owner, not $(id -un)" >&2
  exit 1
fi
case "$mode" in
  600 | 400 | 644 | 640 | 444 | 440) ;;
  *)
    echo "update.sh: $ENV_FILE is mode $mode; another account could change which code runs (chmod 644 it)" >&2
    exit 1
    ;;
esac

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

exec node "$(dirname "$0")/update-dcc.mjs" "$@"

#!/usr/bin/env bash
# Frees hosting disk quota before a new release is unpacked: removes every
# release directory except the ones the current and previous links point to,
# plus incoming directories a failed install left behind. Each release holds
# a full node_modules tree, and the cPanel account quota filled up after about
# twenty deployments (2026-12-17). Rollback only ever needs current/previous.
# Must run while the caller holds the releases .deploy.lock.
set -Eeuo pipefail

fail() { printf 'mcap-cpanel-prune: %s\n' "$*" >&2; exit 1; }
log() { printf 'mcap-cpanel-prune: %s\n' "$*"; }

releases_dir=${1:-}
current_link=${2:-}
previous_link=${3:-}

[[ "$releases_dir" == /* && "$releases_dir" != / && -d "$releases_dir" && ! -L "$releases_dir" ]] \
  || fail "releases directory must be an existing absolute non-root directory"
releases_dir=$(readlink -f -- "$releases_dir")

# Without a resolvable current release nothing is known to be safe to delete.
[[ -L "$current_link" ]] || { log "no current release link; nothing pruned"; exit 0; }
current_release=$(readlink -f -- "$current_link") || fail "current release link cannot be resolved"
[[ -d "$current_release" ]] || { log "current release link is broken; nothing pruned"; exit 0; }
previous_release=""
if [[ -L "$previous_link" ]]; then previous_release=$(readlink -f -- "$previous_link" || true); fi

pruned=0
shopt -s nullglob dotglob
for entry in "$releases_dir"/*; do
  name=${entry##*/}
  [[ -d "$entry" && ! -L "$entry" ]] || continue
  [[ "$entry" == "$current_release" || "$entry" == "$previous_release" ]] && continue
  if [[ "$name" =~ ^[a-z0-9][a-z0-9._-]{0,159}$ || "$name" =~ ^\.incoming\.[A-Za-z0-9]+$ ]]; then
    log "removing unused release $name"
    rm -rf -- "$entry"
    pruned=$((pruned + 1))
  fi
done
log "pruned $pruned unused release director$([[ $pruned == 1 ]] && echo y || echo ies)"

#!/bin/sh
# Keeps the vault clone in step with its remote: commit local edits, pull with
# rebase, push. Runs forever, every VAULT_SYNC_INTERVAL seconds (default 300).
# A failed step is logged and retried on the next round; it never deletes anything.
set -u
VAULT="${VAULT_PATH:-/vault}"
INTERVAL="${VAULT_SYNC_INTERVAL:-300}"
cd "$VAULT" || { echo "vault-sync: no vault at $VAULT" >&2; exit 1; }

log() { echo "vault-sync $(date -u +%Y-%m-%dT%H:%M:%SZ): $*"; }

while :; do
  if [ -n "$(git status --porcelain)" ]; then
    git add -A && git commit -q -m "auto: sync from server" && log "committed local changes"
  fi
  if git pull -q --rebase --autostash; then
    ahead="$(git rev-list --count '@{u}..HEAD' 2>/dev/null || echo 0)"
    if [ "$ahead" != "0" ]; then
      git push -q && log "pushed $ahead commit(s)" || log "push failed"
    fi
  else
    log "pull failed; aborting rebase and retrying next round"
    git rebase --abort 2>/dev/null
  fi
  sleep "$INTERVAL"
done

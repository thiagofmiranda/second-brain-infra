#!/bin/sh
# Encrypted, deduplicated backup of the vault with restic. Runs forever, every
# BACKUP_INTERVAL seconds (default: daily). Touches only the repository folder
# mounted at /repo; it never writes to the source (mounted read-only).
set -u
# With arguments, act as plain restic: docker compose run --rm backup snapshots
[ $# -gt 0 ] && exec restic "$@"
log() { echo "backup $(date -u +%Y-%m-%dT%H:%M:%SZ): $*"; }

if ! restic cat config >/dev/null 2>&1; then
  log "initializing repository in /repo"
  restic init || { log "init failed"; exit 1; }
fi

while :; do
  if restic backup --host second-brain --tag vault /source/vault; then
    # Retention applies only to snapshots inside this repository.
    restic forget --host second-brain --keep-daily 7 --keep-weekly 4 --keep-monthly 12 --prune \
      && log "backup ok" || log "forget/prune failed"
  else
    log "backup failed"
  fi
  sleep "${BACKUP_INTERVAL:-86400}"
done

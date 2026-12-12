#!/bin/sh
set -eu

umask 077
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-postern-sync}"
export COMPOSE_DISABLE_ENV_FILE=1
export POSTERN_SYNC_VOLUME_SUFFIX=''
volume_prefix="${COMPOSE_PROJECT_NAME}_sync-data"
data_dir=/var/lib/postern-sync

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

checksums() {
  (cd "$backup" && sha256sum image image-id data.tar)
}

backup_sync() {
  # Capture the exact container image, even if its registry tag has moved.
  previous_id=$(docker inspect --format '{{.Image}}' "$container")
  was_running=$(docker inspect --format '{{.State.Running}}' "$container")
  root=${POSTERN_SYNC_BACKUP_DIR:-"$HOME/.local/state/postern-sync/backups"}
  mkdir -p "$root"
  backup=$(mktemp -d "$root/$(date -u +%Y%m%dT%H%M%SZ).XXXXXXXX")
  docker inspect --format '{{.Config.Image}}' "$container" > "$backup/image"
  printf '%s\n' "$previous_id" > "$backup/image-id"

  docker compose stop sync
  writers=$(docker ps --quiet --filter "volume=$volume")
  [ -z "$writers" ] || fail "Another container is using $volume; refusing to migrate."
  if docker run --rm --network none --mount "type=volume,src=$volume,dst=$data_dir,readonly,volume-nocopy" \
      --entrypoint tar "$previous_id" -C "$data_dir" -cf - . > "$backup/data.tar" &&
      tar -tf "$backup/data.tar" ./sync.sqlite ./server.key > /dev/null &&
      checksums > "$backup/SHA256SUMS"; then
    printf 'Pre-upgrade backup: %s\n' "$backup" >&2
  else
    # The new binary has not run yet. Only the original container is safe here.
    if [ "$was_running" = true ]; then docker compose start sync; fi
    fail "Backup failed; no migration attempted. Incomplete backup: $backup"
  fi
}

restore_sync() {
  backup=$1
  expected=$(cat "$backup/SHA256SUMS")
  actual=$(checksums)
  [ "$actual" = "$expected" ] || fail 'Backup verification failed.'
  POSTERN_SYNC_IMAGE=$(cat "$backup/image")
  export POSTERN_SYNC_IMAGE
  image_id=$(docker image inspect --format '{{.Id}}' "$POSTERN_SYNC_IMAGE")
  [ "$image_id" = "$(cat "$backup/image-id")" ] || fail 'Image ID does not match the backup.'

  # Extract before switching services. Never overwrite a possibly migrated volume.
  POSTERN_SYNC_VOLUME_SUFFIX="-restore-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  volume="$volume_prefix$POSTERN_SYNC_VOLUME_SUFFIX"
  existing=$(docker volume ls --quiet --filter "name=$volume")
  [ -z "$existing" ] || fail "Restore volume $volume already exists."
  printf 'Restore volume: %s (POSTERN_SYNC_VOLUME_SUFFIX=%s)\n' "$volume" "$POSTERN_SYNC_VOLUME_SUFFIX" >&2
  docker compose run --rm --no-deps --pull never -T --entrypoint sh sync -ec '
    cd "$MYSSH_SYNC_DIR"
    [ -z "$(ls -A)" ]
    tar -xpf -
    test -s sync.sqlite && test -s server.key
  ' < "$backup/data.tar"
  docker compose stop sync
}

docker compose config --quiet
if [ "$#" -eq 2 ] && [ "$1" = --restore ]; then
  restore_sync "$2"
elif [ "$#" -eq 0 ]; then
  : "${POSTERN_SYNC_IMAGE:?Set POSTERN_SYNC_IMAGE to the registry image for this commit}"
  docker pull "$POSTERN_SYNC_IMAGE"
  container=$(docker compose ps --all --quiet sync)
  if [ -n "$container" ]; then
    volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postern-sync"}}{{.Name}}{{end}}{{end}}' "$container")
    case "$volume" in
      "$volume_prefix"|"$volume_prefix"-restore-*) POSTERN_SYNC_VOLUME_SUFFIX=${volume#"$volume_prefix"} ;;
      *) fail "Unexpected sync volume: $volume" ;;
    esac
    backup_sync
  else
    existing=$(docker volume ls --quiet --filter "name=$volume_prefix")
    [ -z "$existing" ] || fail "No sync container for existing volumes: $existing. Verify the image and restore a matching backup."
  fi
else
  fail 'Usage: sh scripts/ci/deploy-sync.sh [--restore BACKUP_DIRECTORY]'
fi

if ! docker compose up --detach --no-build --pull never --force-recreate --wait --wait-timeout 60 sync; then
  docker compose stop sync
  docker compose logs --tail 40 sync >&2 || true
  fail 'Sync failed. Do not start an older image on this volume. Use --restore with a matching pre-upgrade backup.'
fi

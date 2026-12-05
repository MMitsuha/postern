#!/bin/sh
set -eu

: "${POSTERN_SYNC_IMAGE:?Set POSTERN_SYNC_IMAGE to the registry image for this commit}"

start_sync() {
  docker compose up --detach --no-build --pull never --wait --wait-timeout 60 sync
}

docker compose config --quiet
docker pull "$POSTERN_SYNC_IMAGE"
previous_container=$(docker compose ps --quiet sync)
previous_image=''
if [ -n "$previous_container" ]; then
  previous_image=$(docker inspect --format '{{.Config.Image}}' "$previous_container")
fi

if start_sync; then exit 0; fi
docker compose logs --tail 40 sync >&2 || true
if [ -n "$previous_image" ] && [ "$previous_image" != "$POSTERN_SYNC_IMAGE" ]; then
  printf 'Restoring previous sync image %s\n' "$previous_image" >&2
  export POSTERN_SYNC_IMAGE="$previous_image"
  start_sync
fi
exit 1

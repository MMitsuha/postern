#!/bin/sh
set -eu

: "${POSTERN_SYNC_IMAGE:?Set POSTERN_SYNC_IMAGE to the image under test}"
export COMPOSE_PROJECT_NAME="postern-sync-test-${CI_JOB_ID:-$$}"
export COMPOSE_DISABLE_ENV_FILE=1
export MYSSH_SYNC_HOST_PORT=0
trap 'docker compose down --volumes' EXIT
trap 'exit 1' HUP INT TERM

start_sync() {
  docker compose up --detach --no-build --pull never --wait --wait-timeout 60 "$@" sync
}

start_sync
MYSSH_SYNC_PASSWORD=$(docker compose exec -T sync node -p "require('node:crypto').randomBytes(24).toString('hex')")
export MYSSH_SYNC_PASSWORD
docker compose exec -T -e MYSSH_SYNC_PASSWORD sync node /app/sync.mjs create-user smoke
start_sync --force-recreate
docker compose exec -T -e MYSSH_SYNC_PASSWORD sync node --input-type=module -e '
  const response = await fetch("http://sync:8787/v1/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "smoke", password: process.env.MYSSH_SYNC_PASSWORD })
  })
  if (response.status !== 200 || !(await response.json()).token) {
    throw new Error(`Login after container recreation failed (HTTP ${response.status})`)
  }
'

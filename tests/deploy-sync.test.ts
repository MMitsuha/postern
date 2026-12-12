import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const deploy = resolve('scripts/ci/deploy-sync.sh')
const volume = 'postern-sync_sync-data'

// Only Docker is simulated. Run the real shell script, tar and checksum tools
// against an isolated data directory, with no access to a Docker daemon.
const docker = `
docker() {
  target="postern-sync_sync-data\${POSTERN_SYNC_VOLUME_SUFFIX:-}"
  case "$1 $2" in
    "compose config"|"compose logs"|"pull "*) return 0 ;;
    "compose ps") if [ -f current ]; then echo container; fi ;;
    "inspect "*)
      case "$*" in
        *Mounts*) cat current ;;
        *Config.Image*) echo sync:old ;;
        *State.Running*) if [ -f running ]; then echo true; else echo false; fi ;;
        *) echo sha256:old ;;
      esac ;;
    "image inspect") echo "\${IMAGE_ID:-sha256:old}" ;;
    "volume ls") if [ -d "$target" ]; then echo "$target"; fi ;;
    "ps "*) if [ -f running ]; then echo writer; fi ;;
    "compose stop") rm -f running ;;
    "compose start") touch running ;;
    "run "*)
      [ ! -f running ] && [ -z "\${DISK_FULL:-}" ] || return 1
      case "$*" in *"$(cat current)"*"readonly"*"--entrypoint tar"*) ;; *) return 2 ;; esac
      tar -C "$(cat current)" -cf - . ;;
    "compose run")
      mkdir "$target" || return 1
      while [ "$1" != sync ]; do shift; done
      shift
      MYSSH_SYNC_DIR="$PWD/$target" sh "$@" ;;
    "compose up")
      mkdir -p "$target"
      echo "$target" > current
      echo "$POSTERN_SYNC_IMAGE:$target" >> starts
      touch running
      if [ "$POSTERN_SYNC_IMAGE" = sync:new ]; then
        echo migrated > "$target/sync.sqlite"
        [ -z "\${UNHEALTHY:-}" ] || return 1
      fi ;;
    *) echo "Unexpected docker invocation: $*" >&2; return 3 ;;
  esac
}
. "$DEPLOY"
`

describe.skipIf(process.platform === 'win32')('sync deployment', () => {
  let cwd: string
  beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(), 'postern-deploy-')) })
  afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

  function run(options: Record<string, string> = {}, ...args: string[]) {
    return spawnSync('/bin/sh', ['-c', docker, 'deploy', ...args], {
      cwd, encoding: 'utf8',
      env: {
        PATH: '/usr/bin:/bin:/sbin', HOME: cwd, DEPLOY: deploy, POSTERN_SYNC_IMAGE: 'sync:new',
        POSTERN_SYNC_BACKUP_DIR: join(cwd, 'backups'), DOCKER_HOST: 'unix://' + join(cwd, 'no-docker.sock'), ...options
      }
    })
  }

  const read = (path: string) => readFile(join(cwd, path), 'utf8')
  const files = { 'sync.sqlite': 'old database', 'server.key': 'old key', 'sync.sqlite-wal': 'old wal' }
  async function existingService() {
    await mkdir(join(cwd, volume))
    await writeFile(join(cwd, 'current'), volume)
    await writeFile(join(cwd, 'running'), '')
    for (const [name, content] of Object.entries(files)) await writeFile(join(cwd, volume, name), content)
  }

  it('supports a fresh deployment without a previous container or volume', async () => {
    const result = run()
    expect(result.status, result.stderr).toBe(0)
    expect(await read('starts')).toBe(`sync:new:${volume}\n`)
  })

  it('does not treat an orphaned data volume as a fresh install', async () => {
    await mkdir(join(cwd, volume))
    expect(run().status).toBe(1)
    expect(await readdir(cwd)).not.toContain('starts')
  })

  it('aborts before migration and restarts the unchanged service if backup fails', async () => {
    await existingService()
    expect(run({ DISK_FULL: '1' }).status).toBe(1)
    expect(await readdir(cwd)).toContain('running')
    expect(await readdir(cwd)).not.toContain('starts')
    expect(await read(`${volume}/sync.sqlite`)).toBe(files['sync.sqlite'])
  })

  it('does not migrate if the backup is missing the key', async () => {
    await existingService()
    await rm(join(cwd, volume, 'server.key'))
    expect(run().status).toBe(1)
    expect(await readdir(cwd)).not.toContain('starts')
  })

  it('stops on health failure and restores the matching image and cold backup on a fresh volume', async () => {
    await existingService()
    const failure = run({ UNHEALTHY: '1' })
    expect(failure.status).toBe(1)
    expect(await read('starts')).toBe(`sync:new:${volume}\n`)
    expect(await readdir(cwd)).not.toContain('running')
    const [snapshot] = await readdir(join(cwd, 'backups'))
    const backup = join(cwd, 'backups', snapshot)
    expect(failure.stderr).toContain(backup)
    const restore = run({}, '--restore', backup)
    expect(restore.status, restore.stderr).toBe(0)
    const target = (await read('current')).trim()
    expect(target).not.toBe(volume)
    expect(await read('starts')).toBe(`sync:new:${volume}\nsync:old:${target}\n`)
    for (const [name, content] of Object.entries(files)) expect(await read(`${target}/${name}`)).toBe(content)
    expect(await read(`${volume}/sync.sqlite`)).toBe('migrated\n')
    const retry = run()
    expect(retry.status, retry.stderr).toBe(0)
    expect((await read('current')).trim()).toBe(target)
    expect(await readdir(join(cwd, 'backups'))).toHaveLength(2)
  })

  it('rejects a replaced image tag or damaged archive without disturbing a healthy service', async () => {
    await existingService()
    expect(run().status).toBe(0)
    const [snapshot] = await readdir(join(cwd, 'backups'))
    const backup = join(cwd, 'backups', snapshot)
    expect(run({ IMAGE_ID: 'sha256:changed' }, '--restore', backup).status).toBe(1)
    await writeFile(join(backup, 'data.tar'), 'corrupted')
    expect(run({}, '--restore', backup).status).toBe(1)
    expect(await read('starts')).toBe(`sync:new:${volume}\n`)
    expect(await readdir(cwd)).toContain('running')
  })

  it('does not accept a truncated checksum file as a complete backup', async () => {
    await existingService()
    expect(run().status).toBe(0)
    const [snapshot] = await readdir(join(cwd, 'backups'))
    const backup = join(cwd, 'backups', snapshot)
    const sums = join(backup, 'SHA256SUMS')
    const [first] = (await readFile(sums, 'utf8')).split('\n')
    await writeFile(sums, first + '\n')
    expect(run({}, '--restore', backup).status).toBe(1)
    expect(await read('starts')).toBe(`sync:new:${volume}\n`)
  })
})

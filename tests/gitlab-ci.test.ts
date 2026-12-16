import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'

const path = new URL('../scripts/ci/expand-config.mjs', import.meta.url).href
const { pipeline } = await import(path)
const config = pipeline()

describe('GitLab pipeline contracts', () => {
  it('keeps the production gate behind the test and image stages', () => {
    const prod = config['.sync-production'].rules
    expect(prod[0]).toMatchObject({ if: '$CI_COMMIT_TAG', when: 'never' })
    expect(prod[1].if).toContain('$CI_PIPELINE_SOURCE == "push"')
    expect(prod[1].if).toContain('$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH')
    expect(prod[1].if).toContain('$CI_COMMIT_REF_PROTECTED == "true"')
    expect(prod[1].changes).toEqual(config['sync:audit'].rules[0].changes)
    expect(prod[1].changes).not.toContain('.gitlab-ci.yml')
    expect(config['sync:image'].needs.map((job: { job: string }) => job.job).sort()).toEqual(['audit', 'sync:audit', 'verify'])
    expect(config['sync:deploy']).toMatchObject({
      extends: '.sync-production', stage: 'deploy', dependencies: [], interruptible: false,
      resource_group: 'postern-sync-production', tags: ['deploy', 'arm64']
    })
    expect(config['sync:deploy'].needs).toBeUndefined()
    expect(config.stages.indexOf('deploy')).toBeGreaterThan(config.stages.indexOf('package'))
  })

  it('passes each build only to its matching package and exposes every release asset', async () => {
    const manifest = config['update:manifest']
    const links: { url: string }[] = config.release.release.assets.links
    expect(config.release.dependencies).toEqual([])
    expect(config.release.needs).toBeUndefined()
    expect(config.release.extends).toBe('.native-release')
    expect(new Set(links.map(link => link.url)).size).toBe(9)
    for (const [target, source, script] of [
      ['linux', 'verify', 'linux-package.sh'],
      ['macos', 'macos:test', 'macos-package.sh'],
      ['windows', 'windows:test', 'windows-package.ps1']
    ]) {
      const job = target + ':package'
      expect(config[job].dependencies).toEqual([source])
      expect(config[source].extends).toContain('.desktop-verify')
      expect(manifest.dependencies).toContain(job)
      const pack = await readFile('scripts/ci/' + script, 'utf8')
      const assets = links.filter(link => link.url.endsWith('?job=' + encodeURIComponent(job)))
      expect(assets).toHaveLength(3)
      for (const { url } of assets) expect(pack).toContain(url.split('/raw/')[1].split('?')[0].split('/')[1])
    }
  })

  it('keeps untrusted merge requests on container runners', () => {
    expect(config.default.tags).toEqual(['docker', 'arm64'])
    expect(config['mobile:test'].tags).toEqual(['docker', 'amd64'])
    for (const platform of ['macos', 'windows']) {
      for (const kind of ['test', 'e2e', 'package']) {
        const job = config[platform + ':' + kind]
        const rule = config[kind === 'package' ? '.native-release' : '.native-' + kind]
        expect(job.extends).toContain('.' + platform)
        expect(job.extends).toContain(kind === 'package' ? '.native-release' : '.native-' + kind)
        expect(rule.rules[0].if).toContain('$POSTERN_NATIVE_CI == "true"')
        expect(rule.rules[0].if).not.toContain('merge_request_event')
      }
    }
  })
})

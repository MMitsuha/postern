import { describe, expect, it } from 'vitest'
import { resolve, sep } from 'node:path'
import { planDownloadTargets, safeDownloadName } from '../electron/download-paths'

describe('safe local download names', () => {
  it('neutralizes separators and Windows device names in remote file names', () => {
    expect(safeDownloadName('/srv/share/..\\..\\Users\\Public\\evil.bat')).toBe('.._.._Users_Public_evil.bat')
    expect(safeDownloadName('/srv/share/CON.txt')).toBe('_CON.txt')
    expect(safeDownloadName('/srv/share/a:b*c?.txt')).toBe('a_b_c_.txt')
    expect(safeDownloadName('/srv/share/trailing... ')).toBe('trailing')
    expect(safeDownloadName('/srv/share/..')).toBeNull()
    expect(safeDownloadName('/srv/share/.')).toBeNull()
    expect(safeDownloadName('/srv/share/')).toBe('share')
  })

  it('keeps every directory target inside the chosen folder', () => {
    const root = resolve('/downloads')
    const plan = planDownloadTargets(['/srv/a.txt', '/srv/..\\evil.txt', '/srv/..'], root, false)
    expect(plan.skipped.map(item => item.name)).toContain('..')
    expect(plan.targets).toHaveLength(2)
    for (const item of plan.targets) {
      expect(item.target.startsWith(root + sep)).toBe(true)
      expect(item.name.includes('\\')).toBe(false)
    }
    const driveRoot = planDownloadTargets(['/srv/readme.txt'], resolve('/'), false)
    expect(driveRoot.targets).toHaveLength(1)
    expect(driveRoot.targets[0].target).toBe(resolve('/readme.txt'))
  })

  it('disambiguates case-only name collisions instead of overwriting', () => {
    const plan = planDownloadTargets(['/srv/README', '/srv/readme', '/srv/README.md'], resolve('/downloads'), false)
    expect(plan.targets.map(item => item.name)).toEqual(['README', 'readme (2)', 'README.md'])
    expect(new Set(plan.targets.map(item => item.target.toLowerCase())).size).toBe(3)
  })

  it('disambiguates canonically equivalent names, including numbered candidates', () => {
    const sources = ['/srv/caf\u00e9.txt', '/srv/caf\u00e9 (2).txt', '/srv/CAFE\u0301.txt']
    const plan = planDownloadTargets(sources, resolve('/downloads'), false)
    expect(plan.targets.map(item => item.source)).toEqual(sources)
    expect(plan.targets.map(item => item.name)).toEqual(['caf\u00e9.txt', 'caf\u00e9 (2).txt', 'CAFE\u0301 (3).txt'])
  })

  it('honors a single explicit save-dialog destination', () => {
    const plan = planDownloadTargets(['/srv/report.txt'], resolve('/chosen/name.txt'), true)
    expect(plan.targets).toEqual([{ source: '/srv/report.txt', name: 'report.txt', target: resolve('/chosen/name.txt') }])
  })
})

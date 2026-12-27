import { describe, expect, it } from 'vitest'
import { mergeText, resolveMerge } from '../src/renderer/pages/file-merge'

describe('three-way file merging', () => {
  it.each(['\n', '\r\n', '\r'])('requires a choice when removing %j would join an appended line to the previous one', eol => {
    const base = 'x=1' + eol
    for (const extra of ['y=3', 'y=3' + eol, eol]) {
      const appended = base + extra
      for (const [draft, remote] of [['x=2', appended], [appended, 'x=2']]) {
        const plan = mergeText(base, draft, remote)
        expect(plan.conflicts).toEqual([{ line: 1, base, draft, remote }])
        expect(resolveMerge(plan, {})).toBeUndefined()
        expect(resolveMerge(plan, { 0: 'draft' })).toBe(draft)
        expect(resolveMerge(plan, { 0: 'remote' })).toBe(remote)
      }
      const plan = mergeText(base, 'x=2' + eol, appended)
      expect(resolveMerge(plan, {})).toBe('x=2' + eol + extra)
    }
  })

  it('keeps unrelated earlier changes out of a missing-newline conflict at EOF', () => {
    const plan = mergeText('a\nb\nx=1\n', 'A\nb\nx=2', 'a\nB\nx=1\ny=3\n')
    expect(plan.conflicts).toEqual([{ line: 3, base: 'x=1\n', draft: 'x=2', remote: 'x=1\ny=3\n' }])
    expect(resolveMerge(plan, { 0: 'draft' })).toBe('A\nB\nx=2')
    expect(resolveMerge(plan, { 0: 'remote' })).toBe('A\nB\nx=1\ny=3\n')
  })

  it.each([
    ['a\nb\nc\n', 'A\nb\nc\n', 'a\nB\nc\n', 'A\nB\nc\n'],
    ['a\nb\nc', 'a\nc', '0\na\nb\nc', '0\na\nc'],
    ['a\nb\n', 'a\nx\nb\n', 'a\nB\n', 'a\nx\nB\n'],
    ['a\nb\n', 'a\nx\nb\n', 'A\nb\n', 'A\nx\nb\n'],
    ['a\nb\n', 'a\nb\nx\n', 'a\nb\nx\n', 'a\nb\nx\n'],
    ['a\nb\nc', 'A\nb\nc', 'A\nB\nc', 'A\nB\nc'],
    ['a\nb\nc', 'A\nB\nc', 'a\nnew\nb\nc', 'A\nnew\nB\nc'],
    ['甲\r\n乙\r\n丙', '改\n乙\n丙', '甲\r\n乙\r\n完', '改\r\n乙\r\n完'],
    ['', 'x\n', '', 'x\n'],
    ['a\nb\n', 'A\nb\n', 'a\nb', 'A\nb']
  ])('combines non-overlapping or identical edits to %j', (base, draft, remote, result) => {
    for (const [left, right] of [[draft, remote], [remote, draft]]) {
      const plan = mergeText(base, left, right)
      expect(plan.conflicts).toHaveLength(0)
      expect(resolveMerge(plan, {})).toBe(result)
    }
  })

  it('requires an explicit choice at every conflict while preserving independent edits', () => {
    const plan = mergeText('a\nb\nc\nd\ne', 'A\nb\nC\nd\nE', 'α\nb\nγ\nd\ne')
    expect(plan.conflicts).toEqual([
      { line: 1, base: 'a\n', draft: 'A\n', remote: 'α\n' },
      { line: 3, base: 'c\n', draft: 'C\n', remote: 'γ\n' }
    ])
    expect(resolveMerge(plan, { 0: 'remote' })).toBeUndefined()
    expect(resolveMerge(plan, { 0: 'remote', 1: 'draft' })).toBe('α\nb\nC\nd\nE')
  })

  it.each([
    ['', '第一行', '另一行'],
    ['a\nb', 'a\nx\nb', 'a\ny\nb'],
    ['a\nb\nc\nd', 'a\nd', 'a\nb\ny\nc\nd'],
    ['a\nb\nc\nd\ne', 'a\nB\nc\nD\ne', 'a\njoined\ne']
  ])('groups intersecting edits to %j without losing context', (base, draft, remote) => {
    const plan = mergeText(base, draft, remote)
    expect(plan.conflicts).toHaveLength(1)
    expect(resolveMerge(plan, { 0: 'draft' })).toBe(draft)
    expect(resolveMerge(plan, { 0: 'remote' })).toBe(remote)
  })

  it('preserves independent lines immediately adjacent to a conflict in both replacement runs', () => {
    const plan = mergeText('a\nb\nc\nd', 'a\nB\nC\nd', 'a\nb\nC2\nD')
    expect(plan.conflicts).toEqual([{ line: 3, base: 'c\n', draft: 'C\n', remote: 'C2\n' }])
    expect(resolveMerge(plan, { 0: 'draft' })).toBe('a\nB\nC\nD')
    expect(resolveMerge(plan, { 0: 'remote' })).toBe('a\nB\nC2\nD')
  })
})

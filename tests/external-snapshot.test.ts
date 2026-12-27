import { expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { ExternalEdits } from '../electron/external-edit'

it('releases external copies with their original window after its SSH connection is gone', async () => {
  const edits = new ExternalEdits(async () => '')
  const owner = {}, other = {}
  const id = await edits.start('closed-session', 'draft', undefined, owner)
  expect(edits.belongsTo(id, other)).toBe(false)
  edits.clearOwner(other)
  expect(edits.belongsTo(id, owner)).toBe(true)
  edits.clearOwner(owner)
  await expect(edits.read('closed-session', id)).rejects.toThrow('关闭')
})

it('snapshots the latest saved text on lock, removes the temporary file and isolates the result by session', async () => {
  let path = ''
  const edits = new ExternalEdits(async file => { path = file; return '' })
  const id = await edits.start('host-a', 'base', () => {})
  try {
    await writeFile(path, 'latest\n')
    await edits.lock()
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(edits.read('host-b', id)).rejects.toThrow()
    await expect(edits.read('host-a', id)).resolves.toBe('latest\n')
  } finally {
    await edits.close(id)
  }
  await expect(edits.read('host-a', id)).rejects.toThrow()
})

it('retains a copy that cannot yet be read as UTF-8 instead of discarding the only external draft', async () => {
  let path = ''
  const edits = new ExternalEdits(async file => { path = file; return '' })
  const id = await edits.start('host', 'base')
  try {
    await writeFile(path, Buffer.from([0xe4, 0xb8]))
    await edits.lock()
    await expect(readFile(path)).resolves.toEqual(Buffer.from([0xe4, 0xb8]))
    await writeFile(path, '完整')
    await expect(edits.read('host', id)).resolves.toBe('完整')
  } finally {
    await edits.close(id)
  }
})

import { afterEach, expect, it, vi } from 'vitest'
import { RevisionStream } from '../electron/sync-events'
import { SyncUnauthorized } from '../electron/sync'

const endpoint = 'https://sync.example/prefix', token = 'test-session'
const signal = () => new AbortController().signal
afterEach(() => vi.unstubAllGlobals())

function sse() {
  let output!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(controller) { output = controller } })
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    send: (text: string) => output.enqueue(new TextEncoder().encode(text)), end: () => output.close()
  }
}

it('keeps the same authenticated stream across local edits and coalesces split and batched frames', async () => {
  const server = sse(), feed = new RevisionStream(endpoint, token)
  const request = vi.fn<typeof fetch>().mockResolvedValue(server.response)
  vi.stubGlobal('fetch', request)
  const localEdit = new AbortController()
  const waiting = feed.wait(2, localEdit.signal)
  localEdit.abort()
  await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  expect(request).toHaveBeenCalledWith(endpoint + '/v2/events', expect.objectContaining({ redirect: 'error', headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token } }))
  expect(request.mock.calls[0][1]?.signal?.aborted).toBe(false)
  const incoming = feed.wait(2, signal())
  server.send('data: {"revi')
  server.send('sion":2}\r\n\r\ndata: {"revision":3}\r\n\r\ndata: {"revision":4}\r\n\r\n')
  expect(await incoming).toBe(true)
  const revoked = feed.wait(4, signal())
  server.send('data: {"revoked":true}\n\n')
  await expect(revoked).rejects.toBeInstanceOf(SyncUnauthorized)
  expect(request).toHaveBeenCalledTimes(1)
  feed.close()
})

it('reconnects after a dropped stream and sees changes committed while offline', async () => {
  const first = sse(), second = sse(), feed = new RevisionStream(endpoint, token)
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(first.response).mockResolvedValueOnce(second.response)
  vi.stubGlobal('fetch', request)
  const lost = feed.wait(1, signal())
  first.end()
  await expect(lost).rejects.toThrow('连接中断')
  const caughtUp = feed.wait(1, signal())
  second.send('data: {"revision":6}\n\n')
  expect(await caughtUp).toBe(true)
  feed.close()
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true)
  second.end()
})

it('falls back once to authenticated long polling on older v2 servers', async () => {
  const feed = new RevisionStream(endpoint, token)
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 405 }))
    .mockResolvedValueOnce(Response.json({ revision: 3 })).mockResolvedValueOnce(Response.json({ revision: 3 }))
  vi.stubGlobal('fetch', request)
  expect(await feed.wait(2, signal())).toBe(true)
  expect(await feed.wait(3, signal())).toBe(false)
  expect(request.mock.calls.map(([url]) => url)).toEqual(['/v2/events', '/v2/changes', '/v2/changes'].map(path => endpoint + path))
  feed.close()
})

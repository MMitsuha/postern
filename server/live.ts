import { WebSocketServer, WebSocket } from 'ws'
import type { Server } from 'node:http'
import type { SyncStore } from './store'
import { publicError } from './http'
import { ops } from '../src/shared/team'

export function liveSockets(server: Server, store: SyncStore) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 200000, perMessageDeflate: false })
  const links = new Map<WebSocket, string>()
  let closed = false
  function wake(room?: string, except?: WebSocket) {
    if (closed) return
    for (const [ws, id] of links)
      if ((!room || room === id) && ws !== except && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 65536)
        ws.send('wake')
  }
  server.on('upgrade', (req, socket, head) => {
    const token = /^Bearer ([0-9a-f]{64})$/i.exec(req.headers.authorization ?? '')?.[1]
    if (closed || req.url !== '/v2/live' || !token || req.headers.origin || wss.clients.size >= 120) {
      socket.destroy()
      return
    }
    try {
      store.accounts.authenticate(token, 'desktop')
    } catch {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate())
      ws.on('close', () => links.delete(ws))
      ws.on('message', (bytes) => {
        try {
          const action = ops.parse(JSON.parse(bytes.toString()))
          if (action.op !== 'tick' || (links.has(ws) && links.get(ws) !== action.id) || ws.bufferedAmount > 2000000) {
            ws.close(1008)
            return
          }
          const actor = store.accounts.authenticate(token, 'desktop')
          const state = store.teams.run(actor, action)
          links.set(ws, action.id)
          ws.send(JSON.stringify({ state }))
          if (action.box || action.cols !== undefined) wake(action.id, ws)
        } catch (e) {
          const { status, message } = publicError(e)
          ws.send(JSON.stringify({ status, message }))
          if (status !== 429) ws.close(1008)
        }
      })
    })
  })
  return {
    wake,
    close() {
      if (closed) return
      closed = true
      links.clear()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
    }
  }
}

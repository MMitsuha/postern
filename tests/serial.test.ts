import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { Peripherals } from '../electron/peripherals'
import type { SessionEvent } from '../src/shared/api'

it.runIf(process.platform !== 'win32' && existsSync('/usr/bin/python3'))(
  'exchanges bytes over a virtual serial line and closes the device',
  async () => {
    const bridge = spawn('/usr/bin/python3', [
      '-c',
      [
        'import os,pty,tty',
        'master,slave=pty.openpty()',
        'tty.setraw(slave)',
        'print(os.ttyname(slave),flush=True)',
        'while True:',
        ' data=os.read(master,1024)',
        ' if not data:break',
        ' os.write(master,data)'
      ].join('\n')
    ])
    const events: SessionEvent[] = []
    const io = new Peripherals((event) => events.push(event))
    const id = randomUUID()
    try {
      const [line] = await once(bridge.stdout, 'data')
      const path = String(line).trim()
      vi.spyOn(io, 'list').mockResolvedValue([path])
      await io.open({
        id,
        cols: 80,
        rows: 24,
        target: { kind: 'serial', path, baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', rtscts: false }
      })
      await vi.waitFor(() => expect(events.find((e) => e.type === 'ready')).toBeTruthy(), { timeout: 2000 })
      io.write(id, 'hello')
      await vi.waitFor(() => expect(events.some((e) => e.type === 'data' && e.data === 'hello')).toBe(true), {
        timeout: 2000
      })
      io.disconnect(id)
      expect(io.activeCount).toBe(0)
    } finally {
      io.closeAll()
      bridge.kill()
    }
  }
)

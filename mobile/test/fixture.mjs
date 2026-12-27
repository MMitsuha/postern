import ssh2 from 'ssh2'
import { connect } from 'node:net'
import { fixtureHostKey } from '../../scripts/fixture-key.mjs'
const hostKey = fixtureHostKey()
// Only emulate the tmux operations exercised by the mobile client. Never
// execute remote commands or access the developer's own tmux server.
const mux = new Set()
const clients = new Set()
const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
  clients.add(client)
  client.on('close', () => clients.delete(client))
  client.on('error', () => {})
  client.on('authentication', ctx => {
    if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'fixture-only') ctx.accept()
    else ctx.reject()
  })
  client.on('request',(accept,reject,name,info)=>{
    if (name==='cancel-tcpip-forward') return accept?.()
    if (name!=='tcpip-forward' || info.bindAddr!=='127.0.0.1') return reject?.()
    accept?.()
    setTimeout(()=>client.forwardOut(info.bindAddr,info.bindPort,'127.0.0.1',4321,(error,stream)=>{
      if (error) return
      stream.on('error',()=>{})
      stream.write('incoming')
    }),50)
  })
  client.on('tcpip', (accept, reject, { destIP, destPort }) => {
    if (destIP === 'echo.test' && destPort === 1234) {
      const stream = accept()
      stream.on('error', () => {})
      stream.on('data', data => stream.write(data))
      return
    }
    const preview = destIP === '127.0.0.1' && destPort === Number(process.env.TEST_PREVIEW_PORT)
    if (!preview && (destIP !== 'behind.test' || destPort !== 22)) return reject()
    const stream = accept()
    const target = connect(preview ? destPort : server.address().port, '127.0.0.1')
    stream.on('error', () => target.destroy())
    target.on('error', () => stream.destroy())
    stream.pipe(target).pipe(stream)
  })
  client.on('session', accept => {
    const session = accept()
    let hasPty = false
    session.on('exec',(allow,deny,{command})=>{
      if (process.env.TEST_TMUX && command.includes('tmux ')) {
        const stream = allow()
        stream.on('error', () => {})
        const end = (code, error) => {
          if (error) stream.stderr.write(error)
          stream.exit(code)
          stream.end()
        }
        if (process.env.TEST_TMUX === 'missing') return end(127, 'tmux: not found')
        if (command === "tmux list-sessions -F '#{session_name}'" && !hasPty) {
          if (!mux.size) return end(1, 'no server running on fixture')
          stream.write([...mux, 'not supported', 'bad;name'].join('\n') + '\n')
          return end(0)
        }
        const create = /^tmux new-session -d -s '([\w-]+)'$/.exec(command)
        if (create && !hasPty && !mux.has(create[1])) {
          mux.add(create[1])
          return end(0)
        }
        const rename = /^tmux rename-session -t '=([\w-]+)' '([\w-]+)'$/.exec(command)
        if (rename && !hasPty && mux.has(rename[1]) && !mux.has(rename[2])) {
          mux.delete(rename[1])
          mux.add(rename[2])
          return end(0)
        }
        const enter = /^tmux attach-session -t '=([\w-]+)'$/.exec(command)
        if (enter && hasPty && mux.has(enter[1])) {
          stream.write('attached:' + enter[1])
          // Keep this PTY open on EOF. It should receive CHANNEL_CLOSE.
          stream.on('data', data => stream.write('tmux:' + data))
          return
        }
        return end(1, 'invalid fixture operation')
      }
      if(!command.includes('mosh-server') || !process.env.TEST_MOSH_PORT) return deny()
      const shell=allow()
      shell.write('MOSH CONNECT '+process.env.TEST_MOSH_PORT+' AAAAAAAAAAAAAAAAAAAAAA\n')
      shell.exit(0)
      shell.end()
    })
    session.on('sftp', accept => {
      const sftp = accept()
      sftp.on('end', () => sftp.end())
      sftp.on('error', () => {})
      const files = new Map()
      if (process.env.TEST_TMUX) files.set('/srv/work.txt', Buffer.from('SFTP\n示例\nline three'))
      const ok = id => sftp.status(id, 0)
      sftp.on('REALPATH', (id, path) => path === '/var' || (process.env.TEST_TMUX && path === '/srv')
        ? sftp.name(id, [{ filename: path + '/', longname: path + '/', attrs: { mode: 0o040700 } }])
        : sftp.status(id, 2))
      let listed = false
      sftp.on('OPENDIR', (id, path) => path === '/var/' ? sftp.handle(id, Buffer.from(path)) : sftp.status(id, 2))
      sftp.on('READDIR', (id) => {
        if (listed) return sftp.status(id, 1)
        listed = true
        sftp.name(id, ['log', 'local', 'login.txt', 'log;date', '.private'].map(filename => ({
          filename, longname: filename, attrs: { mode: filename.endsWith('.txt') ? 0o100600 : 0o040700 }
        })))
      })
      sftp.on('OPEN', (id, path, flags) => {
        if ((flags & 32) && files.has(path)) return sftp.status(id, 4)
        if (flags & 8) files.set(path, Buffer.alloc(0))
        if (!files.has(path)) return sftp.status(id, 2)
        sftp.handle(id, Buffer.from(path))
      })
      sftp.on('FSETSTAT', ok).on('SETSTAT', ok).on('CLOSE', ok)
      sftp.on('LSTAT', (id, path) => files.has(path)
        ? sftp.attrs(id, { mode: 0o100600, size: files.get(path).length }) : sftp.status(id, 2))
      sftp.on('WRITE', (id, handle, offset, data) => {
        const path = handle.toString()
        // Grow geometrically so a multi-MiB test upload does not copy the
        // entire file on every SFTP write. Track the visible length separately.
        const previous = files.get(path)
        const size = Math.max(previous.length, offset + data.length)
        let storage = Buffer.from(previous.buffer)
        if (storage.length < size) {
          storage = Buffer.alloc(Math.max(size, storage.length * 2))
          previous.copy(storage)
        }
        data.copy(storage, offset)
        files.set(path, storage.subarray(0, size))
        ok(id)
      })
      sftp.on('READ', (id, handle, offset, length) => {
        const bytes = files.get(handle.toString()).subarray(offset,offset+length)
        if (bytes.length) sftp.data(id, bytes)
        else sftp.status(id,1)
      })
      sftp.on('RENAME', (id, from, to) => {
        files.set(to, files.get(from)); files.delete(from); ok(id)
      })
      sftp.on('REMOVE', (id, path) => { files.delete(path); ok(id) })
    })
    session.on('pty', accept => { hasPty = true; accept?.() })
    session.on('window-change', accept => accept?.())
    session.on('shell', accept => {
      const shell = accept()
      shell.on('error', () => {})
      shell.on('data', data => shell.write('echo:' + data))
    })
  })
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
process.stdin.resume()
if (process.env.TEST_TMUX) process.stdin.on('data', command => {
  if (command.toString().trim() === 'disconnect') for (const client of clients) client.end()
})
process.stdin.on('end', () => process.exit(0))

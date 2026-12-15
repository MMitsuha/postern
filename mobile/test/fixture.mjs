import ssh2 from 'ssh2'
import { connect } from 'node:net'
const { private: hostKey } = ssh2.utils.generateKeyPairSync('ed25519')
const server = new ssh2.Server({ hostKeys: [hostKey] }, client => {
  client.on('error', () => {})
  client.on('authentication', ctx => {
    if (ctx.method === 'password' && ctx.username === 'tester' && ctx.password === 'fixture-only') ctx.accept()
    else ctx.reject()
  })
  client.on('tcpip', (accept, reject, { destIP, destPort }) => {
    if (destIP !== 'behind.test' || destPort !== 22) return reject()
    const stream = accept()
    const target = connect(server.address().port, '127.0.0.1')
    stream.on('error', () => target.destroy())
    target.on('error', () => stream.destroy())
    stream.pipe(target).pipe(stream)
  })
  client.on('session', accept => {
    const session = accept()
    session.on('pty', accept => accept?.())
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
process.stdin.on('end', () => process.exit(0))

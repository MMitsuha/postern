import { generateKeyPairSync } from 'node:crypto'

// Use a fresh PEM host key for each loopback server. This keeps the SSH
// transport tests independent of the OpenSSH key generator under test.
export function fixtureHostKey() {
  return generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'sec1', format: 'pem' })
}

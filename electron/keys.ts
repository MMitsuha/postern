import { utils } from 'ssh2'

export type KeyAlgorithm = 'ed25519' | 'rsa' | 'ecdsa'
export type KeyRequest = {
  type: KeyAlgorithm
  bits?: number
  curve?: number
  passphrase?: string
  comment?: string
}

// Generates a private key entirely in the main process. Only the resulting
// private key and passphrase are sealed into the system credential store.
export function generateKey(request: KeyRequest): Promise<{ private: string; public: string }> {
  const comment = request.comment || 'user@postern'
  const options: { comment: string; bits?: number; passphrase?: string; cipher?: string } = { comment }
  if (request.type === 'rsa') {
    const bits = request.bits && [2048, 3072, 4096, 8192].includes(request.bits) ? request.bits : 3072
    options.bits = bits
  }
  if (request.type === 'ecdsa') {
    options.bits = request.curve && [256, 384, 521].includes(request.curve) ? request.curve : 256
  }
  if (request.passphrase) { options.passphrase = request.passphrase; options.cipher = 'aes256-ctr' }
  return new Promise((resolve, reject) => {
    utils.generateKeyPair(request.type, options, (error, pair) => error ? reject(error) : resolve({ private: pair.private, public: pair.public }))
  })
}

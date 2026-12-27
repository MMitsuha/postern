import { utils } from 'ssh2'

export type KeyAlgorithm = 'ed25519' | 'rsa' | 'ecdsa'
export type KeyRequest = {
  type: KeyAlgorithm
  bits?: number
  curve?: number
  passphrase?: string
  comment?: string
}

function generateRawKeyPair(
  type: KeyAlgorithm,
  options: { comment: string; bits?: number; passphrase?: string; cipher?: string }
): Promise<{ private: string; public: string }> {
  return new Promise((resolve, reject) => {
    utils.generateKeyPair(type, options, (error, pair) => error ? reject(error) : resolve({ private: pair.private, public: pair.public }))
  })
}

function isValidKeyPair(pair: { private: string; public: string }, passphrase?: string): boolean {
  // ssh2@1.17.0 strips all leading 0x00 bytes from the Ed25519 SPKI BitString
  // instead of only the 1-byte unused-bits prefix, corrupting ~1/256 keys whose
  // public key starts with 0x00. Verify both keys round-trip before returning.
  const pub = utils.parseKey(pair.public)
  if (pub instanceof Error || Array.isArray(pub)) return false
  const priv = utils.parseKey(pair.private, passphrase)
  return !(priv instanceof Error || Array.isArray(priv))
}

// Generates a private key entirely in the main process. Only the resulting
// private key and passphrase are sealed into the system credential store.
export async function generateKey(request: KeyRequest): Promise<{ private: string; public: string }> {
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
  for (let attempt = 0; attempt < 16; attempt++) {
    const pair = await generateRawKeyPair(request.type, options)
    if (isValidKeyPair(pair, request.passphrase)) return pair
  }
  throw new Error('生成有效 SSH 密钥失败，请重试。')
}

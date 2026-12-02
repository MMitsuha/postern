import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`Cannot download ${url}: HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

// node-gyp 12's streaming download uses the tar 7 API. Supplying a verified
// archive uses the file extraction path, which also works with tar 8.
const baseUrl = `https://nodejs.org/dist/${process.version}`
const filename = `node-${process.version}-headers.tar.gz`
const [archive, checksums] = await Promise.all([
  download(`${baseUrl}/${filename}`),
  download(`${baseUrl}/SHASUMS256.txt`)
])
const expected = checksums.toString('utf8').split(/\r?\n/)
  .map(line => line.split(/\s+/))
  .find(([, name]) => name === filename)?.[0]
const actual = createHash('sha256').update(archive).digest('hex')
if (actual !== expected) throw new Error(`Node.js checksum verification failed for ${filename}`)

const directory = await mkdtemp(join(tmpdir(), 'postern-node-headers-'))
try {
  const tarball = join(directory, filename)
  await writeFile(tarball, archive)
  execFileSync(process.execPath, [process.env.npm_execpath, 'ci', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
    env: { ...process.env, npm_package_config_node_gyp_tarball: tarball }
  })
} finally {
  await rm(directory, { recursive: true, force: true })
}

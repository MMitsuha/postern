import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const directory = new URL('../build/', import.meta.url)
const source = fileURLToPath(new URL('../src/renderer/postern.svg', import.meta.url))

const png = execFileSync('magick', ['-background', 'none', source, '-strip', 'PNG32:-'])
const ico = execFileSync('magick', [
  'png:-', '-define', 'icon:auto-resize=256,128,64,48,32,24,16', 'ico:-'
], { input: png })

function icnsHeader(type, size) {
  const header = Buffer.alloc(8)
  header.write(type, 0, 'ascii')
  header.writeUInt32BE(size, 4)
  return header
}

const icnsSizes = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024 }
const icnsImages = Object.entries(icnsSizes).map(([type, size]) => {
  const image = size === 1024 ? png : execFileSync('magick', [
    'png:-', '-resize', `${size}x${size}`, '-strip', 'PNG32:-'
  ], { input: png })
  return Buffer.concat([icnsHeader(type, image.length + 8), image])
})
const icnsSize = icnsImages.reduce((total, image) => total + image.length, 8)
const icns = Buffer.concat([icnsHeader('icns', icnsSize), ...icnsImages])

for (const [extension, image] of Object.entries({ png, ico, icns })) {
  writeFileSync(new URL(`icon.${extension}`, directory), image)
}

console.log('Generated build/icon.png, build/icon.ico, and build/icon.icns from src/renderer/postern.svg')

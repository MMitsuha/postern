import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    define: {
      __POSTERN_UPDATE_URL__: JSON.stringify(process.env.POSTERN_UPDATE_URL ?? ''),
      __POSTERN_UPDATE_PUBLIC_KEY__: JSON.stringify(process.env.POSTERN_UPDATE_PUBLIC_KEY ?? '')
    },
    build: { rollupOptions: { input: { index: resolve('electron/main.ts') }, external: ['ssh2', 'node-pty', '@serialport/bindings-cpp','@serialport/stream'] } }
  },
  preload: { build: { rollupOptions: { input: { preload: resolve('electron/preload.ts') } } } },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    build: {
      // Small font subsets must also satisfy the renderer's font-src 'self' policy.
      assetsInlineLimit: path => /\.woff2?$/.test(path) ? false : undefined,
      rollupOptions: { input: resolve('src/renderer/index.html') }
    }
  }
})

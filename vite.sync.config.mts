import { defineConfig } from 'vite'

export default defineConfig({
  ssr: { noExternal: ['zod'] },
  build: {
    ssr: 'server/cli.ts',
    outDir: '.cache/sync-server',
    target: 'node24',
    rollupOptions: { output: { entryFileNames: 'sync.mjs' } }
  }
})

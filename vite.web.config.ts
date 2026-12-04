import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  root: 'src/renderer',
  plugins: [react()],
  server: { port: 5173 },
  build: { assetsInlineLimit: path => /\.woff2?$/.test(path) ? false : undefined }
})

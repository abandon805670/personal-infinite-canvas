import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

import { imageTaskPlugin } from './scripts/task-service.mjs'

const localOnly = {
  cors: false as const,
  headers: { 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' },
}

export default defineConfig({
  server: {
    ...localOnly,
    // Keep Vite's default denials as well as private Canvas files.
    fs: { deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
      '.canvas-session*', '**/.infinite-canvas/**', '**/tasks/**', 'infinite-canvas-config*.json', '*.log'] },
  },
  preview: localOnly,
  base: './',
  worker: { format: 'es' },
  build: { license: { fileName: 'THIRD-PARTY-LICENSES.md' } },
  plugins: [react(), imageTaskPlugin(), {
    name: 'canvas-licenses',
    apply: 'build',
    async generateBundle() {
      const root = this.environment.config.root
      for (const [source, fileName] of [
        ['LICENSE', 'LICENSE'],
        ['src/assets/canvas-shortcuts-inter-LICENSE.txt', 'Inter-LICENSE.txt'],
        // The npm tarball omits the saxes notice. The QuickJS runtime is built in a separate worker.
        ['scripts/saxes-LICENSE.txt', 'saxes-LICENSE.txt'],
        ['node_modules/@jitl/quickjs-singlefile-browser-release-sync/LICENSE', 'QuickJS-LICENSE.txt'],
      ]) {
        this.emitFile({ type: 'asset', fileName, source: await this.fs.readFile(root + '/' + source) })
      }
    },
  }],
})

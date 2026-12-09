import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig, type Plugin } from 'vite'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'

/**
 * Dev-only: POST /__dev/save?name=file.glb writes the request body to
 * .dev-exports/, so exports can be checked with scripts/validate-export.mjs.
 * Not part of production builds.
 */
function devSave(): Plugin {
  return {
    name: 'scenescheme-dev-save',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/save', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405
          return res.end()
        }
        const name = basename(new URL(req.url ?? '', 'http://x').searchParams.get('name') || 'export.bin')
        const chunks: Buffer[] = []
        req.on('data', (c: Buffer) => chunks.push(c))
        req.on('end', () => {
          const dir = resolve(server.config.root, '.dev-exports')
          mkdirSync(dir, { recursive: true })
          writeFileSync(resolve(dir, name), Buffer.concat(chunks))
          res.end(JSON.stringify({ saved: `.dev-exports/${name}` }))
        })
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages serves the app from /scenescheme/; the deploy workflow sets BASE_PATH.
  base: process.env.BASE_PATH || '/',
  // The version shown in Help › About.
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '') },
  plugins: [svelte(), devSave()],
})

import tailwindcss from '@tailwindcss/vite'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

const liveHost = process.env.OVELLE_LIVE_HOST
if (liveHost && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(liveHost)) {
  throw new Error('OVELLE_LIVE_HOST must be a Tailscale MagicDNS hostname')
}
const liveUrl = liveHost ? `https://${liveHost}:18767/` : ''
const downloadEnvironment = process.env.OVELLE_DOWNLOAD_ENV ?? 'development'
if (downloadEnvironment !== 'development' && downloadEnvironment !== 'production') throw new Error('Invalid OVELLE_DOWNLOAD_ENV')
const stage0Origin = process.env.OVELLE_STAGE0_ORIGIN ?? ''
const accountOrigin = downloadEnvironment === 'production' ? 'https://ovelle.org' : 'https://dev.ovelle.org'
if (stage0Origin && stage0Origin !== accountOrigin) throw new Error('OVELLE_STAGE0_ORIGIN must match the release environment')

export default defineConfig({
  main: { build: { minify: 'esbuild' }, plugins: [externalizeDepsPlugin()], define: { __OVELLE_LIVE_URL__: JSON.stringify(liveUrl), __OVELLE_DOWNLOAD_ENV__: JSON.stringify(downloadEnvironment), __OVELLE_STAGE0_ORIGIN__: JSON.stringify(stage0Origin), __OVELLE_RELEASE_SHA__: JSON.stringify(process.env.VITE_RELEASE_SHA ?? '') } },
  preload: { build: { minify: 'esbuild', rollupOptions: { output: { format: "cjs", entryFileNames: "index.cjs" } } } },
  renderer: {
    // Bundle the bytes used for the demo's synthetic File, not a file:// fetch.
    build: { assetsInlineLimit: path => /[/\\]src[/\\]renderer[/\\]src[/\\]assets[/\\]demo-pantry-cover\.jpg$/.test(path) ? true : undefined },
    define: { __OVELLE_ONBOARDING_PREVIEW__: JSON.stringify(!liveUrl && !!stage0Origin && process.env.OVELLE_ONBOARDING_PREVIEW === '1') }, plugins: [react(), tailwindcss()], server: { host: liveHost ? '127.0.0.1' : '0.0.0.0', port:5175, strictPort:true, ...(liveHost ? { allowedHosts: [liveHost], hmr: { host: liveHost, protocol: 'wss', clientPort: 18767 } } : {}), proxy:{'/api':'http://127.0.0.1:8790'} } },
})

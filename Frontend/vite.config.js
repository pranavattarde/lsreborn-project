import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const { VITE_API_URL } = loadEnv(mode, process.cwd(), 'VITE_')
  const api = VITE_API_URL ? new URL(VITE_API_URL).origin : ''
  // Restrict production scripts and data connections without hardcoding a staging domain.
  const policy = [
    "default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'self'",
    "frame-ancestors 'none'", "form-action 'self'", "img-src 'self' data: blob: https:",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com", "media-src 'self' https://lsreborn.in/Media/lsreborn-v2.mp4 https://cdn.discordapp.com",
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
    "connect-src 'self' " + api
  ].join('; ')
  return {
    plugins: [react(), {
      name: 'netlify-headers',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: '_headers', source: [
          '/*', '  Content-Security-Policy: ' + policy, '  Referrer-Policy: strict-origin-when-cross-origin',
          '  X-Content-Type-Options: nosniff', '  Permissions-Policy: camera=(), microphone=(), geolocation=()',
          '/assets/*', '  Cache-Control: public, max-age=31536000, immutable', ''
        ].join('\n') })
      }
    }]
  }
})

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { rollupOptions: { input: ['index.html', 'api-reference.html'] } },
  server: { proxy: { '^/api(?:/|$)': 'http://127.0.0.1:8790' } },
})

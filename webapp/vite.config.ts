import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

console.log('[Vite] webapp/vite.config.ts loaded')

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:9000',
        changeOrigin: true,
        ws: true,
        secure: false,
        rewrite: (path) => path,
      },
      // Optional: proxy Socket.IO if the client ever uses a relative path
      '/socket.io': {
        target: 'http://localhost:9000',
        changeOrigin: true,
        ws: true,
      }
    }
  }
})

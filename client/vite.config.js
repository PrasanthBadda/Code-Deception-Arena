import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Pinned so the origin the browser sends is always http://localhost:5173,
    // which is what the backend's CORS allow-list contains. strictPort makes a
    // busy port fail loudly instead of silently sliding to 5174 and getting the
    // websocket handshake rejected on origin.
    port: 5173,
    strictPort: true,
  },
})

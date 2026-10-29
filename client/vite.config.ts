import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // Same-origin in dev so the SameSite cookie works without CORS gymnastics.
    proxy: { '/api': { target: 'http://localhost:4000', changeOrigin: true }, '/socket.io': { target: 'http://localhost:4000', ws: true } },
  },
});

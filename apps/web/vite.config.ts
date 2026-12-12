import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // Proxy "/api" to the NestJS backend (apps/api, default port 3000).
    proxy: { "/api": "http://127.0.0.1:" + (process.env.API_PORT ?? "3000") },
  },
});

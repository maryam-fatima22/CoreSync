import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the Vite server proxies API and WebSocket traffic to FastAPI.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8000",
      "/ws": { target: "ws://localhost:8000", ws: true },
    },
  },
});

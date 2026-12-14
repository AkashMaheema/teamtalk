import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:3080",
        changeOrigin: false,
      },
      "/ws": {
        target: "ws://localhost:3080",
        ws: true,
        changeOrigin: false,
      },
    },
  },
});

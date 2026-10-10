import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the API runs on :8080; the dev server proxies to it so cookies stay same-origin.
const api = "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": api, "/media": api, "/sandbox": api },
  },
  build: { outDir: "dist", sourcemap: true },
});

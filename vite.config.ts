import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    outDir: "site",
    emptyOutDir: true,
    chunkSizeWarningLimit: 900, // three.js is most of the bundle
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
  },
});

import { defineConfig } from "vite";

const workerProxy = {
  "^/bare/": {
    target: "http://127.0.0.1:8787",
    changeOrigin: false,
    ws: true,
  },
};

export default defineConfig({
  base: "/",
  build: {
    outDir: "../docs",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
  },
  server: {
    host: "0.0.0.0",
    port: 3000,
    proxy: workerProxy,
  },
  preview: {
    host: "0.0.0.0",
    port: 3000,
    proxy: workerProxy,
  },
});

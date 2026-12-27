import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { fileURLToPath } from "node:url";

/** Production pages may only run the scripts they ship with, so injected markup can't execute. */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' kite-photo: blob: data: https: http://localhost:* http://127.0.0.1:*",
  "media-src 'self' blob: data:",
  // Homeservers can live at any address.
  "connect-src * blob: data: ipc: http://ipc.localhost",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");
const csp = (): Plugin => ({
  name: "kite-csp",
  apply: "build",
  transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" }],
});

export default defineConfig({
  // Relative URLs keep the same bundle working at a sub-path, in Capacitor and in Tauri.
  base: "./",
  plugins: [react(), csp()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: { global: "globalThis", __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "dev"), __BUILT_AT__: JSON.stringify(Date.now()) },
  optimizeDeps: { exclude: ["@matrix-org/matrix-sdk-crypto-wasm"] },
  worker: { format: "es" },
  build: {
    target: ["es2022", "safari16.4"],
    // With Safari alone the build drops the plain backdrop-filter, which is the only one Chrome and Firefox know.
    cssTarget: ["safari16.4", "chrome111", "firefox114"],
    // The notices of everything in the bundle. The About page shows them.
    license: { fileName: "licences.md" },
    chunkSizeWarningLimit: 2500,
    sourcemap: false,
  },
  server: { host: "127.0.0.1", watch: { ignored: ["**/src-tauri/**", "**/ios/**"] } },
  clearScreen: false,
  test: { environment: "jsdom", include: ["tests/**/*.test.ts"] },
});

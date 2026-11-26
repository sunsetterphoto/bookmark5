import { defineConfig } from "vitest/config";
import preact from "@preact/preset-vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "",
  plugins: [preact()],
  resolve: {
    // onnxruntime-web without the inlined WASM: the runtime is loaded from public/ort/ (wasmPaths)
    conditions: ["onnxruntime-web-use-extern-wasm"],
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // offscreen chunk carries transformers.js + onnxruntime-web (~830 kB); loaded only in the offscreen document
    chunkSizeWarningLimit: 1000,
    target: "es2022",
    rollupOptions: {
      input: {
        newtab: resolve(import.meta.dirname, "newtab.html"),
        offscreen: resolve(import.meta.dirname, "offscreen.html"),
        sw: resolve(import.meta.dirname, "src/background/sw.ts"),
      },
      output: {
        format: "es",
        entryFileNames: (chunk) => (chunk.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});

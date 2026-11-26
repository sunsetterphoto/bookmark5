// Downloads the multilingual-e5-small ONNX model (q8) into public/models/ and copies the ONNX
// runtime WASM files into public/ort/. Both folders are gitignored and bundled into dist/ by Vite.
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const MODEL = "Xenova/multilingual-e5-small";
const BASE = `https://huggingface.co/${MODEL}/resolve/main/`;
const FILES = [
  "config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "special_tokens_map.json",
  "onnx/model_quantized.onnx",
];
const ORT_FILES = ["ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"];

const modelDir = join(root, "public", "models", ...MODEL.split("/"));
const ortDir = join(root, "public", "ort");

async function sizeOf(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return 0;
  }
}

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
let total = 0;

for (const file of FILES) {
  const target = join(modelDir, file);
  let size = await sizeOf(target);
  if (size > 0) {
    console.log(`skip   ${file} (${mb(size)})`);
  } else {
    const res = await fetch(BASE + file, { redirect: "follow" });
    if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buf);
    size = buf.length;
    console.log(`fetch  ${file} (${mb(size)})`);
  }
  total += size;
}

// The runtime transformers.js requests at env.backends.onnx.wasm.wasmPaths (its default is a CDN).
const ortSrc = join(root, "node_modules", "@huggingface", "transformers", "dist");
await mkdir(ortDir, { recursive: true });
for (const file of ORT_FILES) {
  await copyFile(join(ortSrc, file), join(ortDir, file));
  const size = await sizeOf(join(ortDir, file));
  console.log(`copy   ort/${file} (${mb(size)})`);
  total += size;
}

console.log(`total  ${mb(total)}`);

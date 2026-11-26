// Offscreen document: runs the bundled multilingual-e5-small model (transformers.js, WASM, offline).
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import type { EmbedRequest, EmbedResponse } from "../lib/embed-client";

const MODEL = "Xenova/multilingual-e5-small";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = chrome.runtime.getURL("models/");
env.useBrowserCache = false; // files are already local; Cache API does not take chrome-extension:// urls
const wasm = env.backends.onnx.wasm;
if (wasm) {
  wasm.wasmPaths = chrome.runtime.getURL("ort/"); // bundled runtime, never the CDN default
  wasm.numThreads = 1; // offscreen document is not cross-origin isolated
}

// Narrowed signature: the generic overloads of `pipeline` are too complex for tsc (TS2590).
const createExtractor = pipeline as unknown as (
  task: "feature-extraction",
  model: string,
  options: { dtype: "q8"; device: "wasm" },
) => Promise<FeatureExtractionPipeline>;

let extractor: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  extractor ??= createExtractor("feature-extraction", MODEL, { dtype: "q8", device: "wasm" }).catch((err: unknown) => {
    extractor = null; // allow a retry on the next request
    throw err;
  });
  return extractor;
}

async function embedTexts(texts: string[]): Promise<number[][]> {
  const run = await getExtractor();
  const output = await run(texts, { pooling: "mean", normalize: true });
  return output.tolist() as number[][];
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse: (r: EmbedResponse) => void) => {
  const req = msg as Partial<EmbedRequest> | null;
  if (req?.type !== "b5-embed" || !Array.isArray(req.texts)) return false;
  embedTexts(req.texts).then(
    (vectors) => sendResponse({ ok: true, vectors }),
    (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true;
});

/**
 * Local sentence embeddings, no API keys and no network calls after the model
 * is cached on disk.
 *
 * The model is loaded lazily and the whole layer is optional: if the library or
 * the weights are unavailable, `load()` reports the reason and the service falls
 * back to lexical-only search rather than failing to start.
 */
export class Embedder {
  #modelId;
  #cacheDir;
  #pipeline = null;
  #status = "disabled";
  #detail = "";

  constructor({ modelId = "Xenova/all-MiniLM-L6-v2", cacheDir } = {}) {
    this.#modelId = modelId;
    this.#cacheDir = cacheDir;
  }

  get status() {
    return this.#status;
  }

  get detail() {
    return this.#detail;
  }

  get modelId() {
    return this.#modelId;
  }

  get ready() {
    return this.#pipeline !== null;
  }

  async load() {
    if (this.#pipeline) return true;
    try {
      const transformers = await import("@huggingface/transformers");
      if (this.#cacheDir) transformers.env.cacheDir = this.#cacheDir;
      // Only use weights we fetched ourselves into the cache directory.
      transformers.env.allowLocalModels = true;
      this.#pipeline = await transformers.pipeline("feature-extraction", this.#modelId, {
        dtype: "q8",
      });
      this.#status = "ready";
      this.#detail = this.#modelId;
      return true;
    } catch (error) {
      this.#status = "unavailable";
      this.#detail = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  /** Returns an L2-normalised Float32Array, or null when embeddings are off. */
  async embed(text) {
    if (!this.#pipeline) return null;
    try {
      const output = await this.#pipeline(text, { pooling: "mean", normalize: true });
      return Float32Array.from(output.data);
    } catch (error) {
      this.#detail = error instanceof Error ? error.message : String(error);
      return null;
    }
  }
}

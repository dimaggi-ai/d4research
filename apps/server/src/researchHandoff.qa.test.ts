// oxlint-disable effecttsgo/global-fetch -- the QA probe checks a local Ollama endpoint before any Effect runtime exists
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { compressHandoffContextLocal } from "./handoffCompression.ts";
import { resolveHandoffPreparePlan } from "./http.ts";

/**
 * QA for the research handoff path: the bypass plan and the local small-model
 * compression it replaces. Live compression is opt-in. When enabled, unavailable prerequisites and
 * transcript fallback fail the probe instead of masquerading as model output.
 */
const OLLAMA_URL = "http://127.0.0.1:11434";
const GENERATION_TIMEOUT_MS = 120_000;

async function pickGemmaModel(): Promise<string | null> {
  try {
    const response = await fetch(`${OLLAMA_URL}/api/tags`, {
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as { models?: Array<{ name?: string }> };
    const names = (payload.models ?? [])
      .map((model) => model.name)
      .filter((name): name is string => typeof name === "string");
    // Same preference as the web QA suite: both suites may run in one vitest
    // invocation, and loading two different gemma tags concurrently swaps
    // models on the GPU mid-generation, truncating replies.
    return (
      names.find((name) => name === "gemma4:12b-it-qat") ??
      names.find((name) => name.startsWith("gemma4:")) ??
      null
    );
  } catch {
    return null;
  }
}

const SAMPLE_TRANSCRIPT = [
  "user: Compare FTS5 and embedding search for agent memory.",
  "assistant: FTS5 gives exact keyword recall with BM25 ranking and zero dependencies;",
  "embeddings capture paraphrase but need a model and an index.",
  "user: Which should our research pipeline use for handoff context?",
  "assistant: FTS5 — handoff context quotes commands, file paths, and slugs, which keyword search retrieves verbatim.",
].join("\n");

describe("handoff compression bypass", () => {
  const enabledLocal = { enabled: true, backend: "local" as const };

  it("bypass forces passthrough even when compression is fully configured", () => {
    expect(resolveHandoffPreparePlan(enabledLocal, true)).toBe("passthrough");
    expect(
      resolveHandoffPreparePlan(
        { enabled: true, backend: "provider", instanceId: "claudeAgent", model: "claude-fable-5" },
        true,
      ),
    ).toBe("passthrough");
  });

  it("without bypass the configured plan still applies", () => {
    expect(resolveHandoffPreparePlan(enabledLocal, false)).toBe("local");
    expect(resolveHandoffPreparePlan({ enabled: false, backend: "local" }, false)).toBe(
      "passthrough",
    );
  });
});

describe.skipIf(process.env.T3_HANDOFF_COMPRESSION_QA !== "1")(
  "handoff compression QA (live gemma4)",
  () => {
    it.effect(
      "the local small model produces a bounded, on-topic summary",
      () =>
        Effect.gen(function* () {
          const model = yield* Effect.promise(pickGemmaModel);
          if (!model) {
            throw new Error("T3_HANDOFF_COMPRESSION_QA=1 requires Ollama with a gemma4 model");
          }
          const compressed = yield* compressHandoffContextLocal({
            transcript: SAMPLE_TRANSCRIPT,
            model,
            baseUrl: OLLAMA_URL,
            maxInputCharacters: 6_000,
            maxOutputCharacters: 1_200,
            customPrompt: "",
            timeoutMillis: GENERATION_TIMEOUT_MS,
          });
          expect(compressed.trim().length).toBeGreaterThan(0);
          expect(compressed.length).toBeLessThanOrEqual(1_200);
          expect(compressed).not.toBe(SAMPLE_TRANSCRIPT);
          // On-topic: the summary must retain the load-bearing subject.
          expect(compressed.toLowerCase()).toMatch(/fts5|keyword|memory/);
        }),
      GENERATION_TIMEOUT_MS + 10_000,
    );
  },
);

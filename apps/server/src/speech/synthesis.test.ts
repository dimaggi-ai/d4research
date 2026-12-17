import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { localSynthesisLanguage, localSynthesisRuntime } from "./LocalSpeechSynthesis.ts";
import {
  encodeMp3,
  pcm16Mono,
  peakLimiter,
  speechSentenceSpans,
  splitAtPunctuation,
  supertonicText,
  wavAudio,
} from "./synthesisAudio.ts";

it("reads the samples of a 16-bit PCM WAV past any chunk before its data", () => {
  const samples = Int16Array.of(0, 16384, -32768, 32767);
  const bytes = new Uint8Array(44 + 10 + samples.byteLength);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, id: string) => bytes.set(new TextEncoder().encode(id), at);
  tag(0, "RIFF");
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24_000, true);
  view.setUint16(34, 16, true);
  tag(36, "LIST");
  view.setUint32(40, 2, true);
  tag(46, "data");
  view.setUint32(50, samples.byteLength, true);
  bytes.set(new Uint8Array(samples.buffer), 54);
  expect(wavAudio(bytes)).toEqual({
    samples: Float32Array.of(0, 0.5, -1, 32767 / 32768),
    sampleRate: 24_000,
    channels: 1,
  });
});

it("turns down peaks a model overshoots without touching quieter speech", () => {
  const rate = 24_000;
  const tone = (amplitude: number, seconds: number) =>
    Float32Array.from(
      { length: rate * seconds },
      (_, index) => amplitude * Math.sin((2 * Math.PI * 220 * index) / rate),
    );
  const { limit, flush } = peakLimiter(rate, 1);
  // A streaming model's parts can split a word; a peak right after a split is still caught.
  const loud = tone(1.2, 0.5);
  const quiet = tone(0.5, 0.1);
  const out = [
    ...limit(loud.subarray(0, 4_000)),
    ...limit(loud.subarray(4_000)),
    ...limit(new Float32Array(rate)),
    ...limit(quiet),
    ...flush(),
  ];
  expect(out).toHaveLength(rate / 200 + loud.length + rate + quiet.length);
  expect(Math.max(...out.slice(0, rate / 200 + loud.length).map(Math.abs))).toBeLessThanOrEqual(
    0.89,
  );
  // Once the release recovers, quiet speech passes through at its own level.
  const drift = out.slice(-quiet.length).map((sample, index) => Math.abs(sample - quiet[index]!));
  expect(Math.max(...drift)).toBeLessThan(0.001);
});

it("limits the same however a model splits its parts, even shorter than the lookahead", () => {
  const rate = 24_000;
  const audio = Float32Array.from(
    { length: 2_000 },
    (_, index) => (index % 300 < 40 ? 1.5 : 0.4) * Math.sin(index / 3),
  );
  const whole = peakLimiter(rate, 1);
  const expected = [...whole.limit(audio), ...whole.flush()];
  const split = peakLimiter(rate, 1);
  const out: number[] = [];
  for (let at = 0; at < audio.length; at += 37)
    out.push(...split.limit(audio.subarray(at, at + 37)));
  out.push(...split.flush());
  expect(out).toEqual(expected);
});

it("encodes model samples as clipped mono 16-bit PCM", () => {
  const pcm = pcm16Mono(Float32Array.of(0, 1, -1, 2, -2, Number.NaN, 0.5), 1);
  expect([...pcm]).toEqual([0, 32767, -32768, 32767, -32768, 0, 16383]);
  expect([...pcm16Mono(Float32Array.of(1, -1, 0.5, 0.5), 2)]).toEqual([0, 16383]);
});

it("speaks one sentence at a time and halves a refused one at its latest break before the middle", () => {
  const text = "Fixed it.\n\nIt took 2.06 min. Version v1.2.3 ships.\n设定已确认。好的";
  expect(
    speechSentenceSpans(text).map((span) => [span.text, text.slice(span.start, span.end)]),
  ).toEqual(
    ["Fixed it.", "It took 2.06 min.", "Version v1.2.3 ships.", "设定已确认。", "好的"].map(
      (sentence) => [sentence, sentence],
    ),
  );
  // Kokoro's reference waterfall: sentence ends, then clauses, then commas, then any space.
  expect(splitAtPunctuation("It took 2 min. Memory fell 66%. Version 1.2.3 ships today.")).toEqual([
    "It took 2 min. ",
    "Memory fell 66%. Version 1.2.3 ships today.",
  ]);
  expect(splitAtPunctuation("First, second, third, fourth and fifth")).toEqual([
    "First, second, ",
    "third, fourth and fifth",
  ]);
  expect(splitAtPunctuation("由于客户端只知道长度，高亮会偏移。现在服务器会报告时间。")).toEqual([
    "由于客户端只知道长度，高亮会偏移。",
    "现在服务器会报告时间。",
  ]);
  expect(splitAtPunctuation("クライアントは長さしか知らなかった")).toEqual([
    "クライアントは長",
    "さしか知らなかった",
  ]);
  expect(splitAtPunctuation("😀😀")).toEqual(["😀", "😀"]);
  expect(splitAtPunctuation("a")).toBeUndefined();
});

it("cleans text the way Supertonic's reference implementation does before it reads it", () => {
  expect(supertonicText("Done 🎉 — all 12 pass 👍.\n✅ passing, “quoted” at @claude")).toBe(
    'Done - all 12 pass.\npassing, "quoted" at at claude',
  );
});

// An MPEG audio frame header's version bits and sample-rate index give the encoded rate.
function mp3SampleRate(bytes: Uint8Array) {
  expect(bytes[0]).toBe(0xff);
  const rates = { 0: [11025, 12000, 8000], 2: [22050, 24000, 16000], 3: [44100, 48000, 32000] };
  return rates[((bytes[1]! >> 3) & 3) as 0 | 2 | 3][(bytes[2]! >> 2) & 3];
}

// lamejs's resampler turns speech into near-silence, so the encoded rate must match the input.
it.effect.each([8000, 32000, 48000])("encodes %i Hz speech without resampling it", (rate) =>
  Effect.gen(function* () {
    const pcm = new Uint8Array(rate * 2);
    const [first] = yield* Stream.runCollect(Stream.take(encodeMp3(pcm, rate), 1));
    expect(mp3SampleRate(first!)).toBe(rate);
  }),
);

it.each([
  ["en-US", ["en", "pt", "ko"], "en"],
  ["PT", ["en", "pt", "ko"], "pt"],
  ["auto", ["en", "pt", "ko"], undefined],
  ["xx", ["en", "pt", "ko"], undefined],
  ["pt", ["en", "pt-BR"], "pt-BR"],
])("maps the %s reading language onto a local model language", (setting, supported, expected) => {
  expect(localSynthesisLanguage(setting, supported)).toBe(expected);
});

it.each([
  {
    platform: "darwin",
    architecture: "arm64",
    libc: undefined,
    glibc: undefined,
    backend: "metal",
  },
  { platform: "darwin", architecture: "x64", libc: undefined, glibc: undefined, backend: "cpu" },
  { platform: "win32", architecture: "x64", libc: undefined, glibc: undefined, backend: "vulkan" },
  { platform: "linux", architecture: "x64", libc: "gnu", glibc: "2.28", backend: "vulkan" },
  { platform: "linux", architecture: "arm64", libc: "gnu", glibc: "2.39", backend: "vulkan" },
  {
    platform: "linux",
    architecture: "x64",
    libc: "gnu",
    glibc: "2.17",
    error: "glibc 2.28 or newer",
  },
  {
    platform: "linux",
    architecture: "x64",
    libc: "musl",
    glibc: undefined,
    error: "not available",
  },
  {
    platform: "freebsd",
    architecture: "x64",
    libc: undefined,
    glibc: undefined,
    error: "not available",
  },
  {
    platform: "win32",
    architecture: "arm64",
    libc: undefined,
    glibc: undefined,
    backend: "vulkan",
  },
] as const)(
  "installs the speech build that loads on $platform-$architecture with glibc $glibc",
  ({ backend, error, ...host }) => {
    const result = localSynthesisRuntime(host);
    expect(result.runtime?.backend).toBe(backend);
    if (error) expect(result.error).toContain(error);
    else expect(result.error).toBeUndefined();
  },
);

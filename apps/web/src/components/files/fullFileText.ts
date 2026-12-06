import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import * as Stream from "effect/Stream";

import { FULL_TEXT_MAX_BYTES, RENDERED_MAX_LINES } from "./largeTextProtocol";

// A slow download swaps in what has arrived this often, so the reader is not left at 1 MB.
const SWAP_INTERVAL = "1 second";

interface Downloaded {
  readonly text: string;
  readonly lines: number;
  readonly cr: boolean;
}

function countLineBreaks(text: string, prevCr = false): number {
  let lines = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 13 || (code === 10 && !prevCr)) lines += 1;
    prevCr = code === 13;
  }
  return lines;
}

// Past either cap the main thread cannot hold or lay the text out.
const tooLarge = (file: Downloaded) =>
  file.lines > RENDERED_MAX_LINES || file.text.length > FULL_TEXT_MAX_BYTES;

/** A file's text so far, at most once per interval, ending at its whole text or past a cap. */
export const downloadText = (src: string) =>
  HttpClient.get(src).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.map((response) => response.stream),
    Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
    // The asset token is a path segment, which span URL redaction keeps.
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Stream.unwrap,
    // Drops a leading BOM, as the 1 MB preview read does.
    Stream.decodeText,
    Stream.scan(
      (): Downloaded => ({ text: "", lines: 1, cr: false }),
      (file, chunk) => ({
        text: file.text + chunk,
        lines: file.lines + countLineBreaks(chunk, file.cr),
        cr: chunk ? chunk.endsWith("\r") : file.cr,
      }),
    ),
    Stream.takeUntil(tooLarge),
    Stream.groupedWithin(Number.MAX_SAFE_INTEGER, SWAP_INTERVAL),
    Stream.map((swaps) => swaps[swaps.length - 1]!),
  );

export type FullFileText =
  | { readonly text: string; readonly done: boolean }
  | "too-large"
  | "failed";

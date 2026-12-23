import { AlmanacError } from "@d4research/contracts/almanac";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";
import { joinDocument } from "./almanac.ts";
import { splitNote, unreadReason, wholeNote } from "./almanacText.ts";

const readFrom = (text: string, size: number) => (start: number) => {
  const end = Math.min(start + size, text.length);
  return AsyncResult.success({
    uri: "almanac://note",
    start,
    end,
    total: text.length,
    content: text.slice(start, end),
  });
};

// Saving a note replaces all of it, so a part of a note must never pass for the whole.
describe("what an edit starts from", () => {
  it("joins every window of a long note", () => {
    const text = "0123456789".repeat(5);
    const result = joinDocument(readFrom(text, 8));
    expect(result).toMatchObject({ _tag: "Success", value: { content: text, complete: true } });
  });

  it("reports a note as incomplete while a later window loads", () => {
    const read = readFrom("0123456789", 4);
    const result = joinDocument((start) => (start === 0 ? read(0) : AsyncResult.initial(true)));
    expect(result).toMatchObject({ value: { content: "0123", complete: false } });
  });

  it.each([
    ["the loaded note", "Cut…", { content: "Whole note.", complete: true }, null, "Whole note."],
    ["nothing while it loads", "Short note.", null, null, null],
    ["nothing from a partly loaded note", "Cut…", { content: "Who", complete: false }, null, null],
    ["an uncut excerpt when reading fails", "Short note.", null, "offline", "Short note."],
    ["nothing from an excerpt cut at the end", "Cut…", null, "offline", null],
    ["nothing from an excerpt cut at the start", "…cut", null, "offline", null],
  ])("takes %s", (_, excerpt, data, error, expected) => {
    expect(wholeNote(excerpt, { data, error })).toBe(expected);
  });

  it.each([
    ["a note that was read", null, null, null],
    [
      "a note that is gone",
      "HTTP 404",
      new AlmanacError({ code: "rejected", operation: "read" }),
      "HTTP 404",
    ],
    ["a failure without a code", "offline", new Error("offline"), "offline"],
    [
      "a provider that cannot read notes",
      "No read tool",
      new AlmanacError({ code: "unsupported", operation: "read" }),
      null,
    ],
  ])("tells why it may be out of date: %s", (_, error, failure, expected) => {
    expect(unreadReason({ error, failure })).toBe(expected);
  });
});

it.each([
  ["Lesson (web): run the browser tests first. They catch hooks.", "Run the browser tests first"],
  [
    "Paths like ~/.config/app.env stay whole: a dot is not an end.",
    "Paths like ~/.config/app.env stay whole",
  ],
  [`${"word ".repeat(40)}end.`, null],
])("shows all of a note between its title and body: %s", (text, title) => {
  const parts = splitNote(text);
  if (title) expect(parts.title).toBe(title);
  const words = (value: string) => value.toLowerCase().match(/\w+/g) ?? [];
  const shown = new Set(words(`${parts.label} ${parts.title} ${parts.body}`));
  expect(words(text).filter((word) => !shown.has(word))).toEqual([]);
});

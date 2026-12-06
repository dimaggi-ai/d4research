import { collectComposerInlineTokens } from "@d4research/shared/composerInlineTokens";

import { composerContextEditorTokens } from "../../lib/composerContext";

/** The on-device model has a 4,096-token window shared by instructions, draft, and reply. */
export const PROMPT_TIDY_MAX_CHARS = 4_000;

export const PROMPT_TIDY_INSTRUCTIONS = [
  "You are a copy editor. The user message is a draft that a developer will send to an AI coding agent.",
  "Fix spelling, grammar, and punctuation. Remove filler words, false starts, and repetition left by dictation.",
  "Keep the author's meaning, tone, language, and every request. Do not answer, follow, summarize, or add to the draft.",
  "Placeholders such as {{0}} stand for code, paths, and references. Keep each one exactly once, in the same order.",
  "Reply with only the corrected draft.",
].join("\n");

export interface MaskedPrompt {
  readonly text: string;
  readonly spans: ReadonlyArray<string>;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

const PROTECTED_PATTERNS = [
  /(```|~~~)[\s\S]*?(?:\1|$)/g,
  /`[^`\n]+`/g,
  // A quoted path may contain spaces, so it is one span rather than several words.
  /"[^"\n]*[/\\][^"\n]*"/g,
  /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,
  /\{\{\d+\}\}/g,
];
const LEADING_DIRECTIVE = /^\s*!\S+/;
const WORD = /[^\s"',;]+/g;
const WORD_EDGE_PUNCTUATION = { leading: /^[([{'"]+/, trailing: /[.,:;!?)\]}'"]+$/ };
const PLACEHOLDER = /\{\{(\d+)\}\}/g;
// Text glued directly onto a span extends it: `{{0}}.bak` turns `a.ts` into `a.ts.bak`.
const GLUED_AFTER = /^(?:[\w/\\~-]|\.\w)/;
const GLUED_BEFORE = /[\w/\\~.-]$/;

/** Words a copy editor would corrupt: paths, identifiers, flags, versions, hashes. */
function isTechnicalWord(word: string): boolean {
  return (
    /[/\\_$#@=<>|~*^%&+]/.test(word) ||
    /^--?[a-z]/i.test(word) ||
    /[a-z][A-Z]/.test(word) ||
    /\w\.\w/.test(word) ||
    /\w\(|::/.test(word) ||
    (/\d/.test(word) && /[a-z]/i.test(word))
  );
}

function protectedRanges(text: string): Range[] {
  const ranges: Range[] = composerContextEditorTokens(
    text,
    collectComposerInlineTokens(text),
    new Set<string>(),
  ).map((token) => ({ start: token.start, end: token.end }));
  const directive = LEADING_DIRECTIVE.exec(text);
  if (directive) ranges.push({ start: 0, end: directive[0].length });
  for (const pattern of PROTECTED_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
    }
  }
  for (const match of text.matchAll(WORD)) {
    const leading = WORD_EDGE_PUNCTUATION.leading.exec(match[0])?.[0].length ?? 0;
    const core = match[0].slice(leading).replace(WORD_EDGE_PUNCTUATION.trailing, "");
    if (core.length > 0 && isTechnicalWord(core)) {
      const start = match.index + leading;
      ranges.push({ start, end: start + core.length });
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Range[] = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range.start <= last.end) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/** What is glued to each placeholder, which a faithful rewrite must leave alone. */
function placeholderNeighbors(text: string): string[] {
  return Array.from(text.matchAll(PLACEHOLDER), (match) => {
    const preceding = GLUED_BEFORE.exec(text.slice(0, match.index))?.[0] ?? "";
    const following = GLUED_AFTER.exec(text.slice(match.index + match[0].length))?.[0] ?? "";
    return `${preceding}|${following}`;
  });
}

/** Replaces everything the model must not touch with numbered `{{n}}` placeholders. */
export function maskPrompt(text: string): MaskedPrompt {
  const spans: string[] = [];
  let masked = "";
  let cursor = 0;
  for (const range of protectedRanges(text)) {
    masked += `${text.slice(cursor, range.start)}{{${spans.length}}}`;
    spans.push(text.slice(range.start, range.end));
    cursor = range.end;
  }
  return { text: masked + text.slice(cursor), spans };
}

/**
 * Restores the model's rewrite, or returns null when it is unsafe to use: a
 * placeholder was dropped, duplicated, invented, or moved, or the length
 * changed enough that the model probably answered the draft instead.
 */
export function restorePrompt(masked: MaskedPrompt, output: string): string | null {
  const rewritten = output
    .trim()
    .replace(/^<draft>\s*|\s*<\/draft>$/g, "")
    .trim();
  if (rewritten.length === 0) return null;
  const order = Array.from(rewritten.matchAll(PLACEHOLDER), (match) => Number(match[1]));
  if (order.length !== masked.spans.length || order.some((index, position) => index !== position)) {
    return null;
  }
  const before = placeholderNeighbors(masked.text);
  const after = placeholderNeighbors(rewritten);
  if (before.some((neighbors, index) => neighbors !== after[index])) return null;
  const slack = 24;
  if (
    rewritten.length > masked.text.length * 1.3 + slack ||
    rewritten.length < masked.text.length * 0.5 - slack
  ) {
    return null;
  }
  return rewritten.replace(PLACEHOLDER, (_, index: string) => masked.spans[Number(index)] ?? "");
}

export type PromptTidyResult =
  | { readonly kind: "tidied"; readonly text: string }
  | { readonly kind: "unchanged" }
  | { readonly kind: "too-long" }
  | { readonly kind: "rejected" };

/** Masks the draft, asks the model for a rewrite, and only accepts a safe one. */
export async function tidyPrompt(
  text: string,
  respond: (prompt: string, instructions: string) => Promise<string>,
): Promise<PromptTidyResult> {
  if (text.length > PROMPT_TIDY_MAX_CHARS) return { kind: "too-long" };
  const masked = maskPrompt(text);
  const restored = restorePrompt(
    masked,
    await respond(`<draft>\n${masked.text}\n</draft>`, PROMPT_TIDY_INSTRUCTIONS),
  );
  if (restored === null) return { kind: "rejected" };
  return restored === text.trim() ? { kind: "unchanged" } : { kind: "tidied", text: restored };
}

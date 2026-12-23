import type { AlmanacMemory, AlmanacPassage } from "@d4research/contracts/almanac";
import { maskMarkdownFrontmatter } from "@d4research/shared/markdownFrontmatter";
import type { AlmanacDocument } from "./almanac.ts";

/** What a memory view shows. */
export type MemoryPlace =
  | { readonly kind: "home" }
  | { readonly kind: "search" }
  | { readonly kind: "new" }
  | { readonly kind: "topic"; readonly path: string }
  | {
      readonly kind: "page";
      readonly sourceId: string;
      readonly title: string;
      readonly date: string | null;
      readonly topic: string | null;
      /** The heading a search matched under. */
      readonly section: string | null;
    }
  | { readonly kind: "note"; readonly memory: AlmanacMemory };

export interface NoteParts {
  /** What kind of note its author called it, such as "Lesson (iOS 27 app shell)". */
  readonly label: string | null;
  readonly title: string;
  /** The text after the title. All of the note after its label when the title had to be cut. */
  readonly body: string;
}

const LABEL = /^((?:[\w-]+ ){0,2}lesson(?: \([^)]*\))?)(?:: | )(?=\S)/i;
const TITLE_MIN = 24;
const TITLE_MAX = 110;
// A colon also ends a title, but not inside a path, a time or an address.
const SENTENCE_END = /([.;:!?])\s+(?=\S)/g;
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|vs|etc|incl|approx|no|cf|\w)\.$/i;

const openBrackets = (text: string) =>
  (text.match(/\(/g)?.length ?? 0) > (text.match(/\)/g)?.length ?? 0) ||
  (text.match(/`/g)?.length ?? 0) % 2 === 1;

const capitalized = (text: string) =>
  /^[a-z]+(?=[\s,]|$)/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text;

/** Cuts a long sentence where a reader would pause: before a bracket, at a comma, or at a word. */
function shortened(sentence: string): string {
  let cut = sentence.slice(0, TITLE_MAX);
  while (openBrackets(cut)) {
    const open = Math.max(cut.lastIndexOf("("), cut.lastIndexOf("`"));
    if (open < TITLE_MIN) break;
    cut = cut.slice(0, open);
  }
  const comma = cut.lastIndexOf(", ");
  const space = cut.trimEnd().lastIndexOf(" ");
  const whole = cut.length < TITLE_MAX;
  const end = comma > TITLE_MAX / 2 ? comma : !whole && space > TITLE_MIN ? space : cut.length;
  return cut.slice(0, end).replace(/[\s,;:(–—-]+$/, "");
}

/** Notes are stored as plain sentences. Their first sentence becomes the title of the page. */
export function splitNote(text: string): NoteParts {
  const whole = text.trim();
  const given = LABEL.exec(whole)?.[1];
  const label = given?.replace(/^LESSON/, "Lesson") ?? null;
  const rest = given ? whole.slice(given.length).replace(/^:?\s+/, "") : whole;
  const firstLine = rest.split("\n", 1)[0]!.trim();
  for (const match of firstLine.matchAll(SENTENCE_END)) {
    const end = match.index;
    if (end > TITLE_MAX) break;
    const title = firstLine.slice(0, end);
    if (end < TITLE_MIN || openBrackets(title) || ABBREVIATION.test(`${title}${match[1]}`)) {
      continue;
    }
    return {
      label,
      title: capitalized(title),
      body: capitalized(rest.slice(end + match[0].length)),
    };
  }
  if (firstLine.length <= TITLE_MAX) {
    return {
      label,
      title: capitalized(firstLine.replace(/^#+\s+/, "").replace(/[.;:]$/, "")),
      body: rest.slice(rest.indexOf(firstLine) + firstLine.length).trim(),
    };
  }
  return { label, title: `${capitalized(shortened(firstLine))}…`, body: capitalized(rest) };
}

export interface OutlineEntry {
  readonly level: 2 | 3;
  readonly text: string;
}

export interface PageParts {
  /** What the front matter says the page is for. */
  readonly summary: string | null;
  readonly content: string;
  readonly outline: ReadonlyArray<OutlineEntry>;
}

const sameWords = (left: string, right: string) => {
  const words = (text: string) =>
    text
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.join(" ");
  return words(left) === words(right);
};

/** Takes out what the page view already shows itself: the front matter and a repeated title. */
export function splitPage(markdown: string, title: string): PageParts {
  const visible = maskMarkdownFrontmatter(markdown).trimStart();
  const head = markdown.slice(0, markdown.length - visible.length);
  const description = /^description:\s*(.+?)\s*$/m.exec(head)?.[1]?.replace(/^(["'])(.*)\1$/, "$2");
  const heading = /^#\s+(.+?)\s*(?:\n|$)/.exec(visible);
  const content =
    heading && sameWords(heading[1]!, title)
      ? visible.slice(heading[0].length).trimStart()
      : visible;
  const outline: OutlineEntry[] = [];
  let fence: string | null = null;
  for (const line of content.split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark) fence = fence === null ? mark : fence === mark ? null : fence;
    const found = fence === null ? /^(##|###)\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (found) {
      outline.push({ level: found[1] === "##" ? 2 : 3, text: plainExcerpt(found[2]!) });
    }
  }
  return {
    summary: description && !/^[|>][-+]?$/.test(description) ? description : null,
    content,
    outline,
  };
}

/** A stored day such as "2026-12-09" the way the reader writes dates. */
export function dayLabel(day: string | null, locale?: string): string | null {
  if (!day) return null;
  const date = Date.parse(`${day.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date)
    ? day
    : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(date);
}

/**
 * The full text of a note, or null while only a part of it is known. Lists carry an excerpt, and
 * saving an edited excerpt would replace the whole note with it.
 */
export function wholeNote(
  excerpt: string,
  note: { readonly data: AlmanacDocument | null; readonly error: string | null },
): string | null {
  if (note.data?.complete) return note.data.content;
  const cut = excerpt === "" || excerpt.startsWith("…") || excerpt.endsWith("…");
  return note.error !== null && !cut ? excerpt : null;
}

/**
 * Why a note may be gone or changed although its text is shown, or null once it was read. The list
 * text of a provider without a read tool is all there is, so that is no reason.
 */
export function unreadReason(note: {
  readonly error: string | null;
  readonly failure: unknown;
}): string | null {
  const { code } = (note.failure ?? {}) as { readonly code?: unknown };
  return code === "unsupported" ? null : note.error;
}

/** A search excerpt arrives as Markdown source on one line; this leaves its words. */
export function plainExcerpt(text: string): string {
  const [head = "", description = ""] =
    /^---\s(?:(?:.*?\s)?description:\s*(.*?))?(?:\s---(?=\s|$)|$)/.exec(text) ?? [];
  // A page that opens with front matter says there what it is about.
  const body = text.slice(head.length).trim() || description.replace(/^["']|["']$/g, "");
  return body
    .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/(^|\s)(?:[-*]|>)\s+/g, "$1")
    .replace(/\*\*|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The topics from the root to `path`, for breadcrumbs. */
export function topicTrail(path: string): ReadonlyArray<{ path: string; name: string }> {
  const trail: Array<{ path: string; name: string }> = [];
  for (const match of path.matchAll(/[^/]+/g)) {
    trail.push({ path: path.slice(0, match.index + match[0].length), name: match[0] });
  }
  return trail;
}

export const topicName = (path: string) => topicTrail(path).at(-1)?.name ?? path;

export interface PageMatch {
  readonly sourceId: string;
  readonly title: string;
  readonly section: string | null;
  readonly date: string | null;
  readonly text: string;
  readonly weak: boolean;
}

/** One entry for each page, with its best passage. Passages arrive best first. */
export function pageMatches(passages: ReadonlyArray<AlmanacPassage>): ReadonlyArray<PageMatch> {
  const pages = new Map<string, PageMatch>();
  for (const passage of passages) {
    if (pages.has(passage.sourceId)) continue;
    const [title = passage.title, ...sections] = passage.title.split(" > ");
    const section = sections.at(-1) ?? null;
    const text = plainExcerpt(passage.text);
    const heading = `${section ?? title} `;
    pages.set(passage.sourceId, {
      sourceId: passage.sourceId,
      title,
      section,
      date: passage.date,
      text: text.startsWith(heading) ? text.slice(heading.length) : text,
      weak: passage.weak ?? false,
    });
  }
  return [...pages.values()];
}

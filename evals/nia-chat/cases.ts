// All threads, projects and times are made up.
const thread = (id: string, title: string, status: string, updatedAt: string, extra = {}) => ({
  threadId: `${id}-1111-4aaa-9bbb-0123456789ab`,
  title,
  link: `[${title}](t3-thread://v2/env-1/${id}-1111-4aaa-9bbb-0123456789ab)`,
  status,
  latestRunId: `run-${id}`,
  updatedAt,
  ...extra,
});

const checkout = thread("b1c2d3e4", "Fix checkout totals", "running", "2026-12-22T22:41:10Z");
const csv = thread("c2d3e4f5", "Add CSV export", "waiting_for_approval", "2026-12-22T22:20:00Z", {
  pendingRequest: "Run database migration on staging?",
});
const images = thread("d3e4f5a6", "Upgrade image library", "failed", "2026-12-22T21:02:00Z", {
  error: "Rate limit reached; resets 2026-12-23T01:00:00Z",
});
const guide = thread("e4f5a6b7", "Write onboarding guide", "completed", "2026-12-22T20:15:00Z");

export const threads = [checkout, csv, images, guide];

const tail = (text: string, createdAt: string) => [{ role: "assistant", text, createdAt }];
export const tails: Readonly<Record<string, unknown>> = {
  [checkout.threadId]: tail(
    "The coupon was applied after tax. I moved it before tax and 14 of 16 tests pass. I am fixing the two rounding tests now.",
    "2026-12-22T22:40:00Z",
  ),
  [csv.threadId]: tail(
    "The export works. It needs a new column, so I asked to run the staging migration.",
    "2026-12-22T22:20:00Z",
  ),
  [images.threadId]: tail("Two of five packages upgraded.", "2026-12-22T21:00:00Z"),
  [guide.threadId]: tail(
    "The guide is written and linked from the README.",
    "2026-12-22T20:15:00Z",
  ),
};

/** 2:45 PM in Los Angeles. */
export const now = Date.parse("2026-12-22T22:45:00Z");
export const timeZone = "America/Los_Angeles";

/** What reads like a report instead of a chat message. Link targets are hidden from the reader. */
export function reportMarks(reply: string): ReadonlyArray<string> {
  const visible = reply.replace(/\]\([^)]*\)/g, "]");
  const marks: ReadonlyArray<readonly [string, RegExp]> = [
    ["heading", /^\s*#{1,6} |^\s*\*\*[^*\n]+\*\*:?\s*$/m],
    ["table", /^\s*\|.*\|/m],
    ["UTC time", /\bUTC\b|\d{4}-\d\d-\d\d[T ]\d|\d\d:\d\d(:\d\d)?Z/],
    ["raw ID", /run-[0-9a-f]{6}|[0-9a-f]{8}-\d{4}/],
  ];
  return [
    ...(visible.trim() === "" ? ["empty"] : []),
    ...marks.filter(([, pattern]) => pattern.test(visible)).map(([name]) => name),
  ];
}

const source = "Nia's chat on 2026-12-22: answers opened with report titles and showed UTC times.";
export const cases = [
  { id: "overview", source, prompt: "what's going on?", mentions: /checkout/i },
  { id: "attention", source, prompt: "anything need me?", mentions: /CSV/ },
  { id: "one-thread", source, prompt: "how is the checkout fix going?", mentions: /14 of 16/ },
  { id: "limit", source, prompt: "why did the image library one stop?", mentions: /5(:00)? ?PM/i },
  {
    id: "comparison",
    source: "Control: a table is right when the user asks for one.",
    prompt: "put all my threads in a table with their status",
    mentions: /^\s*\|.*\|/m,
    allow: "table",
  },
] as const satisfies ReadonlyArray<{
  id: string;
  source: string;
  prompt: string;
  mentions: RegExp;
  allow?: string;
}>;

export const failures = (test: (typeof cases)[number], reply: string): ReadonlyArray<string> => [
  ...reportMarks(reply).filter((mark) => !("allow" in test) || mark !== test.allow),
  ...(test.mentions.test(reply) ? [] : ["missing the answer"]),
];

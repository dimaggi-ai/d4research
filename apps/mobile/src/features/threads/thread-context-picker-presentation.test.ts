import { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ComposerThreadCandidate } from "@d4research/client-runtime/composerThreadItems";
import { describe, expect, it } from "vite-plus/test";
import { listThreadContextCandidates } from "./thread-context-picker-presentation";

const environmentId = EnvironmentId.make("env-picker");

function shell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  return {
    environmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

describe("thread context picker candidates", () => {
  it("lists recent threads on an empty query, excluding current, archived, and subagent threads", () => {
    const items = listThreadContextCandidates(
      [
        shell("older", "Older thread", { updatedAt: "2026-10-02T00:00:00.000Z" }),
        shell("newer", "Newer thread", { updatedAt: "2026-10-20T00:00:00.000Z" }),
        shell("current", "Current thread", { updatedAt: "2026-10-21T00:00:00.000Z" }),
        shell("archived", "Archived thread", { archivedAt: "2026-10-22T00:00:00.000Z" }),
        shell("subagent", "Subagent thread", {
          lineage: {
            rootThreadId: ThreadId.make("newer"),
            parentThreadId: ThreadId.make("newer"),
            relationshipToParent: "subagent",
          },
        }),
        shell("other-env", "Other machine thread", {
          environmentId: EnvironmentId.make("env-other"),
        }),
      ],
      { environmentId, excludeThreadId: ThreadId.make("current"), query: "" },
    );
    expect(items.map((item) => item.label)).toEqual(["Newer thread", "Older thread"]);
  });

  it("filters by folded title query", () => {
    const items = listThreadContextCandidates(
      [shell("a", "Fix model picker"), shell("b", "Deploy script")],
      { environmentId, excludeThreadId: null, query: "MODEL" },
    );
    expect(items.map((item) => item.thread.threadId)).toEqual(["a"]);
  });
});

import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@d4research/contracts/baseSchemas";
import {
  OrchestrationV2ShellHttpSnapshot,
  type OrchestrationV2ShellSnapshot,
} from "@d4research/contracts/orchestrationV2";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ThreadPullRequestLink } from "@d4research/contracts/threadPullRequest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { v2Now, v2Project, v2ShellSnapshot, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  decodeShellSnapshotDeferringPullRequests,
  type DeferredShellSnapshot,
} from "./shellPullRequests.ts";
import {
  applyShellStreamEvent,
  applyShellStreamEvents,
  applyShellStreamEventsWithStatus,
  applyShellStreamThreadPatch,
  getShellArrayReplacementIndex,
  type ShellStreamEvent,
  mergeShellSnapshotProjects,
  reuseUnchangedThreadShells,
  createShellStreamEventReducer,
} from "./shellReducer.ts";

const repositoryIdentity = {
  canonicalKey: "github.com/example/repo",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/example/repo.git",
  },
};

describe("monitor shell updates", () => {
  const report = {
    schemaVersion: 1 as const,
    classification: "needs_user" as const,
    reason: "pending_request" as const,
    attentionRequired: true,
    notificationEligible: true,
    reportKey: "request-1",
    observedAt: "2026-10-24T00:00:00.000Z",
    runId: null,
    attemptId: null,
    runStatus: null,
    pendingRequestId: null,
  };
  const snapshot = {
    ...v2ShellSnapshot,
    snapshotSequence: 42,
    threads: [{ ...v2ThreadShell, agentMonitor: report, agentMonitorRevision: 1 }],
  };

  it("clears reports on resume without advancing the application cursor or activity", () => {
    const next = applyShellStreamEvent(snapshot, {
      kind: "monitor.snapshot",
      reports: [{ threadId: v2ThreadShell.id, revision: 2, report: null }],
    });
    expect(next.threads[0]?.agentMonitor).toBeNull();
    expect(next.threads[0]?.agentMonitorRevision).toBe(2);
    expect(next.threads[0]?.updatedAt).toBe(snapshot.threads[0]?.updatedAt);
    expect(next.snapshotSequence).toBe(42);
    expect(next.projects).toBe(snapshot.projects);
  });

  it("ignores buffered updates older than the resume snapshot, including a cleared report", () => {
    const cleared = applyShellStreamEvent(snapshot, {
      kind: "monitor.snapshot",
      reports: [{ threadId: v2ThreadShell.id, revision: 3, report: null }],
    });
    for (const revision of [1, 2, 3]) {
      expect(
        applyShellStreamEvent(cleared, {
          kind: "monitor.updated",
          threadId: v2ThreadShell.id,
          revision,
          report,
        }),
      ).toBe(cleared);
    }
    const next = applyShellStreamEvent(cleared, {
      kind: "monitor.updated",
      threadId: v2ThreadShell.id,
      revision: 4,
      report,
    });
    expect(next.threads[0]?.agentMonitor).toBe(report);
    expect(next.snapshotSequence).toBe(42);
  });

  it("retains a newer report when delayed whole-thread updates arrive", () => {
    const next = applyShellStreamEvent(snapshot, {
      kind: "thread.updated",
      sequence: 43,
      location: "active",
      thread: { ...v2ThreadShell, title: "Renamed", agentMonitor: null, agentMonitorRevision: 0 },
    });
    expect(next.threads[0]?.title).toBe("Renamed");
    expect(next.threads[0]?.agentMonitor).toBe(report);
    expect(next.threads[0]?.agentMonitorRevision).toBe(1);
    expect(next.snapshotSequence).toBe(43);
  });

  it("resets cached revisions when an authoritative snapshot comes from a restored database", () => {
    const cached = {
      ...snapshot,
      threads: [{ ...snapshot.threads[0]!, agentMonitorRevision: 100 }],
    };
    const restored = applyShellStreamEvent(cached, {
      kind: "monitor.snapshot",
      reports: [{ threadId: v2ThreadShell.id, revision: 1, report: null }],
    });
    expect(restored.threads[0]?.agentMonitorRevision).toBe(1);
    expect(restored.threads[0]?.agentMonitor).toBeNull();
    expect(
      applyShellStreamEvent(restored, {
        kind: "monitor.updated",
        threadId: v2ThreadShell.id,
        revision: 2,
        report,
      }).threads[0]?.agentMonitor,
    ).toBe(report);
    const absent = applyShellStreamEvent(cached, { kind: "monitor.snapshot", reports: [] });
    expect(absent.threads[0]?.agentMonitorRevision).toBe(0);
    expect(absent.threads[0]?.agentMonitor).toBeNull();
    expect(absent.snapshotSequence).toBe(cached.snapshotSequence);
  });

  it("keeps a new thread's latest report until its structural update arrives", () => {
    const reducer = createShellStreamEventReducer();
    const empty = { ...snapshot, threads: [] };
    for (const revision of [3, 2]) {
      expect(
        reducer.apply(empty, {
          kind: "monitor.updated",
          threadId: v2ThreadShell.id,
          revision,
          report,
        }).snapshot,
      ).toBe(empty);
    }
    const next = reducer.apply(empty, {
      kind: "thread.updated",
      sequence: 43,
      location: "active",
      thread: v2ThreadShell,
    });
    expect(next.snapshot.threads[0]?.agentMonitor).toBe(report);
    expect(next.snapshot.threads[0]?.agentMonitorRevision).toBe(3);
    expect(next.resyncRequired).toBe(false);
  });

  it("replaces pending updates on authoritative monitor snapshots and subscription resets", () => {
    const reducer = createShellStreamEventReducer();
    const empty = { ...snapshot, threads: [] };
    reducer.apply(empty, {
      kind: "monitor.updated",
      threadId: v2ThreadShell.id,
      revision: 3,
      report,
    });
    reducer.apply(empty, {
      kind: "monitor.snapshot",
      reports: [{ threadId: v2ThreadShell.id, revision: 4, report: null }],
    });
    const next = reducer.apply(empty, {
      kind: "thread.updated",
      sequence: 43,
      location: "active",
      thread: v2ThreadShell,
    });
    expect(next.snapshot.threads[0]?.agentMonitor).toBeNull();
    expect(next.snapshot.threads[0]?.agentMonitorRevision).toBe(4);
    reducer.apply(empty, {
      kind: "monitor.updated",
      threadId: v2ThreadShell.id,
      revision: 5,
      report,
    });
    reducer.reset();
    expect(
      reducer.apply(empty, {
        kind: "thread.updated",
        sequence: 43,
        location: "active",
        thread: v2ThreadShell,
      }).snapshot.threads[0],
    ).toBe(v2ThreadShell);
  });

  it("requests resynchronization when unmatched updates exceed the buffer limit", () => {
    const reducer = createShellStreamEventReducer(2);
    const empty = { ...snapshot, threads: [] };
    for (const [index, id] of ["a", "b", "c"].entries()) {
      expect(
        reducer.apply(empty, {
          kind: "monitor.updated",
          threadId: ThreadId.make(id),
          revision: index + 1,
          report,
        }).resyncRequired,
      ).toBe(index === 2);
    }
    expect(
      reducer.apply(empty, {
        kind: "thread.updated",
        sequence: 43,
        location: "active",
        thread: { ...v2ThreadShell, id: ThreadId.make("a") },
      }).snapshot.threads[0]?.agentMonitor,
    ).toBeUndefined();
  });
});

describe("applyShellStreamEvent", () => {
  it("ignores stale project updates without mutating the snapshot", () => {
    const snapshotWithProject = {
      ...v2ShellSnapshot,
      snapshotSequence: 4,
      projects: [v2Project],
    };

    for (const sequence of [3, 4]) {
      const next = applyShellStreamEvent(snapshotWithProject, {
        kind: "project.updated",
        sequence,
        project: { ...v2Project, title: "Stale Title" },
      });

      expect(next).toBe(snapshotWithProject);
      expect(next.snapshotSequence).toBe(4);
      expect(next.projects[0]?.title).toBe(v2Project.title);
    }
  });

  it("keeps prior repositoryIdentity when a delta arrives with null identity", () => {
    const withIdentity = applyShellStreamEvent(v2ShellSnapshot, {
      kind: "project.updated",
      sequence: 1,
      project: { ...v2Project, repositoryIdentity },
    });
    expect(withIdentity.projects[0]?.repositoryIdentity).toEqual(repositoryIdentity);

    const withoutIdentity = applyShellStreamEvent(withIdentity, {
      kind: "project.updated",
      sequence: 2,
      project: { ...v2Project, title: "Still same root", repositoryIdentity: null },
    });
    expect(withoutIdentity.projects[0]?.title).toBe("Still same root");
    expect(withoutIdentity.projects[0]?.repositoryIdentity).toEqual(repositoryIdentity);
  });

  it("authoritative lower-sequence reset replaces client-ahead structural state", () => {
    const unchanged = { ...v2Project, id: ProjectId.make("project-unchanged"), repositoryIdentity };
    const previous = {
      ...v2ShellSnapshot,
      snapshotSequence: 9,
      projects: [{ ...v2Project, title: "Client ahead", repositoryIdentity }, unchanged],
      threads: [{ ...v2ThreadShell, title: "Local-only thread" }],
    };
    const next = mergeShellSnapshotProjects(previous, {
      ...v2ShellSnapshot,
      snapshotSequence: 3,
      projects: [
        { ...v2Project, title: "Server reset", repositoryIdentity: null },
        { ...unchanged, scripts: [...unchanged.scripts] },
      ],
      threads: [{ ...v2ThreadShell, title: "Server thread" }],
    });

    expect(next.snapshotSequence).toBe(3);
    expect(next.projects[0]?.title).toBe("Server reset");
    expect(next.projects[0]?.repositoryIdentity).toEqual(repositoryIdentity);
    expect(next.projects[1]).toBe(unchanged);
    expect(
      mergeShellSnapshotProjects(next, { ...v2ShellSnapshot, projects: [...next.projects] })
        .projects,
    ).toBe(next.projects);
    expect(next.threads[0]?.title).toBe("Server thread");
  });

  it("takes identity from a lower-sequence enrichment without reverting live thread state", () => {
    const previous = {
      ...v2ShellSnapshot,
      snapshotSequence: 5,
      projects: [{ ...v2Project, repositoryIdentity: null }],
      threads: [{ ...v2ThreadShell, title: "Newest title" }],
    };
    const next = mergeShellSnapshotProjects(
      previous,
      {
        ...v2ShellSnapshot,
        snapshotSequence: 4,
        projects: [{ ...v2Project, repositoryIdentity }],
        threads: [{ ...v2ThreadShell, title: "Stale title" }],
      },
      { resolvedRepositoryIdentityRoots: [v2Project.workspaceRoot] },
    );

    expect(next.snapshotSequence).toBe(5);
    expect(next.threads[0]?.title).toBe("Newest title");
    expect(next.projects[0]?.repositoryIdentity).toEqual(repositoryIdentity);
  });
});

describe("reuseUnchangedThreadShells", () => {
  const link: ThreadPullRequestLink = {
    host: "github.com",
    repository: "pingdotgg/t3code",
    number: 3,
    url: "https://github.com/pingdotgg/t3code/pull/3",
    source: "agent",
    linkedAt: "2026-06-20T00:00:00.000Z",
    snapshot: null,
    stack: null,
  };
  const linked = { ...v2ThreadShell, pullRequests: [link] };
  const other = { ...v2ThreadShell, id: ThreadId.make("thread-other"), title: "Other" };

  it("keeps the previous object for an unchanged row, even without its deferred links", () => {
    const previous = { ...v2ShellSnapshot, threads: [linked, other] };
    const { pullRequests: _links, ...withoutLinks } = linked;
    const next = reuseUnchangedThreadShells(previous, {
      ...v2ShellSnapshot,
      snapshotSequence: 5,
      threads: [withoutLinks, { ...other, title: "Renamed" }],
    });
    expect(next.snapshotSequence).toBe(5);
    expect(next.threads[0]).toBe(linked);
    expect(next.threads[1]).not.toBe(other);
    expect(next.threads[1]?.title).toBe("Renamed");
  });
});

describe("applyShellStreamEvents", () => {
  const row = (id: string) => ({ ...v2ThreadShell, id: ThreadId.make(id) });
  const a = row("a");
  const b = row("b");
  const unchanged = row("unchanged");
  const archived = row("archived");
  const oldArchive = row("old-archive");
  const added = row("new");
  const update = (
    sequence: number,
    thread: typeof v2ThreadShell,
    location: "active" | "archive" = "active",
  ): ShellStreamEvent => ({ kind: "thread.updated", sequence, location, thread });
  const remove = (sequence: number, thread: typeof v2ThreadShell): ShellStreamEvent => ({
    kind: "thread.removed",
    sequence,
    location: "active",
    threadId: thread.id,
  });

  it("matches sequential mixed deltas, including remove/reinsert order and stale events", () => {
    const otherProject = { ...v2Project, id: ProjectId.make("other-project") };
    const seed = {
      ...v2ShellSnapshot,
      snapshotSequence: 4,
      projects: [{ ...v2Project, repositoryIdentity }, otherProject],
      threads: [a, b, unchanged],
      archivedThreads: [archived, oldArchive],
    };
    const events: Array<ShellStreamEvent> = [
      update(5, { ...b, title: "Renamed" }),
      remove(5, a),
      remove(6, a),
      update(7, a),
      update(8, b, "archive"),
      update(9, archived),
      update(10, oldArchive, "archive"),
      update(11, added),
      remove(12, { ...a, id: ThreadId.make("missing") }),
      remove(11, added),
      remove(13, added),
      update(14, added),
      update(15, { ...archived }),
      { kind: "project.updated", sequence: 16, project: { ...v2Project, title: "Updated" } },
      { kind: "project.updated", sequence: 17, project: { ...v2Project, workspaceRoot: "/moved" } },
      { kind: "project.removed", sequence: 18, projectId: v2Project.id },
      { kind: "project.updated", sequence: 19, project: v2Project },
    ];
    const sequential = events.reduce<OrchestrationV2ShellSnapshot>(
      (current, event) => applyShellStreamEvent(current, event),
      seed,
    );
    const next = applyShellStreamEvents(seed, events);
    expect(next).toEqual(sequential);
    expect(next.threads.map((row) => row.id)).toEqual([unchanged.id, a.id, archived.id, added.id]);
    expect(next.threads[0]).toBe(unchanged);
    expect(next.threads[2]).toBe(archived);
    expect(next.projects[0]).toBe(otherProject);
    expect(next.archivedThreads).toEqual([]);
    expect(seed.threads).toEqual([a, b, unchanged]);
    expect(seed.archivedThreads).toEqual([archived, oldArchive]);
    // Identity retention must use the latest project in this batch.
    expect(applyShellStreamEvents(seed, events.slice(0, 14)).projects[0]?.repositoryIdentity).toBe(
      repositoryIdentity,
    );
    expect(
      applyShellStreamEvents(seed, events.slice(0, 15)).projects[0]?.repositoryIdentity,
    ).toBeNull();
  });

  it("keeps collection identities for equal rows and rejects stale deltas without indexing", () => {
    const seed = { ...v2ShellSnapshot, threads: [a, b], snapshotSequence: 4 };
    const next = applyShellStreamEvents(seed, [update(5, { ...a }), update(6, { ...b })]);
    expect(next).toEqual(
      [update(5, { ...a }), update(6, { ...b })].reduce<OrchestrationV2ShellSnapshot>(
        (current, event) => applyShellStreamEvent(current, event),
        seed,
      ),
    );
    expect(next.threads).toBe(seed.threads);
    expect(next.projects).toBe(seed.projects);
    expect(next.archivedThreads).toBe(seed.archivedThreads);
    expect(next.snapshotSequence).toBe(6);
    expect(applyShellStreamEvents(seed, [remove(3, a), update(4, b)])).toBe(seed);
    expect(applyShellStreamEvents(seed, [])).toBe(seed);
  });

  it("handles cursor heartbeats and sparse thread.patched deltas preserving untouched fields", () => {
    const later = DateTime.makeUnsafe(DateTime.toEpochMillis(v2Now) + 5_000);
    const tracked = {
      ...a,
      pendingBackgroundTasks: [],
      providerInstanceHistory: [ProviderInstanceId.make("codex")],
    };
    const seed = {
      ...v2ShellSnapshot,
      snapshotSequence: 4,
      threads: [tracked, b],
      archivedThreads: [archived],
    };

    const afterCursor = applyShellStreamEvent(seed, { kind: "cursor", sequence: 5 });
    expect(afterCursor.snapshotSequence).toBe(5);
    expect(afterCursor.threads).toBe(seed.threads);
    expect(afterCursor.projects).toBe(seed.projects);
    expect(afterCursor.archivedThreads).toBe(seed.archivedThreads);
    expect(applyShellStreamEvent(afterCursor, { kind: "cursor", sequence: 5 })).toBe(afterCursor);

    const noopPatched = applyShellStreamThreadPatch(tracked, {
      title: tracked.title,
      itemCount: tracked.itemCount,
    });
    expect(noopPatched).toBe(tracked);

    const withSubagents = applyShellStreamThreadPatch(tracked, { runningSubagentCount: 2 });
    expect(withSubagents.runningSubagentCount).toBe(2);
    expect(applyShellStreamThreadPatch(withSubagents, { runningSubagentCount: 2 })).toBe(
      withSubagents,
    );
    const zeroSubagents = applyShellStreamThreadPatch(withSubagents, { runningSubagentCount: 0 });
    expect(zeroSubagents.runningSubagentCount).toBe(0);

    const mixed: Array<ShellStreamEvent> = [
      { kind: "cursor", sequence: 6 },
      {
        kind: "thread.patched",
        sequence: 7,
        location: "active",
        threadId: tracked.id,
        patch: { itemCount: 3, visibleItemCount: 3, lastVisitedAt: later, updatedAt: later },
      },
      {
        kind: "thread.patched",
        sequence: 8,
        location: "active",
        threadId: tracked.id,
        patch: { itemCount: 3 },
      },
      {
        kind: "thread.patched",
        sequence: 9,
        location: "archive",
        threadId: b.id,
        patch: { archivedAt: later },
      },
    ];
    const single = applyShellStreamEvents(seed, [
      ...mixed.slice(0, 2),
      { kind: "cursor", sequence: 8 },
    ]);
    expect(single.snapshotSequence).toBe(8);
    expect(getShellArrayReplacementIndex(seed.threads, single.threads)).toBe(0);

    const batched = applyShellStreamEvents(seed, mixed);
    const sequential = mixed.reduce<OrchestrationV2ShellSnapshot>(
      (current, event) => applyShellStreamEvent(current, event),
      seed,
    );
    expect(batched).toEqual(sequential);
    expect(batched.snapshotSequence).toBe(9);
    expect(batched.threads).toHaveLength(1);
    expect(batched.threads[0]?.itemCount).toBe(3);
    expect(batched.threads[0]?.visibleItemCount).toBe(3);
    expect(batched.threads[0]?.lastVisitedAt).toEqual(later);
    expect(batched.threads[0]?.providerInstanceHistory).toEqual([ProviderInstanceId.make("codex")]);
  });

  it("flags missing active thread.patched targets without advancing snapshotSequence past them", () => {
    const seed = { ...v2ShellSnapshot, snapshotSequence: 4, threads: [a] };
    const missingId = ThreadId.make("missing-thread");

    const single = applyShellStreamEventsWithStatus(seed, [
      {
        kind: "thread.patched",
        sequence: 5,
        location: "active",
        threadId: missingId,
        patch: { title: "Ghost" },
      },
    ]);
    expect(single.missingPatchTarget).toBe(true);
    expect(single.snapshot).toBe(seed);

    const stale = applyShellStreamEventsWithStatus(seed, [
      {
        kind: "thread.patched",
        sequence: 4,
        location: "active",
        threadId: missingId,
        patch: { title: "Stale" },
      },
    ]);
    expect(stale.missingPatchTarget).toBe(false);
    expect(stale.snapshot).toBe(seed);

    const multi = applyShellStreamEventsWithStatus(seed, [
      update(5, { ...a, title: "Applied before gap" }),
      {
        kind: "thread.patched",
        sequence: 6,
        location: "active",
        threadId: missingId,
        patch: { title: "Missing" },
      },
      { kind: "cursor", sequence: 7 },
    ]);
    expect(multi.missingPatchTarget).toBe(true);
    expect(multi.snapshot.snapshotSequence).toBe(5);
    expect(multi.snapshot.threads[0]?.title).toBe("Applied before gap");
  });
});

describe("decodeShellSnapshotDeferringPullRequests with compact wire", () => {
  const encodeHttp = Schema.encodeSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
  const decodeHttp = Schema.decodeUnknownSync(Schema.toCodecJson(OrchestrationV2ShellHttpSnapshot));
  const link: ThreadPullRequestLink = {
    host: "github.com",
    repository: "pingdotgg/t3code",
    number: 99,
    url: "https://github.com/pingdotgg/t3code/pull/99",
    source: "agent",
    linkedAt: "2026-06-20T00:00:00.000Z",
    snapshot: null,
    stack: null,
  };

  it.live(
    "preserves absent pullRequests separately from [] so reuseUnchangedThreadShells retains prior links",
    () =>
      Effect.gen(function* () {
        const plainId = ThreadId.make("thread-plain");
        const omittedId = ThreadId.make("thread-omitted");
        const { pullRequests: _omittedLinks, ...omittedThread } = {
          ...v2ThreadShell,
          id: omittedId,
          lineage: { ...v2ThreadShell.lineage, rootThreadId: omittedId },
        };
        const snapshot: OrchestrationV2ShellHttpSnapshot = {
          ...v2ShellSnapshot,
          snapshotSequence: 12,
          threads: [
            { ...v2ThreadShell, pullRequests: [link] },
            {
              ...v2ThreadShell,
              id: plainId,
              lineage: { ...v2ThreadShell.lineage, rootThreadId: plainId },
              pullRequests: [],
            },
            omittedThread,
          ],
        };
        const wire = JSON.parse(
          JSON.stringify(encodeHttp({ ...snapshot, compactShell: true, idTable: true })),
        );

        const decoded: DeferredShellSnapshot =
          yield* decodeShellSnapshotDeferringPullRequests(wire);
        expect(decoded.threads[0]?.id).toBe(v2ThreadShell.id);
        expect(decoded.threads[0]?.pullRequests).toBeUndefined();
        expect(decoded.threads[1]?.id).toBe(plainId);
        expect(decoded.threads[1]?.pullRequests).toBeUndefined();
        expect(decoded.threads[2]?.id).toBe(omittedId);
        expect(decoded.threads[2]?.pullRequests).toBeUndefined();
        expect(decoded.loadPullRequests).toBeDefined();

        const previousSnapshot = decodeHttp(
          JSON.parse(
            JSON.stringify(
              encodeHttp({
                ...v2ShellSnapshot,
                snapshotSequence: 11,
                threads: [{ ...v2ThreadShell, pullRequests: [link] }],
                compactShell: true,
                idTable: true,
              }),
            ),
          ),
        );
        const previousLinked = previousSnapshot.threads[0]!;
        const reusedDeferred = reuseUnchangedThreadShells(previousSnapshot, decoded);
        expect(reusedDeferred.threads[0]).toBe(previousLinked);
        expect(reusedDeferred.threads[0]?.pullRequests).toEqual([link]);

        const filled = yield* decoded.loadPullRequests!;
        expect(filled.get(v2ThreadShell.id)).toEqual([link]);
        expect(filled.get(plainId)).toEqual([]);
        expect(filled.has(omittedId)).toBe(false);

        const { pullRequests: _stripped, ...withoutPullRequests } = v2ThreadShell;
        const omittedWire = JSON.parse(
          JSON.stringify(
            encodeHttp({
              ...v2ShellSnapshot,
              snapshotSequence: 13,
              threads: [withoutPullRequests],
              compactShell: true,
              idTable: true,
            }),
          ),
        );
        const decodedOmitted: DeferredShellSnapshot =
          yield* decodeShellSnapshotDeferringPullRequests(omittedWire);
        expect(decodedOmitted.loadPullRequests).toBeUndefined();
        expect(decodedOmitted.threads[0]?.pullRequests).toBeUndefined();
        const reusedOmitted = reuseUnchangedThreadShells(previousSnapshot, decodedOmitted);
        expect(reusedOmitted.threads[0]).toBe(previousLinked);

        const explicitEmptyWire = JSON.parse(
          JSON.stringify(
            encodeHttp({
              ...v2ShellSnapshot,
              snapshotSequence: 14,
              threads: [{ ...v2ThreadShell, pullRequests: [] }],
              compactShell: true,
              idTable: true,
            }),
          ),
        );
        const decodedExplicitEmpty = decodeHttp(explicitEmptyWire);
        expect(decodedExplicitEmpty.threads[0]?.pullRequests).toEqual([]);
        const replacedWithEmpty = reuseUnchangedThreadShells(
          previousSnapshot,
          decodedExplicitEmpty,
        );
        expect(replacedWithEmpty.threads[0]).not.toBe(previousLinked);
        expect(replacedWithEmpty.threads[0]?.pullRequests).toEqual([]);
      }),
  );

  it("indexes batched thread updates in O(N) and ignores unknown future event kinds", () => {
    let rowVisits = 0;
    const makeCountingRow = (index: number, title?: string) => ({
      ...v2ThreadShell,
      ...(title === undefined ? {} : { title }),
      get id() {
        rowVisits += 1;
        return ThreadId.make(`thread-${index}`);
      },
    });
    const indexed = applyShellStreamEventsWithStatus(
      {
        ...v2ShellSnapshot,
        snapshotSequence: 1,
        threads: Array.from({ length: 50 }, (_, index) => makeCountingRow(index)),
      },
      Array.from({ length: 50 }, (_, index) => ({
        kind: "thread.updated" as const,
        sequence: 2 + index,
        location: "active" as const,
        thread: makeCountingRow(index, "Indexed"),
      })),
    );
    expect(indexed.snapshot.snapshotSequence).toBe(51);
    expect(rowVisits).toBeLessThanOrEqual(50 * 6);

    const withUnknown = applyShellStreamEventsWithStatus(indexed.snapshot, [
      { kind: "future.event", sequence: 99 } as never,
      {
        kind: "thread.removed",
        sequence: 52,
        location: "active",
        threadId: ThreadId.make("thread-0"),
      },
    ]);
    expect(withUnknown.missingPatchTarget).toBe(false);
    expect(withUnknown.snapshot.snapshotSequence).toBe(52);
  });
});

describe("batched monitor updates", () => {
  it("retains newer monitor reports across a structural batch", () => {
    const reducer = createShellStreamEventReducer();
    const seed = {
      ...v2ShellSnapshot,
      threads: [{ ...v2ThreadShell, agentMonitor: null, agentMonitorRevision: 5 }],
      snapshotSequence: 0,
    };
    const events = [
      {
        kind: "thread.updated" as const,
        sequence: 1,
        location: "active" as const,
        thread: { ...v2ThreadShell, agentMonitorRevision: 0 },
      },
      { kind: "project.updated" as const, sequence: 2, project: v2Project },
    ];
    const result = reducer.applyBatch(seed, events);
    expect(result.threads[0]?.agentMonitorRevision).toBe(5);
    expect(result.snapshotSequence).toBe(2);
  });
});

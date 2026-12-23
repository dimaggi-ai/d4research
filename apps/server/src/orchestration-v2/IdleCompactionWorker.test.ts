import { ProviderSessionId, ProviderThreadId } from "@d4research/contracts/baseSchemas";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { owesBackgroundWake } from "./IdleCompactionWorker.ts";

type Records = Parameters<typeof owesBackgroundWake>[0];

const providerThread = {
  id: ProviderThreadId.make("provider-thread:active"),
  providerSessionId: ProviderSessionId.make("provider-session:active"),
} as Records["providerThreads"][number];

const records: Records = {
  thread: { activeProviderThreadId: providerThread.id },
  providerThreads: [
    { ...providerThread, id: ProviderThreadId.make("provider-thread:old") },
    providerThread,
  ],
};

it.effect("holds idle compaction only while the live session owes a wake", () =>
  Effect.gen(function* () {
    const asked: Array<string> = [];
    const answering = (owed: boolean) => (id: ProviderSessionId) => {
      asked.push(id);
      return Effect.succeed(Option.some({ owesBackgroundWake: () => Effect.succeed(owed) }));
    };
    assert.isTrue(yield* owesBackgroundWake(records, answering(true)));
    assert.isFalse(yield* owesBackgroundWake(records, answering(false)));
    assert.deepStrictEqual(asked, ["provider-session:active", "provider-session:active"]);
    // An unloaded session, or a provider that never owes wakes, holds nothing.
    assert.isFalse(yield* owesBackgroundWake(records, () => Effect.succeed(Option.none())));
    assert.isFalse(yield* owesBackgroundWake(records, () => Effect.succeed(Option.some({}))));
  }),
);

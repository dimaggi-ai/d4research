import { D4AgentError } from "@d4research/contracts/d4Agent";
import { ProviderDriverKind, ProviderInstanceId } from "@d4research/contracts/providerInstance";
import type { ServerProvider } from "@d4research/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import { d4AgentTaskFailureMessage } from "./d4AgentTaskFeedback";

const selection = {
  instanceId: ProviderInstanceId.make("worker"),
  model: "worker-model",
};

function provider(usedPercent: number): ServerProvider {
  return {
    instanceId: selection.instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-28T00:00:00.000Z",
    models: [],
    skills: [],
    slashCommands: [],
    usageLimits: {
      checkedAt: "2026-10-28T00:00:00.000Z",
      windows: [
        {
          id: "session",
          kind: "session",
          label: "Session",
          usedPercent,
          resetsAt: "2099-01-01T00:00:00.000Z",
        },
      ],
    },
  };
}

describe("d4AgentTaskFailureMessage", () => {
  it("explains a Nia model mismatch without blaming the task model", () => {
    const message = d4AgentTaskFailureMessage({
      failure: new D4AgentError({ reason: "model-mismatch" }),
      preserved: "Your draft is preserved.",
      providers: [],
      selection,
    });
    expect(message).toContain("Select the configured Nia model in the composer");
    expect(message).toContain("Your draft is preserved.");
    expect(message).not.toContain("task model is unavailable");
  });
  it("distinguishes quota exhaustion from provider availability or authentication", () => {
    const failure = new D4AgentError({ reason: "provider-unavailable" });
    expect(
      d4AgentTaskFailureMessage({
        failure,
        preserved: "Your draft is preserved.",
        providers: [provider(100)],
        selection,
      }),
    ).toContain("out of quota");
    expect(
      d4AgentTaskFailureMessage({
        failure,
        preserved: "Your draft is preserved.",
        providers: [provider(50)],
        selection,
      }),
    ).toContain("unavailable or not authenticated");
  });

  it("never calls a local model out of quota for an exhausted OpenCode Go window", () => {
    const failure = new D4AgentError({ reason: "provider-unavailable" });
    const openCode: ServerProvider = {
      ...provider(100),
      driver: ProviderDriverKind.make("opencode"),
      usageLimits: {
        checkedAt: "2026-10-28T00:00:00.000Z",
        windows: [
          {
            id: "go_rolling",
            kind: "session",
            label: "Go rolling",
            usedPercent: 100,
            resetsAt: "2099-01-01T00:00:00.000Z",
          },
        ],
      },
    };
    const localSelection = { instanceId: selection.instanceId, model: "qwen-local/model:IQ3_S" };
    expect(
      d4AgentTaskFailureMessage({
        failure,
        preserved: "Your draft is preserved.",
        providers: [openCode],
        selection: localSelection,
      }),
    ).toContain("unavailable or not authenticated");
    expect(
      d4AgentTaskFailureMessage({
        failure,
        preserved: "Your draft is preserved.",
        providers: [openCode],
        selection: { instanceId: selection.instanceId, model: "opencode-go/kimi-k2" },
      }),
    ).toContain("out of quota");
  });

  it("uses the preserved artifact name for a stale routine preparation", () => {
    expect(
      d4AgentTaskFailureMessage({
        failure: new D4AgentError({ reason: "stale" }),
        preserved: "Your brief is preserved.",
        providers: [],
        selection,
      }),
    ).toBe(
      "Not sent: Nia's context or session changed after you wrote this. Your brief is preserved. Check it, then try again.",
    );
  });
});

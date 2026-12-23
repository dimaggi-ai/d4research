import * as Effect from "effect/Effect";
import { assert, it } from "@effect/vitest";
import {
  activeD4AgentMcpServers,
  DEFAULT_D4_AGENT_SETTINGS,
  type D4AgentMcpServer,
} from "@d4research/contracts/d4Agent";
import { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import {
  codexThreadRuntimeParams,
  buildCodexTurnStartParams,
} from "../orchestration-v2/Adapters/CodexAdapter.ts";
import {
  claudeMcpQueryOverrides,
  makeClaudeQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import {
  D4_AGENT_PREFIX,
  D4_AGENT_TOOLS,
  NIA_USER_INSTRUCTIONS,
} from "@d4research/provider-core/server/d4AgentPolicy";
const session = {
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("agent"),
  providerSessionId: "session",
  providerInstanceId: ProviderInstanceId.make("codex"),
  endpoint: "http://127.0.0.1:4000/mcp",
  authorizationHeader: "Bearer test",
  browserToolsAvailable: false,
};
const policy = {
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  cwd: "/agent",
  toolPolicy: "d4-agent" as const,
  approvalPolicy: "never",
  sandboxPolicy: { type: "readOnly", networkAccess: false },
};
it.effect("Codex agent disables inherited MCP endpoints and exposes only bounded agent tools", () =>
  Effect.gen(function* () {
    const params = codexThreadRuntimeParams({
      backgroundCompaction: false,
      lateBackgroundCompaction: false,
      threadId: null,
      mcpSession: session,
      runtimePolicy: policy,
      modelSelection: { model: "selected" },
      disabledMcpServers: ["dangerous", "t3-code"],
    });
    assert.equal(params.config["features.apps"], false);
    assert.equal(params.config["features.plugins"], false);
    assert.equal(params.config["features.multi_agent"], false);
    for (const feature of [
      "view_image",
      "goals",
      "multi_agent_v2",
      "hooks",
      "codex_hooks",
      "plugin_hooks",
      "skill_search",
      "skill_mcp_dependency_install",
      "memory_tool",
      "external_agent_memory_import",
      "browser_use",
      "computer_use",
      "image_generation",
    ])
      assert.equal(params.config[`features.${feature}`], false);
    assert.equal(params.config["features.skip_host_skill_discovery"], true);
    assert.equal(params.config.project_doc_max_bytes, 0);
    assert.equal(params.config["agents.enabled"], false);
    assert.equal(params.config["skills.include_instructions"], false);
    assert.equal(params.config["skills.bundled.enabled"], false);
    assert.equal(params.baseInstructions, D4_AGENT_PREFIX);
    assert.equal(params.developerInstructions, "");
    // Server overrides are dotted keys so launch-argument MCP servers survive.
    assert.equal(params.config["mcp_servers.dangerous.enabled"], false);
    const t3Server = params.config["mcp_servers.t3-code"] as {
      tools?: Record<string, { approval_mode: string }>;
    };
    assert.deepEqual(
      t3Server?.tools,
      Object.fromEntries(D4_AGENT_TOOLS.map((name) => [name, { approval_mode: "approve" }])),
    );
    assert.equal(params.model, "selected");
    const turn = yield* buildCodexTurnStartParams({
      nativeThreadId: "native",
      codexInput: [],
      hasT3Mcp: true,
      appContext: [{ key: "private-app", text: "Private unrelated content" }],
      runtimePolicy: policy,
      modelSelection: { instanceId: session.providerInstanceId, model: "selected" },
    });
    assert.equal(turn.approvalPolicy, "never");
    assert.isUndefined(turn.additionalContext);
    assert.equal(turn.collaborationMode?.settings.developer_instructions, "");
    assert.deepEqual(turn.sandboxPolicy, { type: "readOnly", networkAccess: false });
  }),
);
it("Claude agent cannot inherit native tools, external MCP, or bypass launch flags", () => {
  const mcp = claudeMcpQueryOverrides({
    mcpSession: session,
    readOnlySandbox: true,
    d4AgentOnly: true,
  });
  assert.deepEqual(
    mcp.allowedTools,
    D4_AGENT_TOOLS.map((name) => `mcp__t3-code__${name}`),
  );
  const options = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    nativeThreadId: "native",
    resume: false,
    cwd: "/agent",
    d4AgentOnly: true,
    tools: ["Bash", "Edit"],
    ...mcp,
  });
  assert.deepEqual(options.tools, []);
  assert.isTrue(options.strictMcpConfig);
  assert.deepEqual(options.settingSources, []);
  assert.equal(options.permissionMode, "dontAsk");
  assert.equal(options.systemPrompt, D4_AGENT_PREFIX);
});

it("a normal Codex thread does not inherit a restricted session's deny list", () => {
  const params = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    disabledMcpServers: ["ordinary-server"],
    runtimePolicy: { runtimeMode: "approval-required", interactionMode: "default", cwd: "/normal" },
  });
  assert.isFalse(Object.keys(params.config.mcp_servers ?? {}).includes("ordinary-server"));
  assert.isUndefined(params.config["features.apps"]);
});

it("normal provider adapters append Nia's short home-chat instructions", () => {
  const runtimePolicy = {
    runtimeMode: "full-access" as const,
    interactionMode: "default" as const,
    cwd: "/home/nia",
    approvalPolicy: "never",
    sandboxPolicy: { type: "dangerFullAccess" },
    additionalInstructions: NIA_USER_INSTRUCTIONS,
  };
  const codex = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    runtimePolicy,
    modelSelection: { model: "selected" },
  });
  assert.equal(codex.developerInstructions, NIA_USER_INSTRUCTIONS);
  const claude = makeClaudeQueryOptions({
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    nativeThreadId: "native",
    resume: false,
    cwd: "/home/nia",
    additionalInstructions: NIA_USER_INSTRUCTIONS,
  });
  const systemPrompt = claude.systemPrompt;
  assert.isTrue(
    typeof systemPrompt === "object" && systemPrompt !== null && "type" in systemPrompt,
  );
  if (typeof systemPrompt !== "object" || systemPrompt === null || !("type" in systemPrompt)) {
    throw new Error("Expected a structured Claude system prompt");
  }
  assert.equal(systemPrompt.type, "preset");
  if (systemPrompt.type !== "preset") throw new Error("Expected the Claude preset");
  assert.include(systemPrompt.append, NIA_USER_INSTRUCTIONS);
});

const userServers: ReadonlyArray<D4AgentMcpServer> = [
  {
    name: "docs",
    enabled: true,
    transport: {
      type: "stdio",
      command: "npx",
      args: ["docs-mcp"],
      env: [{ name: "DOCS_TOKEN", value: "t" }],
    },
  },
  {
    name: "tracker",
    enabled: true,
    transport: {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "X-Key", value: "k" }],
    },
  },
];

it("user MCP servers load into Nia's Codex session and survive the inherited deny list", () => {
  const params = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    runtimePolicy: { ...policy, d4AgentMcpServers: userServers },
    disabledMcpServers: ["docs", "dangerous"],
  });
  assert.equal(params.config["mcp_servers.dangerous.enabled"], false);
  assert.isUndefined(params.config["mcp_servers.docs.enabled"]);
  assert.deepEqual(params.config["mcp_servers.docs"], {
    enabled: true,
    default_tools_approval_mode: "approve",
    command: "npx",
    args: ["docs-mcp"],
    env: { DOCS_TOKEN: "t" },
  });
  assert.deepEqual(params.config["mcp_servers.tracker"], {
    enabled: true,
    default_tools_approval_mode: "approve",
    url: "https://tracker.example/mcp",
    http_headers: { "X-Key": "k" },
  });
});

it("a no-subagents policy switches off Codex multi-agent tools", () => {
  const { toolPolicy: _, ...chat } = policy;
  const disabled = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    runtimePolicy: { ...chat, subagents: "disabled" },
  }).config;
  assert.equal(disabled["features.multi_agent"], false);
  assert.equal(disabled["features.multi_agent_v2"], false);
  assert.equal(disabled["agents.enabled"], false);
  const normal = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    runtimePolicy: chat,
  }).config;
  assert.isUndefined(normal["features.multi_agent"]);
});

it("user MCP servers load into Nia's Claude session with their tools allowed", () => {
  const mcp = claudeMcpQueryOverrides({
    mcpSession: session,
    readOnlySandbox: true,
    d4AgentOnly: true,
    d4AgentMcpServers: userServers,
  });
  assert.deepEqual(Object.keys(mcp.mcpServers ?? {}).toSorted(), ["docs", "t3-code", "tracker"]);
  assert.deepEqual(mcp.mcpServers?.docs, {
    type: "stdio",
    command: "npx",
    args: ["docs-mcp"],
    env: { DOCS_TOKEN: "t" },
  });
  assert.include(mcp.allowedTools ?? [], "mcp__docs");
  assert.include(mcp.allowedTools ?? [], "mcp__tracker");
});

it("user MCP servers never reach a normal thread", () => {
  const normal = {
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    cwd: "/n",
  };
  const codex = codexThreadRuntimeParams({
    backgroundCompaction: false,
    lateBackgroundCompaction: false,
    threadId: null,
    mcpSession: session,
    runtimePolicy: { ...normal, d4AgentMcpServers: userServers },
  });
  assert.isUndefined(codex.config["mcp_servers.docs"]);
  const claude = claudeMcpQueryOverrides({
    mcpSession: session,
    readOnlySandbox: false,
    d4AgentMcpServers: userServers,
  });
  assert.deepEqual(Object.keys(claude.mcpServers ?? {}), ["t3-code"]);
});

it("Nia loads only enabled user servers, and only at the Act permission level", () => {
  const servers = [...userServers, { ...userServers[0]!, name: "off", enabled: false }];
  const at = (permissionMode: "read-only" | "ask" | "act") =>
    activeD4AgentMcpServers({
      ...DEFAULT_D4_AGENT_SETTINGS,
      mcpServers: servers,
      permissionMode,
    }).map((server) => server.name);
  assert.deepEqual(at("read-only"), []);
  assert.deepEqual(at("ask"), []);
  assert.deepEqual(at("act"), ["docs", "tracker"]);
});

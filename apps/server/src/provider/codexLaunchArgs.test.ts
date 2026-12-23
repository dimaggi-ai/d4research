import * as NodeAssert from "node:assert/strict";

import { CodexSettings } from "@d4research/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, it } from "vite-plus/test";

import {
  codexAppServerArgs,
  codexExecLaunchArgs,
  resolveCodexLaunchArgs,
} from "./codexLaunchArgs.ts";

const decodeCodexSettings = Schema.decodeUnknownSync(CodexSettings);

describe("codexAppServerArgs", () => {
  it.each([
    {
      name: "preserves escaped TOML quotes in config values",
      launchArgs: String.raw`--config model=\"gpt-6.1-sol\" --strict-config`,
      version: "0.167.0",
      expected: ["--config", 'model="gpt-6.1-sol"', "--strict-config"],
    },
    {
      name: "lets launch args override the unload delay",
      launchArgs: "-c thread_unload_delay_secs=1800",
      expected: ["-c", "thread_unload_delay_secs=1800"],
    },
    {
      name: "preserves an escaped trailing space in saved launch arguments",
      launchArgs: "--cloud-skills-snapshot /tmp/skills.json\\ ",
      expected: ["--cloud-skills-snapshot", "/tmp/skills.json "],
    },
    {
      name: "drops unescaped Unicode padding around saved launch arguments",
      launchArgs: "\u00a0--strict-config\u00a0",
      version: "0.167.0",
      expected: ["--strict-config"],
    },
    {
      name: "preserves an escaped trailing space in the environment override",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: "--cloud-skills-snapshot skills.json\\ " },
      expected: ["--cloud-skills-snapshot", "skills.json "],
    },
    {
      name: "uses configured arguments when the environment override is blank",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: " \t " },
      version: "0.167.0",
      expected: ["--strict-config"],
    },
  ])("asks Codex to unload unsubscribed threads immediately and $name", (row) => {
    const settings = decodeCodexSettings({ launchArgs: row.launchArgs });
    const launchArgs = resolveCodexLaunchArgs(settings.launchArgs, row.environment ?? {});
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs, row.version), [
      "app-server",
      "-c",
      "thread_unload_delay_secs=0",
      ...row.expected,
    ]);
  });
});

describe("codexExecLaunchArgs", () => {
  it("keeps shared codex flags and omits app-server-only flags", () => {
    NodeAssert.deepStrictEqual(
      codexExecLaunchArgs('--strict-config --enable foo --listen off --config model="gpt 5"'),
      ["--strict-config", "--enable", "foo", "--config", "model=gpt 5"],
    );
  });
});

it("enables web search as a config override, not --search", () => {
  NodeAssert.deepStrictEqual(codexAppServerArgs("", undefined, true), [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
    "-c",
    "tools.web_search=true",
  ]);
});

it("omits the override when web search is off or unset", () => {
  NodeAssert.deepStrictEqual(codexAppServerArgs("", undefined, false), [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
  ]);
  NodeAssert.deepStrictEqual(codexAppServerArgs(""), [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
  ]);
});

it("lets an explicit launch-arg override win over the setting", () => {
  NodeAssert.deepStrictEqual(codexAppServerArgs("-c tools.web_search=false", undefined, true), [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
    "-c",
    "tools.web_search=false",
  ]);
});

it("keeps web search ahead of user launch args", () => {
  NodeAssert.deepStrictEqual(codexAppServerArgs("--strict-config", "0.167.0", true), [
    "app-server",
    "-c",
    "thread_unload_delay_secs=0",
    "-c",
    "tools.web_search=true",
    "--strict-config",
  ]);
});

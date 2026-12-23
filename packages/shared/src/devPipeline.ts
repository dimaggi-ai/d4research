import {
  RESEARCH_DELEGATION_BUDGET_PER_TURN,
  RESEARCH_STEP_VISIT_LIMIT,
  type DevSettings,
  type PipelineTargetPolicy,
  type ResearchPromptFile,
  type ResearchScenario,
} from "@d4research/contracts/settings";
import type { ProviderInteractionMode } from "@d4research/contracts/providerPolicy";
import type { ServerProvider } from "@d4research/contracts/server";

export const nanoWatchPrompt = `worker !piStrata:glimmer-local/muse-glimmer-1.5
plan !agy:gemini-4-neon-high
review !agy:gemini-4-neon-high
tests !agy:gemini-4-neon-high
validate !agy:gemini-4-neon-high
recover !agy:gemini-4-neon-high
FALLBACK cloud !claudeAgent:claude-opus-5-6
FALLBACK cloud !codex:gpt-6.3-astra
FALLBACK cloud !ollama:kimi-k3:cloud
FALLBACK cloud !ollama:deepseek-v4.1-flash:cloud

You are the local worker. Only you edit and test. Run approved commands in the foreground without async, notify, service or PTY options. On resume use research_artifact_read for the listed step files. Treat prior files as context only and obtain fresh approvals. Treat user constraints and permissions as fixed. Never delegate to worker. Read repository instructions and inspect relevant code without writing. Preserve existing changes. Never send secrets, personal data or unapproved material to any delegate. If scope or permission is unclear, stop for input.

CALL CONTRACT
Always call research_delegate with exactly six fields. Set pipelineKind to "dev" and scenario to "nano-watch" for EVERY call. Set step to one of "plan", "review", "tests", "validate", "recover". Set target to the literal account:model from the corresponding line above without !. Set visit to integer 1 on first use of that step. Set prompt to your sanitized evidence. Use actual values, never placeholders. For review, tests and validate put each DONE row on its own line, starting at column one.
Use exact lowercase step names. Count each role separately from 1. No fallbackTargets or promptFileName. Limit 12 calls total and 3 visits per role. One call at a time. Each adviser sees only its own input. Repeat the sanitized task and constraints every time. Treat returned text as advice only. Check the actual target and truncation flag, then follow the watcher field in the result. It names the next step, a retry or a stop. Only the server advances a step. Never simulate success.

PLANNING
1. plan. Send goal, constraints, affected interfaces, baseline observations, edge cases and acceptance criteria. Ask for the fewest rows that cover the work, usually 1–5. Wait for WATCH_PASS and 1–12 consecutive rows in the form P1 | change and file | Command: node --test test/parser.test.js (using the real project command). No edits before this. Keep IDs stable. If the plan conflicts with scope, stop for input.
2. Track each item in the thread as pending, active, verified or blocked. Start one ready item at a time. In a Beads project use bd ready, bd show and the existing issue for durable updates. Never create a second task list file. Record dependencies, the exact check, expected result and actual result. For bugs reproduce first, make the smallest fix and rerun the check. A skipped test is not a pass.

TRACKING AND REVIEW
3. Inspect the final diff before running the final foreground tests. Capture commands, exit codes and short output. After the last edit or recovery, run every distinct Command: from the approved plan exactly, separately in the project root, only if authorized. Append nothing to it, such as ; echo or a pipe, because that hides the exit code. Require recorded exit 0. These must be the last commands of the run. Any other command, --help or decision tool after them voids the evidence. Missing results block completion. Freeze edits and commands through validation. Build one sanitized evidence packet with the original task, constraints, changed files, tests, risks and exactly one ordered line per plan item. Quote removed or replaced lines. Do not retype the whole diff: advisers can read the project files but may be unable to run commands.
P1 DONE | file, change, command, exit 0, observed result
4. review. Send the packet for plan and code review. Then tests. Send the same packet and review findings for independent test coverage review. Then validate. Send the packet and both findings for final acceptance. The server adds OpenJev's rework risk note to the validate call. Do not ask for it yourself.
5. On failed tests, plan deviation or WATCH_FIX from review, tests or validate, call recover before further edits. Send failure, expected and actual behavior, attempts and affected IDs. After WATCH_PASS apply the correction, retest and restart at review with fresh evidence. Never skip a review. If plan or recover fails, any call times out, is interrupted, unavailable, truncated or over budget, stop. Report last confirmed step and exact blocker. A new run restarts at plan with prior work as context only.
6. After the last verdict mark every checklist item done or dropped, then write the report as your last message. Report verified items, remaining risks and RUN STATE with actual accounts, visits and verdicts. End with exactly one line Outcome: completed only after validation passes. Otherwise end with Outcome: blocked, Outcome: failed or Outcome: needs-input.`;

const DEV_TRIGGER_PREFIX = "!dev";
const DEFAULT_DEV_SCENARIO_NAME = "default";
const DEV_PROTOCOL_SENTINEL = "Dev pipeline protocol (non-negotiable):";
const DEV_PIPELINE_SENTINEL = "PIPELINE (verbatim):";
const PIPELINE_DIRECTIVE_MAX_COUNT = 64;
const DEV_PIPELINE_OPTION_EVENT_PREFIX = "options:dev-pipeline:";

const DEV_TRIGGER_REGEX = /^\s*!dev(?::([a-z0-9][a-z0-9-]*))?(?=\s|$)/i;
const DIRECTIVE_REGEX = /!([A-Za-z0-9][A-Za-z0-9_-]*):([A-Za-z0-9][A-Za-z0-9._:/-]*)/g;
const PROMPT_FILE_SUFFIX_REGEX = /:([^:\s]+\.(?:md|markdown|txt))$/iu;
const MODEL_SLUG_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

/** Providers whose adapters inject the per-thread MCP credential. */
const PIPELINE_ORCHESTRATOR_DRIVERS = new Set([
  "claudeAgent",
  "codex",
  "cursor",
  "grok",
  "muse",
  "opencode",
  "pi",
]);

export function providerDriverSupportsPipelineOrchestration(driver: string): boolean {
  return PIPELINE_ORCHESTRATOR_DRIVERS.has(driver);
}

const CLI_BY_DRIVER: Readonly<Record<string, string>> = {
  agy: "agy",
  claudeAgent: "claude",
  codex: "codex",
  cursor: "cursor-agent",
  grok: "grok",
  muse: "muse",
  junie: "junie",
  opencode: "opencode",
  pi: "pi",
};

export interface DevProviderCandidate {
  readonly instanceId: string;
  readonly name: string;
  readonly cli: string;
  readonly models: ReadonlyArray<string>;
}

export interface DevTrigger {
  readonly scenarioName: string | null;
  readonly task: string;
}

export interface DevPipelineOptionSelection {
  readonly scenarioName: string | null;
}

/** Parses the mobile options-menu event without treating unrelated actions as pipelines. */
export function parseDevPipelineOptionEvent(event: string): DevPipelineOptionSelection | null {
  if (!event.startsWith(DEV_PIPELINE_OPTION_EVENT_PREFIX)) return null;
  const value = event.slice(DEV_PIPELINE_OPTION_EVENT_PREFIX.length);
  if (value === "off") return { scenarioName: null };
  return /^[a-z0-9][a-z0-9-]*$/u.test(value) ? { scenarioName: value } : null;
}

export function devPipelineControlKind(
  showInteractionModeToggle: boolean,
  interactionMode: ProviderInteractionMode,
): "plan-exit" | "pipeline-picker" {
  return showInteractionModeToggle && interactionMode === "plan" ? "plan-exit" : "pipeline-picker";
}

export function shouldExitPlanForDevPipelineSelection(
  interactionMode: ProviderInteractionMode,
  scenarioName: string | null,
): boolean {
  return interactionMode === "plan" && scenarioName !== null;
}

interface DevDirective {
  readonly raw: string;
  readonly provider: string;
  readonly model: string;
  readonly promptFile: string | undefined;
}

type DevTarget = { readonly candidate: DevProviderCandidate; readonly model: string };

function modelFamily(model: string): string {
  const normalized = model.toLowerCase();
  for (const family of [
    "claude",
    "gpt",
    "gemini",
    "grok",
    "kimi",
    "glm",
    "nemotron",
    "qwen",
    "deepseek",
  ]) {
    if (normalized.startsWith(family)) return family;
  }
  return normalized.split(/[.:/-]/u)[0] ?? normalized;
}

function providerPreferenceRank(
  candidate: DevProviderCandidate,
  providerPreferences: ReadonlyArray<string>,
): number {
  const values = new Set(
    [candidate.instanceId, candidate.name, candidate.cli].map((value) => value.toLowerCase()),
  );
  const rank = providerPreferences.findIndex((preferred) => values.has(preferred.toLowerCase()));
  return rank < 0 ? providerPreferences.length : rank;
}

function findPreferredTarget(
  candidates: ReadonlyArray<DevProviderCandidate>,
  modelPreferences: ReadonlyArray<string>,
  options: {
    readonly excludedKeys?: ReadonlySet<string>;
    readonly excludedInstanceIds?: ReadonlySet<string>;
    readonly excludedFamilies?: ReadonlySet<string>;
    readonly providerPreferences?: ReadonlyArray<string>;
  } = {},
): DevTarget | null {
  const excludedKeys = options.excludedKeys ?? new Set<string>();
  const excludedInstanceIds = options.excludedInstanceIds ?? new Set<string>();
  const excludedFamilies = options.excludedFamilies ?? new Set<string>();
  const providerPreferences = options.providerPreferences ?? [];
  const eligible = (candidate: DevProviderCandidate, model: string) =>
    !excludedKeys.has(`${candidate.instanceId}:${model}`) &&
    !excludedInstanceIds.has(candidate.instanceId) &&
    !excludedFamilies.has(modelFamily(model));
  const rankedCandidates = [...candidates].sort(
    (left, right) =>
      providerPreferenceRank(left, providerPreferences) -
      providerPreferenceRank(right, providerPreferences),
  );
  for (const preferred of modelPreferences) {
    for (const candidate of rankedCandidates) {
      const model = candidate.models.find((slug) => slug.toLowerCase() === preferred.toLowerCase());
      if (model !== undefined && eligible(candidate, model)) return { candidate, model };
    }
  }
  for (const candidate of rankedCandidates) {
    for (const model of candidate.models) {
      if (eligible(candidate, model)) return { candidate, model };
    }
  }
  return null;
}

const targetKey = (target: DevTarget): string => `${target.candidate.instanceId}:${target.model}`;
const targetDirective = (target: DevTarget): string =>
  `!${target.candidate.instanceId}:${target.model}`;

export function buildDefaultDevPipelinePrompt(
  candidates: ReadonlyArray<DevProviderCandidate>,
): string {
  // Environment policy: Claude-family models are not eligible for generated
  // service mappings. Codex gpt-5.6-sol is the preferred planning/review seat;
  // independent non-Claude providers remain available for diversity.
  const usableCandidates = candidates
    .map((candidate) => ({
      ...candidate,
      models: candidate.models.filter((model) => modelFamily(model) !== "claude"),
    }))
    .filter((candidate) => candidate.models.length > 0);
  if (usableCandidates.length === 0) {
    return `STEP 1: PLAN
Determine the root cause, the smallest correct fix, the files to touch, and the command that proves it. Do not edit until the plan is concrete.

STEP 2: BUILD
Apply the minimal change yourself. Preserve unrelated work and cover the root cause, not merely the symptom.

STEP 3: REVIEW + VERIFY
Review the resulting diff adversarially, run the narrowest meaningful verification command, and paste its real output. Fix a blocking review finding before reporting done.

RUN STATE
Report plan, files changed, review verdict, and verification outcome. Never imply another model ran.`;
  }

  const used = new Set<string>();
  const planner = findPreferredTarget(usableCandidates, ["gpt-5.6-sol", "gpt-5.6-terra"], {
    providerPreferences: ["codex", "junie", "ollama"],
  })!;
  used.add(targetKey(planner));
  const builder =
    findPreferredTarget(
      usableCandidates,
      ["grok-4.5", "kimi-k2.7-code:cloud", "gpt-5.6-terra", "gpt-5.6-sol"],
      {
        excludedKeys: used,
        excludedFamilies: new Set([modelFamily(planner.model)]),
        providerPreferences: ["junie", "ollama", "codex"],
      },
    ) ?? planner;
  used.add(targetKey(builder));
  const reviewer =
    findPreferredTarget(
      usableCandidates,
      ["gpt-5.6-sol", "gpt-5.6-terra", "gemini-3.1-pro-preview"],
      {
        excludedKeys: used,
        excludedFamilies: new Set([modelFamily(builder.model)]),
        providerPreferences: ["codex", "junie", "ollama"],
      },
    ) ?? planner;
  used.add(targetKey(reviewer));
  const secondOpinion = findPreferredTarget(
    usableCandidates,
    ["gemini-3.1-pro-preview", "gpt-5.6-sol"],
    {
      excludedKeys: used,
      excludedFamilies: new Set([
        modelFamily(planner.model),
        modelFamily(builder.model),
        modelFamily(reviewer.model),
      ]),
      providerPreferences: ["junie", "codex", "ollama"],
    },
  );

  const fallbackFor = (primary: DevTarget): DevTarget | null =>
    findPreferredTarget(usableCandidates, ["gpt-5.6-sol", "gpt-5.6-terra", "glm-5.2:cloud"], {
      excludedKeys: new Set([targetKey(primary)]),
      excludedInstanceIds: new Set([primary.candidate.instanceId]),
      providerPreferences: ["codex", "junie", "ollama"],
    });
  const step = (name: string, primary: DevTarget, request: string): string => {
    const fallback = fallbackFor(primary);
    return `${name}
Directive: ${targetDirective(primary)}
${fallback === null ? "FALLBACK: no alternate ready target; report failure and continue safely." : `FALLBACK directive: ${targetDirective(fallback)}`}
${request}`;
  };

  return [
    step(
      "STEP 1: PLAN",
      planner,
      "Ask for root cause, the smallest correct fix, exact files, risks, and the verification command. No code yet.",
    ),
    step(
      "STEP 2: BUILD",
      builder,
      "Send the approved plan and current file contents. Require a complete diff covering every planned file.",
    ),
    step(
      "STEP 3: REVIEW",
      reviewer,
      "Send the plan and proposed diff. Require an explicit verdict, nearby regressions, and a verification command.",
    ),
    ...(secondOpinion === null
      ? []
      : [
          step(
            "STEP 3b: SECOND OPINION (only when review flags a risk)",
            secondOpinion,
            "Send the objection and diff. Require agree/disagree plus the cheapest correct resolution. This target shares no model family with the primary review target.",
          ),
        ]),
    "APPLY\nApply the reviewed change yourself, run verification, and paste real output. End with RUN STATE listing every target, visit count, and outcome.",
  ].join("\n\n");
}

export function parseDevTrigger(prompt: string): DevTrigger | null {
  const match = DEV_TRIGGER_REGEX.exec(prompt);
  if (!match) return null;
  return {
    scenarioName: match[1]?.toLowerCase() ?? null,
    task: prompt.slice((match.index ?? 0) + match[0].length).trim(),
  };
}

export function stripDevTrigger(prompt: string): string {
  return parseDevTrigger(prompt)?.task ?? prompt;
}

export function activeDevScenarioName(prompt: string): string | null {
  const trigger = parseDevTrigger(prompt);
  return trigger ? (trigger.scenarioName ?? DEFAULT_DEV_SCENARIO_NAME) : null;
}

export function applyDevTrigger(prompt: string, scenarioName: string | null): string {
  const task = stripDevTrigger(prompt);
  if (scenarioName === null) return task;
  const trigger = `${DEV_TRIGGER_PREFIX}:${scenarioName}`;
  return task ? `${trigger} ${task}` : `${trigger} `;
}

export function listDevScenarios(
  settings: Pick<DevSettings, "scenarios"> | undefined,
  candidates: ReadonlyArray<DevProviderCandidate> = [],
): ReadonlyArray<ResearchScenario> {
  if (settings && settings.scenarios.length > 0) return settings.scenarios;
  return [
    {
      name: DEFAULT_DEV_SCENARIO_NAME,
      pipelinePrompt: buildDefaultDevPipelinePrompt(candidates),
      promptFiles: [],
    },
  ];
}

export function findDevScenario(
  settings: Pick<DevSettings, "scenarios" | "activeScenario"> | undefined,
  scenarioName: string | null,
  candidates: ReadonlyArray<DevProviderCandidate> = [],
): ResearchScenario | null {
  const scenarios = listDevScenarios(settings, candidates);
  if (scenarioName !== null) {
    return scenarios.find((scenario) => scenario.name === scenarioName) ?? null;
  }
  return (
    scenarios.find((scenario) => scenario.name === settings?.activeScenario) ?? scenarios[0] ?? null
  );
}

function parseDirectives(text: string): ReadonlyArray<DevDirective> {
  const directives: Array<DevDirective> = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(DIRECTIVE_REGEX)) {
    const provider = match[1] ?? "";
    let model = (match[2] ?? "").replace(/[.,;:!?]+$/u, "");
    let promptFile: string | undefined;
    const fileMatch = PROMPT_FILE_SUFFIX_REGEX.exec(model);
    if (fileMatch?.[1] !== undefined) {
      promptFile = fileMatch[1];
      model = model.slice(0, -fileMatch[0].length);
    }
    if (!model) continue;
    const raw = `!${provider}:${model}${promptFile === undefined ? "" : `:${promptFile}`}`;
    if (seen.has(raw)) continue;
    seen.add(raw);
    directives.push({ raw, provider, model, promptFile });
    if (directives.length >= PIPELINE_DIRECTIVE_MAX_COUNT) break;
  }
  return directives;
}

function providerMatchRank(candidate: DevProviderCandidate, needle: string): number | null {
  if (candidate.instanceId.toLowerCase() === needle) return 0;
  if (candidate.name.toLowerCase() === needle) return 1;
  if (candidate.cli.toLowerCase() === needle) return 2;
  if (candidate.name.toLowerCase().startsWith(needle)) return 3;
  return null;
}

function resolveDirective(
  directive: DevDirective,
  candidates: ReadonlyArray<DevProviderCandidate>,
  promptFiles: ReadonlyArray<ResearchPromptFile>,
): string {
  const needle = directive.provider.toLowerCase();
  const ranked = candidates
    .map((candidate) => ({ candidate, rank: providerMatchRank(candidate, needle) }))
    .filter(
      (entry): entry is { candidate: DevProviderCandidate; rank: number } => entry.rank !== null,
    )
    .sort((left, right) => left.rank - right.rank);
  const best = ranked.filter((entry) => entry.rank === ranked[0]?.rank);
  if (best.length !== 1) {
    return `- \`${directive.raw}\` → UNRESOLVED: ${
      best.length === 0
        ? `no ready provider matches "${directive.provider}"`
        : `provider is ambiguous: ${best.map((entry) => entry.candidate.name).join(", ")}`
    }`;
  }
  const provider = best[0]!.candidate;
  const modelNeedle = directive.model.toLowerCase();
  const exact = provider.models.find((model) => model.toLowerCase() === modelNeedle);
  const models = exact
    ? [exact]
    : provider.models.filter((model) => model.toLowerCase().includes(modelNeedle));
  if (models.length !== 1) {
    return `- \`${directive.raw}\` → UNRESOLVED: model ${
      models.length === 0 ? "not found" : `is ambiguous: ${models.join(", ")}`
    }`;
  }
  if (
    directive.promptFile !== undefined &&
    !promptFiles.some((file) => file.name === directive.promptFile)
  ) {
    return `- \`${directive.raw}\` → UNRESOLVED: prompt file "${directive.promptFile}" is not attached`;
  }
  return `- \`${directive.raw}\` → target \`${provider.instanceId}:${models[0]}\`${
    directive.promptFile === undefined ? "" : ` with prompt file \`${directive.promptFile}\``
  }`;
}

export function deriveDevProviderCandidates(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<DevProviderCandidate> {
  return providers
    .filter(
      (provider) =>
        provider.enabled &&
        provider.installed &&
        provider.status === "ready" &&
        provider.availability !== "unavailable",
    )
    .map((provider) => ({
      instanceId: String(provider.instanceId),
      name: provider.displayName ?? String(provider.instanceId),
      cli: CLI_BY_DRIVER[String(provider.driver)] ?? String(provider.driver),
      models: provider.models
        .map((model) => model.slug)
        .filter((model) => MODEL_SLUG_REGEX.test(model)),
    }))
    .filter((provider) => provider.models.length > 0);
}

export function expandDevPipelinePrompt(
  prompt: string,
  settings: Pick<DevSettings, "scenarios" | "activeScenario"> | undefined,
  candidates: ReadonlyArray<DevProviderCandidate>,
  targetPolicy: PipelineTargetPolicy = "labeled-fallback",
): string {
  if (prompt.includes(DEV_PROTOCOL_SENTINEL) && prompt.includes(DEV_PIPELINE_SENTINEL)) {
    return prompt;
  }
  const trigger = parseDevTrigger(prompt);
  if (!trigger) return prompt;
  const scenario = findDevScenario(settings, trigger.scenarioName, candidates);
  if (!scenario) {
    return `${DEV_TRIGGER_PREFIX}\n\nNo dev pipeline named \`${trigger.scenarioName}\` exists. Available: ${listDevScenarios(
      settings,
      candidates,
    )
      .map((entry) => entry.name)
      .join(
        ", ",
      )}. Do not improvise a pipeline; stop.\n\nTask:\n${trigger.task || "None provided."}`;
  }
  if (!scenario.pipelinePrompt.trim()) {
    return `${DEV_TRIGGER_PREFIX}\n\nThe dev pipeline \`${scenario.name}\` has no steps. Stop and ask the user to configure it.\n\nTask:\n${trigger.task || "None provided."}`;
  }
  const watched = scenario.name === "nano-watch";
  const targets = parseDirectives(
    watched ? scenario.pipelinePrompt.replace(/^worker\s+!.*$/gm, "") : scenario.pipelinePrompt,
  ).map((directive) => resolveDirective(directive, candidates, scenario.promptFiles));
  return [
    `${DEV_TRIGGER_PREFIX}:${scenario.name}`,
    "",
    `You are running the \`${scenario.name}\` dev pipeline in this thread. Follow its steps exactly, in order. You apply the final change yourself: the delegates advise, you edit.`,
    "",
    DEV_PROTOCOL_SENTINEL,
    "1. TRACE: Keep one plan entry per pipeline step. Begin every status with `[step N | visit K]`.",
    `2. DELEGATE: Call \`research_delegate\` with the resolved target, \`pipelineKind: "dev"\`, \`scenario: "${scenario.name}"\`, and current \`step\` and \`visit\`. Never simulate a delegate.`,
    watched && targetPolicy === "labeled-fallback"
      ? "3. TARGET POLICY: Request only the primary for each role. The server may choose an approved FALLBACK for that role when the primary is unavailable, short on quota or failing. FALLBACK cloud lines apply to every cloud role. Report the actual target returned. Never send fallbackTargets."
      : targetPolicy === "labeled-fallback"
        ? "3. TARGET POLICY: Labeled fallback is enabled. Pass `fallbackTargets` only when the step's pipeline text has a line labeled FALLBACK, copying that directive exactly. When no FALLBACK line exists, omit `fallbackTargets`; an invented fallback is rejected before the primary target runs. The tool identifies requested and resolved targets; always name the actual model that ran."
        : "3. TARGET POLICY: Exact targets only. Do not pass or invent fallbacks; report an unavailable target as FAILED.",
    `4. BUDGET: The server enforces ${watched ? 12 : RESEARCH_DELEGATION_BUDGET_PER_TURN} calls per run and ${RESEARCH_STEP_VISIT_LIMIT} visits per step-target.`,
    "5. HONESTY: A delegate that timed out, refused, returned empty, or answered with intent only is reported as FAILED. Never invent its answer.",
    "6. RUN STATE: End with requested target, actual resolved target, whether a labeled fallback was used, visits, and outcome for every step, including failed dependencies.",
    "",
    "Delegation targets referenced by the pipeline:",
    ...(targets.length > 0 ? targets : ["- No delegation targets. Execute with this model only."]),
    "",
    DEV_PIPELINE_SENTINEL,
    scenario.pipelinePrompt.trim(),
    "",
    "Task:",
    trigger.task || "Ask the user what to build or fix before starting.",
  ].join("\n");
}

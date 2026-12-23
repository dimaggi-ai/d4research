import type { AssistantCitation } from "@d4research/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@d4research/contracts/baseSchemas";
import {
  serializeAssistantCitation,
  collectAssistantCitations,
  expandAssistantCitationsForProvider,
} from "@d4research/shared/assistantCitations";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  mergeWithDefaultKeybindings,
} from "@d4research/shared/keybindings";
import { describe, expect, it } from "vite-plus/test";
import {
  clampCollapsedComposerCursor,
  collapseExpandedComposerCursor,
  composerSubmissionIntentForKey,
  sendAndNextChordMeanings,
  composerStateAtPromptEnd,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  extendReplacementRangeForTrailingSpace,
  describeStagedHandoffBanner,
  formatAssistantCitationForComposer,
  isCollapsedCursorAdjacentToInlineToken,
  parseStandaloneComposerSlashCommand,
  isPathSuggestionCurrent,
  replaceTextRange,
} from "./composer-logic";
import { carryDisplacedCustomAnswerIntoPrompt } from "./pendingUserInput";
import { formatTerminalContextReference } from "./lib/terminalContext";
import { resolveComposerDispatchMode } from "@d4research/client-runtime/state/composer-dispatch";
import { threadPullRequestKeyOf } from "@d4research/client-runtime/thread-pull-requests";
import { filterComposerPullRequestMatches } from "@d4research/shared/composerPullRequestMatches";
import { slashCommandItemsForPromptPosition } from "./components/chat/composerSlashCommandSearch";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
  messageId: MessageId.make("message-1"),
  text: "Keep Unicode 👋 and punctuation (here).",
  start: 3,
  end: 40,
  prefix: "前: ",
  suffix: " 後",
};

const terminalReference = formatTerminalContextReference({
  id: "ctx-1",
  terminalLabel: "Terminal 1",
  lineStart: 3,
  lineEnd: 4,
});

describe("composerSubmissionIntentForKey", () => {
  const input = {
    keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    context: {},
    platform: "Linux",
    isSoftwareKeyboardOpen: false,
    hasSoftwareKeyboard: false,
    isDraftThread: false,
  };
  const enter = {
    key: "Enter",
    code: "Enter",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  };

  it.each([
    ["enter", "one line", false, "foreground"],
    ["enter", "one line", true, "next"],
    ["mod-enter-multiline", "one line", false, "foreground"],
    ["mod-enter-multiline", "two\nlines", false, null],
    ["mod-enter-multiline", "two\nlines", true, "foreground"],
    ["mod-enter", "one line", false, null],
    ["mod-enter", "one line", true, "foreground"],
  ] as const)("honors %s for %j", (sendShortcut, prompt, ctrlKey, expected) => {
    expect(
      composerSubmissionIntentForKey({
        ...input,
        event: { ...enter, ctrlKey },
        sendShortcut,
        prompt,
      }),
    ).toBe(expected);
  });

  it("lets only a key of its own always send and go to the next thread", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "alt+enter",
          command: "composer.sendAndNextThread",
          when: "composerFocus && !draftThreadRoute && !turnRunning",
        },
      ]),
    );
    const own = { ...input, keybindings, event: { ...enter, altKey: true } };
    expect(composerSubmissionIntentForKey(own)).toBe("next");
    expect(sendAndNextChordMeanings(own)).toEqual({ sendsQueuedMessage: false, followsUp: false });
    expect(sendAndNextChordMeanings({ ...input, event: { ...enter, ctrlKey: true } })).toEqual({
      sendsQueuedMessage: true,
      followsUp: true,
    });
    expect(
      sendAndNextChordMeanings({
        ...input,
        platform: "MacIntel",
        event: { ...enter, metaKey: true },
      }),
    ).toEqual({ sendsQueuedMessage: false, followsUp: true });
  });

  it.each(["MacIntel", "Win32", "Linux"])("uses the configured actions on %s", (platform) => {
    const modEnter = {
      ...enter,
      metaKey: platform === "MacIntel",
      ctrlKey: platform !== "MacIntel",
    };
    for (const sendShortcut of ["enter", "mod-enter", "mod-enter-multiline"] as const) {
      const running = { ...input, platform, sendShortcut, prompt: "two\nlines", isRunning: true };
      // When the send shortcut already needs Mod+Enter, the alternate action takes Shift as well.
      const alternateKey = sendShortcut === "enter" ? modEnter : { ...modEnter, shiftKey: true };
      const intent = composerSubmissionIntentForKey({ ...running, event: alternateKey });
      expect(intent).toBe("alternate");
      for (const activeTurnDefault of ["queue", "steer"] as const) {
        expect(
          resolveComposerDispatchMode({
            running: true,
            alternateModifier: intent === "alternate",
            activeTurnDefault,
          }),
        ).toBe(activeTurnDefault === "queue" ? "steer" : "queue");
      }
      expect(
        composerSubmissionIntentForKey({
          ...input,
          platform,
          sendShortcut,
          isDraftThread: true,
          event: { ...modEnter, altKey: true },
        }),
      ).toBe("background");
      expect(
        composerSubmissionIntentForKey({
          ...input,
          platform,
          sendShortcut,
          event: { ...modEnter, altKey: true },
        }),
      ).toBe("background");
      expect(
        composerSubmissionIntentForKey({
          ...input,
          platform,
          sendShortcut,
          isDraftThread: true,
          event: modEnter,
        }),
        // Mod+Enter is the plain send when the empty draft already needs the modifier.
      ).toBe(sendShortcut === "mod-enter" ? "foreground" : "background");
      expect(
        composerSubmissionIntentForKey({ ...running, event: { ...enter, shiftKey: true } }),
      ).toBeNull();
    }
  });

  it("leaves queued-message steering on Mod+Shift+Enter outside a draft", () => {
    expect(
      composerSubmissionIntentForKey({
        ...input,
        isRunning: true,
        event: { ...enter, ctrlKey: true, shiftKey: true },
      }),
    ).toBeNull();
  });

  it("does not start a background thread with the queued-message shortcut", () => {
    expect(
      composerSubmissionIntentForKey({
        ...input,
        isDraftThread: true,
        event: { ...enter, ctrlKey: true, shiftKey: true },
      }),
    ).toBeNull();
  });

  it.each([
    ["mod+arrowup", { key: "ArrowUp", ctrlKey: true }],
    ["shift+tab", { key: "Tab", shiftKey: true }],
  ] as const)("accepts a remapped %s action", (key, event) => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key, command: "composer.sendBackground", when: "composerFocus && draftThreadRoute" },
      ]),
    );
    expect(
      composerSubmissionIntentForKey({
        ...input,
        keybindings,
        isDraftThread: true,
        event: { ...enter, ...event },
      }),
    ).toBe("background");
  });

  it("uses remapped keys and removes the old action bindings", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        {
          key: "alt+q",
          command: "composer.sendAlternate",
          when: "composerFocus && turnRunning",
        },
        {
          key: "alt+b",
          command: "composer.sendBackground",
          when: "composerFocus && draftThreadRoute",
        },
      ]),
    );
    const custom = { ...input, keybindings };
    expect(
      composerSubmissionIntentForKey({
        ...custom,
        isRunning: true,
        event: { ...enter, key: "q", altKey: true },
      }),
    ).toBe("alternate");
    expect(
      composerSubmissionIntentForKey({
        ...custom,
        isDraftThread: true,
        event: { ...enter, key: "b", altKey: true },
      }),
    ).toBe("background");
    expect(
      composerSubmissionIntentForKey({
        ...custom,
        isRunning: true,
        event: { ...enter, ctrlKey: true },
      }),
    ).toBe("foreground");
    expect(
      composerSubmissionIntentForKey({
        ...custom,
        isDraftThread: true,
        event: { ...enter, ctrlKey: true, shiftKey: true },
      }),
    ).toBeNull();
    expect(
      composerSubmissionIntentForKey({ ...custom, event: { ...enter, key: "b", altKey: true } }),
    ).toBeNull();
  });

  it("sends on Enter when a binding conditioned on !rightPanelOpen is inactive", () => {
    const keybindings = mergeWithDefaultKeybindings(
      compileResolvedKeybindingsConfig([
        { key: "enter", command: "commandPalette.toggle", when: "!rightPanelOpen" },
      ]),
    );
    const conditioned = { ...input, keybindings, sendShortcut: "enter" as const, event: enter };
    expect(composerSubmissionIntentForKey(conditioned)).toBeNull();
    expect(
      composerSubmissionIntentForKey({ ...conditioned, context: { rightPanelOpen: true } }),
    ).toBe("foreground");
  });

  it.each(["MacIntel", "Linux"])(
    "keeps modifier submission available with the software keyboard open on %s",
    (platform) => {
      const modEnter = {
        ...enter,
        metaKey: platform === "MacIntel",
        ctrlKey: platform !== "MacIntel",
      };
      const keyboardOpen = { ...input, platform, isSoftwareKeyboardOpen: true };
      expect(composerSubmissionIntentForKey({ ...keyboardOpen, event: modEnter })).toBe("next");
      expect(
        composerSubmissionIntentForKey({ ...keyboardOpen, isRunning: true, event: modEnter }),
      ).toBe("alternate");
      expect(
        composerSubmissionIntentForKey({ ...keyboardOpen, isDraftThread: true, event: modEnter }),
      ).toBe("background");
    },
  );

  it.each([
    { isSoftwareKeyboardOpen: true },
    { hasSoftwareKeyboard: true, event: { ...enter, code: "" } },
    { event: { ...enter, isComposing: true } },
    { event: { ...enter, keyCode: 229 } },
    { event: { ...enter, repeat: true } },
  ])("does not submit with %j", (override) => {
    expect(composerSubmissionIntentForKey({ ...input, event: enter, ...override })).toBeNull();
  });

  it.each([
    ["enter", "one line", false, "foreground"],
    ["enter", "two\nlines", false, "foreground"],
    ["mod-enter-multiline", "one line", false, "foreground"],
    ["mod-enter-multiline", "two\nlines", false, null],
    ["mod-enter-multiline", "two\nlines", true, "foreground"],
    ["mod-enter", "one line", false, null],
    ["mod-enter", "one line", true, "foreground"],
  ] as const)("uses %s for %j with modifier=%s", (sendShortcut, prompt, modifierKey, expected) => {
    expect(
      composerSubmissionIntentForKey({
        keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
        platform: "Linux",
        context: { composerFocus: true },
        isSoftwareKeyboardOpen: false,
        hasSoftwareKeyboard: false,
        event: {
          key: "Enter",
          shiftKey: false,
          ctrlKey: modifierKey,
          metaKey: false,
          altKey: false,
        },
        isDraftThread: false,
        sendShortcut,
        prompt,
      }),
    ).toBe(expected);
  });

  it.each([
    ["enter", false, "alternate"],
    ["enter", true, null],
    ["mod-enter-multiline", false, "foreground"],
    ["mod-enter-multiline", true, "alternate"],
    ["mod-enter", false, "foreground"],
    ["mod-enter", true, "alternate"],
  ] as const)(
    "resolves running follow-ups with %s and shift=%s",
    (sendShortcut, shiftKey, expected) => {
      expect(
        composerSubmissionIntentForKey({
          keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
          platform: "Linux",
          context: { composerFocus: true },
          isSoftwareKeyboardOpen: false,
          hasSoftwareKeyboard: false,
          event: { key: "Enter", shiftKey, ctrlKey: true, metaKey: false, altKey: false },
          isDraftThread: false,
          isRunning: true,
          sendShortcut,
          prompt: "two\nlines",
        }),
      ).toBe(expected);
    },
  );

  it("submits an Enter that a dictation or macro tool injects with an empty code", () => {
    expect(composerSubmissionIntentForKey({ ...input, event: { ...enter, code: "" } })).toBe(
      "foreground",
    );
  });

  it("falls through Ctrl+Enter to foreground submit when no queued message intercepted it", () => {
    const cases = [
      ["MacIntel", { composerEmpty: false }, "enter", "hello", { ctrlKey: true }, "foreground"],
      ["MacIntel", { composerEmpty: false }, "mod-enter", "hello", { ctrlKey: true }, "foreground"],
      ["Linux", { composerEmpty: true }, "mod-enter", "", { ctrlKey: true }, "foreground"],
      [
        "MacIntel",
        { composerEmpty: true },
        "enter",
        "hello",
        { metaKey: true, shiftKey: true },
        null,
      ],
      ["Linux", { composerEmpty: true }, "enter", "hello", { ctrlKey: true, shiftKey: true }, null],
    ] as const;
    for (const [platform, context, sendShortcut, prompt, mods, expected] of cases) {
      expect(
        composerSubmissionIntentForKey({
          ...input,
          platform,
          context,
          sendShortcut,
          prompt,
          event: { ...enter, ...mods },
        }),
      ).toBe(expected);
    }
  });
});

describe("formatAssistantCitationForComposer", () => {
  it.each([undefined, "", " \n\t "])(
    "keeps citation-only insertion for a blank comment %j",
    (comment) => {
      expect(formatAssistantCitationForComposer(citation, comment)).toBe(
        `${serializeAssistantCitation(citation)} `,
      );
    },
  );

  it("binds a multiline comment to its citation without adding standalone prompt text", () => {
    const comment = 'What does "keep" mean? 👋\n  Please show an example.';
    const text = formatAssistantCitationForComposer(citation, `  ${comment}\n`);
    const boundCitation = { ...citation, comment };
    expect(text).toBe(`${serializeAssistantCitation(boundCitation)} `);
    expect(collectAssistantCitations(text).map((entry) => entry.citation)).toEqual([boundCitation]);
    expect(expandAssistantCitationsForProvider(text)).toMatch(/^\[assistant-quote-1\] \n\n/);
  });
});
describe("detectComposerTrigger", () => {
  it.each(["\u3000"])("detects completion after Unicode space %j", (space) => {
    for (const [token, kind, query] of [
      ["@src", "path", "src"],
      ["#123", "pull-request", "123"],
      ["$review", "skill", "review"],
      [":review", "skill", "review"],
      ["/model", "slash-command", "model"],
    ]) {
      const prefix = `日本語${space}`;
      const text = `${prefix}${token}`;
      expect(detectComposerTrigger(text, text.length)).toEqual({
        kind,
        query,
        rangeStart: prefix.length,
        rangeEnd: text.length,
      });
    }
  });

  it.each([
    "It costs $5",
    "budget $9.99",
    "only $.99",
    "about €20",
    "raise $10k",
    "raise $10k.",
    "is it $5?",
  ])("does not detect a skill trigger for the amount in %j", (text) => {
    expect(detectComposerTrigger(text, text.length)).toBeNull();
  });

  it.each([
    ["Run /tmp/build.sh", "Run /tmp/build.sh".length],
    ["/etc/hosts", "/etc/hosts".length],
  ])("keeps the path in %j out of the slash menu", (text, cursor) => {
    expect(detectComposerTrigger(text, cursor)).toBeNull();
  });

  it.each(["Use "])("detects inline slash skills after %j", (prefix) => {
    const text = `${prefix}/skill:review later`;
    const cursor = `${prefix}/skill:review`.length;
    expect(detectComposerTrigger(text, cursor)).toEqual({
      kind: "slash-command",
      query: "skill:review",
      rangeStart: prefix.length,
      rangeEnd: cursor,
    });
  });

  it.each(["Use /", "Use /review"])("detects the inline slash token in %j", (text) => {
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "slash-command",
      query: text.slice(5),
      rangeStart: 4,
      rangeEnd: text.length,
    });
  });

  it.each([
    "Use/review",
    "https://example.com/review",
    "Use /review ",
    "@app/_components/table.tsx:266-271???",
  ])("does not trigger for %j", (text) =>
    expect(detectComposerTrigger(text, text.length)).toBeNull(),
  );

  it("detects @path trigger at cursor", () => {
    const text = "Please check @src/com";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "path",
      query: "src/com",
      rangeStart: "Please check ".length,
      rangeEnd: text.length,
    });
  });

  it("detects slash command token while typing command name", () => {
    const text = "/mo";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "mo",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("keeps /model as a slash command item", () => {
    const text = "/model";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "model",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("does not keep a subcommand trigger active after /model arguments", () => {
    const text = "/model spark";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toBeNull();
  });

  it("detects non-model slash commands while typing", () => {
    const text = "/pl";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "pl",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it("keeps slash command detection active for provider commands", () => {
    const text = "/rev";
    const trigger = detectComposerTrigger(text, text.length);

    expect(trigger).toEqual({
      kind: "slash-command",
      query: "rev",
      rangeStart: 0,
      rangeEnd: text.length,
    });
  });

  it.each([
    "It costs $5",
    "raise $10k",
    "$20/month",
    "$20/",
    "$5-10",
    "$5-",
    "$5–$10",
    "$1,000+",
    "$5-$10).",
    "$3/1M",
    "$8/user/month",
  ])("does not detect a skill trigger for the amount in %j", (text) => {
    expect(detectComposerTrigger(text, text.length)).toBeNull();
  });

  it.each(["$", "€", "£", "¥", "₹", "₩", "₿", "𑿝"])(
    "detects %sskill trigger at cursor",
    (prefix) => {
      const text = `Use ${prefix}gh-fi`;
      const trigger = detectComposerTrigger(text, text.length);

      expect(trigger).toEqual({
        kind: "skill",
        query: "gh-fi",
        rangeStart: "Use ".length,
        rangeEnd: text.length,
      });
    },
  );

  it("detects a skill right after full-width punctuation", () => {
    const text = "请用，$review";
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "skill",
      query: "review",
      rangeStart: "请用，".length,
      rangeEnd: text.length,
    });
    expect(detectComposerTrigger("价格，$5", "价格，$5".length)).toBeNull();
  });

  it("detects a path right after full-width punctuation", () => {
    const text = "请看，@src";
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "path",
      query: "src",
      rangeStart: "请看，".length,
      rangeEnd: text.length,
    });
    expect(detectComposerTrigger("请看，@a.ts:12", "请看，@a.ts:12".length)).toBeNull();
    expect(detectComposerTrigger("user@host", "user@host".length)).toBeNull();
    expect(detectComposerTrigger("@报告（最终）.md", "@报告（最终）.md".length)).toMatchObject({
      kind: "path",
      query: "报告（最终）.md",
      rangeStart: 0,
    });
  });

  it("detects a pull request number at a token boundary", () => {
    const text = "Compare this with #8737";

    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "pull-request",
      query: "8737",
      rangeStart: "Compare this with ".length,
      rangeEnd: text.length,
    });
  });

  it("opens pull request completion from a bare hash", () => {
    const text = "Compare with #";

    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "pull-request",
      query: "",
      rangeStart: "Compare with ".length,
      rangeEnd: text.length,
    });
  });

  it("detects a one-word pull request search", () => {
    const text = "Compare with #composer";

    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "pull-request",
      query: "composer",
      rangeStart: "Compare with ".length,
      rangeEnd: text.length,
    });
  });

  it("supports hyphenated pull request search terms", () => {
    const text = "Find #inline-context";

    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "pull-request",
      query: "inline-context",
      rangeStart: "Find ".length,
      rangeEnd: text.length,
    });
  });

  it("does not keep pull request completion active for headings or embedded hashes", () => {
    expect(detectComposerTrigger("# Heading", "# Heading".length)).toBeNull();
    expect(detectComposerTrigger("issue#123", "issue#123".length)).toBeNull();
  });

  it("detects a directive trigger only at the start of the message", () => {
    const text = "!cod";
    expect(detectComposerTrigger(text, text.length)).toEqual({
      kind: "directive",
      query: "cod",
      rangeStart: 0,
      rangeEnd: text.length,
    });

    const provider = "!codex:gpt";
    expect(detectComposerTrigger(provider, provider.length)).toEqual({
      kind: "directive",
      query: "codex:gpt",
      rangeStart: 0,
      rangeEnd: provider.length,
    });
  });

  it("leaves a mid-message ! as prose", () => {
    const text = "compare with !codex";
    expect(detectComposerTrigger(text, text.length)).toBeNull();
    const secondLine = "ask\n!codex";
    expect(detectComposerTrigger(secondLine, secondLine.length)).toBeNull();
  });

  it("detects @path trigger in the middle of existing text", () => {
    const text = "Please inspect @in this sentence";
    const cursorAfterAt = "Please inspect @".length;

    const trigger = detectComposerTrigger(text, cursorAfterAt);
    expect(trigger).toEqual({
      kind: "path",
      query: "",
      rangeStart: "Please inspect ".length,
      rangeEnd: cursorAfterAt,
    });
  });

  it("detects @path trigger with query typed mid-text", () => {
    const text = "Please inspect @srin this sentence";
    const cursorAfterQuery = "Please inspect @sr".length;

    const trigger = detectComposerTrigger(text, cursorAfterQuery);
    expect(trigger).toEqual({
      kind: "path",
      query: "sr",
      rangeStart: "Please inspect ".length,
      rangeEnd: cursorAfterQuery,
    });
  });

  it("detects trigger with true cursor even when regex-based mention detection would false-match", () => {
    const text = "Please inspect @in this sentence";
    const cursorAfterAt = "Please inspect @".length;

    const trigger = detectComposerTrigger(text, cursorAfterAt);
    expect(trigger).not.toBeNull();
    expect(trigger?.kind).toBe("path");
    expect(trigger?.query).toBe("");
  });
});

describe("filterComposerPullRequestMatches", () => {
  const entries = [
    {
      host: "github.com",
      number: 7,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: "2026-09-01T12:00:00.000Z",
    },
    {
      host: "github.com",
      number: 8987,
      projectId: "project-1",
      repository: "T3Tools/T3Code",
      updatedAt: "2026-09-03T12:00:00.000Z",
    },
    {
      host: "github.com",
      number: 27,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: "2026-09-02T12:00:00.000Z",
    },
    {
      host: "github.com",
      number: 27,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: "2026-09-01T13:00:00.000Z",
    },
    {
      host: "github.com",
      number: 70,
      projectId: "project-2",
      repository: "t3tools/other",
      updatedAt: "2026-09-04T12:00:00.000Z",
    },
  ];

  it("matches and de-duplicates number fragments within one repository, exact match first", () => {
    expect(
      filterComposerPullRequestMatches({
        keyOf: threadPullRequestKeyOf,
        entries,
        projectId: "project-1",
        repository: "t3tools/t3code",
        query: "7",
        limit: 10,
      }).map((entry) => entry.number),
    ).toEqual([7, 8987, 27]);
  });

  it("keeps an older exact match when newer substring matches would fill the limit", () => {
    const exact = {
      host: "github.com",
      number: 7,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: "2020-01-01T00:00:00.000Z",
    };
    const newerSubstringMatches = Array.from({ length: 12 }, (_unused, index) => ({
      host: "github.com",
      number: 700 + index,
      projectId: "project-1",
      repository: "t3tools/t3code",
      updatedAt: `2026-09-${String(index + 1).padStart(2, "0")}T12:00:00.000Z`,
    }));
    const matches = filterComposerPullRequestMatches({
      keyOf: threadPullRequestKeyOf,
      entries: [...newerSubstringMatches, exact],
      projectId: "project-1",
      repository: "t3tools/t3code",
      query: "7",
      limit: 10,
    });
    expect(matches[0]?.number).toBe(7);
    expect(matches).toHaveLength(10);
  });

  it("uses an empty query for a capped recent list", () => {
    expect(
      filterComposerPullRequestMatches({
        entries,
        projectId: "project-1",
        repository: "t3tools/t3code",
        query: "",
        limit: 2,
        keyOf: threadPullRequestKeyOf,
      }).map((entry) => entry.number),
    ).toEqual([8987, 27]);
  });
});

describe("replaceTextRange", () => {
  it("replaces a text range and returns new cursor", () => {
    const replaced = replaceTextRange("hello @src", 6, 10, "");
    expect(replaced).toEqual({
      text: "hello ",
      cursor: 6,
    });
  });
});

describe("expandCollapsedComposerCursor", () => {
  it("keeps cursor unchanged when no mention segment is present", () => {
    expect(expandCollapsedComposerCursor("plain text", 5)).toBe(5);
  });

  it("maps collapsed mention cursor to expanded text cursor", () => {
    const text = "what's in my @AGENTS.md fsfdas";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursorAfterMention = "what's in my @AGENTS.md ".length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("maps collapsed quoted mention cursor to expanded text cursor", () => {
    const text = 'what is in @"My File.md" please';
    const collapsedCursorAfterMention = "what is in ".length + 2;
    const expandedCursorAfterMention = 'what is in @"My File.md" '.length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("maps collapsed markdown file links to their expanded source offsets", () => {
    const text = "what's in [AGENTS.md](AGENTS.md) please";
    const collapsedCursorAfterMention = "what's in ".length + 2;
    const expandedCursorAfterMention = "what's in [AGENTS.md](AGENTS.md) ".length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterMention)).toBe(
      expandedCursorAfterMention,
    );
  });

  it("allows path trigger detection to close after selecting a mention", () => {
    const text = "what's in my @AGENTS.md ";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursor = expandCollapsedComposerCursor(text, collapsedCursorAfterMention);

    expect(detectComposerTrigger(text, expandedCursor)).toBeNull();
  });

  it.each(["$", "€", "𑿝"])("maps collapsed %s skill cursor to expanded text cursor", (prefix) => {
    const text = `run ${prefix}review-follow-up then`;
    const collapsedCursorAfterSkill = "run ".length + 2;
    const expandedCursorAfterSkill = `run ${prefix}review-follow-up `.length;

    expect(expandCollapsedComposerCursor(text, collapsedCursorAfterSkill)).toBe(
      expandedCursorAfterSkill,
    );
  });
});

describe("composerStateAtPromptEnd", () => {
  it("puts the caret at the end of a restored parked draft", () => {
    const prompt = carryDisplacedCustomAnswerIntoPrompt("first half\n", "second half");

    expect(composerStateAtPromptEnd(prompt)).toEqual({
      cursor: prompt.length,
      trigger: null,
    });
  });

  it("collapses mention chips so the next keystroke lands after the draft", () => {
    const prompt = carryDisplacedCustomAnswerIntoPrompt("", "see @AGENTS.md please");

    expect(composerStateAtPromptEnd(prompt).cursor).toBe("see ".length + 1 + " please".length);
    expect(composerStateAtPromptEnd(prompt).cursor).not.toBe(0);
    expect(composerStateAtPromptEnd(prompt).cursor).not.toBe(prompt.length);
  });

  it("keeps a trailing mention trigger when the restored draft ends with @", () => {
    const prompt = "look at @";

    expect(composerStateAtPromptEnd(prompt)).toEqual({
      cursor: prompt.length,
      trigger: { kind: "path", query: "", rangeStart: "look at ".length, rangeEnd: prompt.length },
    });
  });

  it("detects a trigger at the end of the draft after a mention chip", () => {
    const prompt = "see @AGENTS.md @src/comp";

    expect(composerStateAtPromptEnd(prompt).trigger).toEqual({
      kind: "path",
      query: "src/comp",
      rangeStart: "see @AGENTS.md ".length,
      rangeEnd: prompt.length,
    });
    expect(composerStateAtPromptEnd(prompt, true).trigger).toBeNull();
  });
});

describe("collapseExpandedComposerCursor", () => {
  it("keeps cursor unchanged when no mention segment is present", () => {
    expect(collapseExpandedComposerCursor("plain text", 5)).toBe(5);
  });

  it("maps expanded mention cursor back to collapsed cursor", () => {
    const text = "what's in my @AGENTS.md fsfdas";
    const collapsedCursorAfterMention = "what's in my ".length + 2;
    const expandedCursorAfterMention = "what's in my @AGENTS.md ".length;

    expect(collapseExpandedComposerCursor(text, expandedCursorAfterMention)).toBe(
      collapsedCursorAfterMention,
    );
  });

  it("maps expanded quoted mention cursor back to collapsed cursor", () => {
    const text = 'what is in @"My File.md" please';
    const collapsedCursorAfterMention = "what is in ".length + 2;
    const expandedCursorAfterMention = 'what is in @"My File.md" '.length;

    expect(collapseExpandedComposerCursor(text, expandedCursorAfterMention)).toBe(
      collapsedCursorAfterMention,
    );
  });

  it("maps expanded markdown file link cursors back to collapsed offsets", () => {
    const text = "what's in [AGENTS.md](AGENTS.md) please";
    const collapsedCursorAfterMention = "what's in ".length + 2;
    const expandedCursorAfterMention = "what's in [AGENTS.md](AGENTS.md) ".length;

    expect(collapseExpandedComposerCursor(text, expandedCursorAfterMention)).toBe(
      collapsedCursorAfterMention,
    );
  });

  it("keeps package-like text expanded when another mention already exists earlier", () => {
    const text = "open @AGENTS.md then @src/index.ts ";
    const expandedCursor = text.length;
    const collapsedCursor = collapseExpandedComposerCursor(text, expandedCursor);

    expect(collapsedCursor).toBe("open ".length + 1 + " then @src/index.ts ".length);
    expect(expandCollapsedComposerCursor(text, collapsedCursor)).toBe(expandedCursor);
  });

  it("collapses only genuine mentions when package-like text exists earlier", () => {
    const text = "install @scope/pkg then @README.md ";
    const expandedCursor = text.length;
    const collapsedCursor = collapseExpandedComposerCursor(text, expandedCursor);

    expect(collapsedCursor).toBe("install @scope/pkg then ".length + 1 + " ".length);
    expect(expandCollapsedComposerCursor(text, collapsedCursor)).toBe(expandedCursor);
  });

  it.each(["$", "€", "𑿝"])("maps expanded %s skill cursor back to collapsed cursor", (prefix) => {
    const text = `run ${prefix}review-follow-up then`;
    const collapsedCursorAfterSkill = "run ".length + 2;
    const expandedCursorAfterSkill = `run ${prefix}review-follow-up `.length;

    expect(collapseExpandedComposerCursor(text, expandedCursorAfterSkill)).toBe(
      collapsedCursorAfterSkill,
    );
  });
});

it("preserves the caret before trailing text after mixed-width skill chips", () => {
  const text = "𑿝ui a $review tail";
  const expanded = "𑿝ui a $review ".length;
  expect(collapseExpandedComposerCursor(text, expanded)).toBe(6);
  expect(expandCollapsedComposerCursor(text, 6)).toBe(expanded);
});

describe("clampCollapsedComposerCursor", () => {
  it("clamps to collapsed prompt length when mentions are present", () => {
    const text = "open @AGENTS.md then ";

    expect(clampCollapsedComposerCursor(text, text.length)).toBe(
      "open ".length + 1 + " then ".length,
    );
    expect(clampCollapsedComposerCursor(text, Number.POSITIVE_INFINITY)).toBe(
      "open ".length + 1 + " then ".length,
    );
  });
});

describe("assistant citation cursor offsets", () => {
  it("roundtrips every collapsed offset across citations, mentions, skills, and Unicode", () => {
    const prefix = "👋(";
    const between = "),雪";
    const after = " @AGENTS.md $review ";
    const text = `${prefix}${citationSource}${between}${citationSource}${after}${terminalReference}!`;
    const collapsedLength = `${prefix}□${between}□ □ □ □!`.length;
    const boundaries = [
      [prefix.length, prefix.length],
      [prefix.length + 1, prefix.length + citationSource.length],
      [prefix.length + 1 + between.length, prefix.length + citationSource.length + between.length],
      [
        prefix.length + 2 + between.length,
        prefix.length + citationSource.length * 2 + between.length,
      ],
      [collapsedLength, text.length],
    ] as const;

    for (const [collapsed, expanded] of boundaries) {
      expect(expandCollapsedComposerCursor(text, collapsed)).toBe(expanded);
      expect(collapseExpandedComposerCursor(text, expanded)).toBe(collapsed);
    }
    for (let cursor = 0; cursor <= collapsedLength; cursor += 1) {
      expect(
        collapseExpandedComposerCursor(text, expandCollapsedComposerCursor(text, cursor)),
      ).toBe(cursor);
    }
    expect(clampCollapsedComposerCursor(text, Number.POSITIVE_INFINITY)).toBe(collapsedLength);
  });

  it("snaps serialized offsets inside a citation to the end of its chip", () => {
    const prefix = "前👋";
    const text = `${prefix}${citationSource}.`;

    for (const offset of [1, citationSource.length - 1, citationSource.length]) {
      expect(collapseExpandedComposerCursor(text, prefix.length + offset)).toBe(prefix.length + 1);
    }
    expect(isCollapsedCursorAdjacentToInlineToken(text, prefix.length, "right")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, prefix.length + 1, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, prefix.length + 2, "left")).toBe(false);
  });

  it("deletes one collapsed citation without changing its neighbor or surrounding punctuation", () => {
    const text = `(${citationSource}),${citationSource}!`;
    const result = replaceTextRange(
      text,
      expandCollapsedComposerCursor(text, 1),
      expandCollapsedComposerCursor(text, 2),
      "",
    );

    expect(result).toEqual({ text: `(),${citationSource}!`, cursor: 1 });
    expect(collapseExpandedComposerCursor(result.text, result.text.length)).toBe("(),□!".length);
  });
});

describe("replaceTextRange trailing space consumption", () => {
  it("double space after insertion when replacement ends with space", () => {
    const text = "and then @AG summarize";
    const rangeStart = "and then ".length;
    const rangeEnd = "and then @AG".length;

    const withoutConsume = replaceTextRange(text, rangeStart, rangeEnd, "@AGENTS.md ");
    expect(withoutConsume.text).toBe("and then @AGENTS.md  summarize");

    const extendedEnd = text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd;
    const withConsume = replaceTextRange(text, rangeStart, extendedEnd, "@AGENTS.md ");
    expect(withConsume.text).toBe("and then @AGENTS.md summarize");
  });
});

describe("isCollapsedCursorAdjacentToInlineToken", () => {
  it("returns false when no mention exists", () => {
    expect(isCollapsedCursorAdjacentToInlineToken("plain text", 6, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken("plain text", 6, "right")).toBe(false);
  });

  it("keeps @query typing non-adjacent while no mention pill exists", () => {
    const text = "hello @pac";
    expect(isCollapsedCursorAdjacentToInlineToken(text, text.length, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, text.length, "right")).toBe(false);
  });

  it("detects left adjacency only when cursor is directly after a mention", () => {
    const text = "open @AGENTS.md next";
    const mentionStart = "open ".length;
    const mentionEnd = mentionStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart, "left")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd + 1, "left")).toBe(false);
  });

  it("detects right adjacency only when cursor is directly before a mention", () => {
    const text = "open @AGENTS.md next";
    const mentionStart = "open ".length;
    const mentionEnd = mentionStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart, "right")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionEnd, "right")).toBe(false);
    expect(isCollapsedCursorAdjacentToInlineToken(text, mentionStart - 1, "right")).toBe(false);
  });

  it("treats context reference pills as inline tokens for adjacency checks", () => {
    const text = `open ${terminalReference} next`;
    const tokenStart = "open ".length;
    const tokenEnd = tokenStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenEnd, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenStart, "right")).toBe(true);
  });

  it("treats skill pills as inline tokens for adjacency checks", () => {
    const text = "run $review-follow-up next";
    const tokenStart = "run ".length;
    const tokenEnd = tokenStart + 1;

    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenEnd, "left")).toBe(true);
    expect(isCollapsedCursorAdjacentToInlineToken(text, tokenStart, "right")).toBe(true);
  });
});

describe("parseStandaloneComposerSlashCommand", () => {
  it("parses standalone /plan command", () => {
    expect(parseStandaloneComposerSlashCommand(" /plan ")).toBe("plan");
  });

  it("parses standalone /default command", () => {
    expect(parseStandaloneComposerSlashCommand("/default")).toBe("default");
  });

  it("ignores slash commands with extra message text", () => {
    expect(parseStandaloneComposerSlashCommand("/plan explain this")).toBeNull();
  });
});

describe("describeStagedHandoffBanner", () => {
  const base = { displayName: "Claude Code", currentDisplayName: "Codex", paused: false };

  it("promises the switch for an ordinary draft", () => {
    expect(describeStagedHandoffBanner({ ...base, draftIsInlineDelegate: false })).toEqual({
      title: "Context handoff to Claude Code",
      description:
        "Your next message carries this chat's context and continues on the selected model.",
    });
  });

  it("does not promise a switch the delegation will not perform", () => {
    const copy = describeStagedHandoffBanner({ ...base, draftIsInlineDelegate: true });
    expect(copy.title).toBe("Handoff to Claude Code waits for your next normal message");
    expect(copy.description).toContain("without switching");
    expect(copy.title).not.toContain("Next message hands off");
  });

  it("keeps the paused copy regardless of the draft", () => {
    expect(
      describeStagedHandoffBanner({ ...base, paused: true, draftIsInlineDelegate: true }).title,
    ).toBe("Handoff to Claude Code paused: provider unavailable");
  });
});

const citationSource = serializeAssistantCitation(citation).replaceAll("+", "%20");
describe("literal editor answer cursor state", () => {
  const prefill = "- [X] done $my-skill ";

  it("keeps character positions after token-like text for inserted lines and replacements", () => {
    for (const replacement of ["\n", "\t", "edited\n  "]) {
      const next = replaceTextRange(prefill, prefill.length, prefill.length, replacement);
      const cursor = collapseExpandedComposerCursor(next.text, next.cursor, true);
      expect(next.text).toBe(prefill + replacement);
      expect(cursor).toBe(next.text.length);
      expect(expandCollapsedComposerCursor(next.text, cursor, true)).toBe(next.cursor);
      expect(clampCollapsedComposerCursor(next.text, cursor, true)).toBe(next.cursor);
    }
    const replaced = replaceTextRange(prefill, 11, 20, "$another-skill");
    const cursor = collapseExpandedComposerCursor(replaced.text, replaced.cursor, true);
    expect(replaced.text).toBe("- [X] done $another-skill ");
    expect(cursor).toBe(25);
    expect(expandCollapsedComposerCursor(replaced.text, cursor, true)).toBe(25);
  });

  it("does not open a skill or path menu when restoring an editor answer", () => {
    for (const value of ["- [X] done $my-skill", "Use @README", ""]) {
      expect(composerStateAtPromptEnd(value, true)).toEqual({
        cursor: value.length,
        trigger: null,
      });
    }
    expect(composerStateAtPromptEnd("Use $my").trigger?.kind).toBe("skill");
  });
});

describe("extendReplacementRangeForTrailingSpace", () => {
  it("swallows one existing space after the range when the replacement ends with one", () => {
    expect(extendReplacementRangeForTrailingSpace("@fi rest", 3, "@file ")).toBe(4);
    expect(extendReplacementRangeForTrailingSpace("@firest", 3, "@file ")).toBe(3);
    expect(extendReplacementRangeForTrailingSpace("@fi rest", 3, "@file")).toBe(3);
    expect(extendReplacementRangeForTrailingSpace("@fi", 3, "@file ")).toBe(3);
  });
});

describe("side chat slash commands", () => {
  it("are not offered after the start of a message", () => {
    const items = (["side", "btw", "clear", "model"] as const).map((command) => ({
      id: `slash:${command}`,
      type: "slash-command" as const,
      command,
      label: `/${command}`,
      description: "",
    }));
    expect(slashCommandItemsForPromptPosition(items, false).map((item) => item.id)).toEqual([
      "slash:model",
    ]);
  });
});

describe("isPathSuggestionCurrent", () => {
  const searchedTarget = {
    environmentId: EnvironmentId.make("local"),
    cwd: "/repo",
    query: "alpha",
  };

  it("allows a file suggestion matching the live search", () => {
    expect(
      isPathSuggestionCurrent(
        searchedTarget,
        detectComposerTrigger("@alpha", 6),
        searchedTarget.environmentId,
        searchedTarget.cwd,
      ),
    ).toBe(true);
  });

  it.each([
    ["query", { ...searchedTarget, query: "beta" }],
    ["cwd", { ...searchedTarget, cwd: "/other-repo" }],
    ["environment", { ...searchedTarget, environmentId: EnvironmentId.make("remote") }],
  ] as const)("rejects a visible file suggestion after the live %s changes", (_change, current) => {
    const prompt = `@${current.query}`;
    expect(
      isPathSuggestionCurrent(
        searchedTarget,
        detectComposerTrigger(prompt, prompt.length),
        current.environmentId,
        current.cwd,
      ),
    ).toBe(false);
  });
});

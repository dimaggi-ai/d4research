import { ThreadId } from "@d4research/contracts/baseSchemas";
import { renderToStaticMarkup } from "../../../test/renderToStaticMarkup";
import { describe, expect, it } from "vite-plus/test";
import { ComposerPendingTerminalContextChip } from "./ComposerPendingTerminalContexts";

describe("ComposerPendingTerminalContextChip", () => {
  it("renders expired terminal contexts with error styling", () => {
    const markup = renderToStaticMarkup(
      <ComposerPendingTerminalContextChip
        detailsMode="popover"
        context={{
          id: "ctx-expired",
          threadId: ThreadId.make("thread-1"),
          terminalId: "default",
          terminalLabel: "Terminal 1",
          lineStart: 2,
          lineEnd: 4,
          text: "",
          createdAt: "2026-03-17T18:42:05.449Z",
        }}
      />,
    );

    expect(markup).toContain('data-terminal-context-expired="true"');
    expect(markup).toContain('data-state="invalid"');
    expect(markup).toContain("Terminal 1 lines 2-4");
  });
});

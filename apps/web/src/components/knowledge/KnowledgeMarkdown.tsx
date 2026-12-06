import type { EnvironmentId } from "@d4research/contracts";
import { useState } from "react";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import type { MarkdownExtensions } from "~/markdown/wordsHast";

// Knowledge content must not trigger image or link requests while a reader reviews it.
const KNOWLEDGE_MARKDOWN_EXTENSIONS: MarkdownExtensions = { inert: true };

export function KnowledgeMarkdown({
  text,
  name,
  environmentId,
}: {
  text: string;
  name: string;
  environmentId: EnvironmentId;
}) {
  const [raw, setRaw] = useState(false);
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
    const anchor = document.createElement("a");
    const basename = (name.split(/[\\/]/).at(-1) || "source").replace(
      /[<>:"|?*\u0000-\u001f]/g,
      "_",
    );
    anchor.href = url;
    anchor.download = basename.toLowerCase().endsWith(".md") ? basename : `${basename}.md`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Button
          variant={raw ? "ghost" : "secondary"}
          aria-pressed={!raw}
          onClick={() => setRaw(false)}
        >
          Rendered Markdown
        </Button>
        <Button
          variant={raw ? "secondary" : "ghost"}
          aria-pressed={raw}
          onClick={() => setRaw(true)}
        >
          Original text
        </Button>
        <Button variant="outline" onClick={download}>
          Download .md
        </Button>
      </div>
      <div className="max-h-[32rem] overflow-auto rounded border p-4">
        {raw ? (
          <pre className="text-sm whitespace-pre-wrap break-words">{text}</pre>
        ) : (
          <ChatMarkdown
            text={text}
            cwd={undefined}
            environmentId={environmentId}
            parseRawHtml={false}
            extensions={KNOWLEDGE_MARKDOWN_EXTENSIONS}
          />
        )}
      </div>
    </div>
  );
}

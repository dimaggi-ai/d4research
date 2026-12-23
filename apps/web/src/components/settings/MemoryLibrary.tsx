import type { MemoryPlace } from "@d4research/client-runtime/state/almanac-text";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";
import { useDebouncedValue } from "../../state/queries";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { MemoryMessage } from "./memory/MemoryListing";
import { ResultsPage, TopicPage } from "./memory/MemoryPages";
import { DocumentPage, NewNotePage, NotePage } from "./memory/MemoryReader";
import { MemoryTree } from "./memory/MemoryTree";

function Reader({
  environmentId,
  place,
  query,
  onOpen,
}: {
  environmentId: EnvironmentId;
  place: MemoryPlace;
  query: string;
  onOpen: (place: MemoryPlace) => void;
}) {
  const shared = { environmentId, onOpen };
  switch (place.kind) {
    case "home":
      return <TopicPage {...shared} path="" />;
    case "topic":
      return <TopicPage key={place.path} {...shared} path={place.path} />;
    case "search":
      return query ? <ResultsPage {...shared} query={query} /> : null;
    case "page":
      return <DocumentPage key={place.sourceId} {...shared} page={place} />;
    case "note":
      return <NotePage key={place.memory.id} {...shared} memory={place.memory} />;
    case "new":
      return <NewNotePage {...shared} />;
  }
}

/** Saved memory as a wiki: a page tree beside the open page, which is all a phone shows. */
export function MemoryLibrary({
  environmentId,
  almanacEnabled,
}: {
  environmentId: EnvironmentId;
  almanacEnabled: boolean;
}) {
  const [input, setInput] = useState("");
  const [place, setPlace] = useState<MemoryPlace>({ kind: "home" });
  const query = useDebouncedValue(input.trim(), 300);
  const top = useRef<HTMLDivElement>(null);
  const open = (next: MemoryPlace) => {
    setPlace(next);
    if (top.current && top.current.getBoundingClientRect().top < 0) {
      top.current.scrollIntoView({ block: "start" });
    }
  };
  if (!almanacEnabled) {
    return <MemoryMessage>Set the Almanac command in the Settings tab.</MemoryMessage>;
  }
  return (
    <div ref={top} className="scroll-mt-4 space-y-4">
      <div className="flex gap-2">
        <Input
          type="search"
          aria-label="Search memory"
          placeholder="Search pages and notes"
          className="flex-1"
          value={input}
          maxLength={500}
          onChange={(event) => {
            setInput(event.target.value);
            setPlace({ kind: event.target.value.trim() ? "search" : "home" });
          }}
        />
        <Button variant="outline" onClick={() => open({ kind: "new" })}>
          <PlusIcon />
          New note
        </Button>
      </div>
      <div className="grid gap-6 md:grid-cols-[15rem_minmax(0,1fr)] lg:grid-cols-[17rem_minmax(0,1fr)]">
        <aside className="hidden min-w-0 self-start md:sticky md:top-4 md:block md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto">
          <MemoryTree environmentId={environmentId} place={place} onOpen={open} />
        </aside>
        <div className="min-w-0 space-y-3 md:border-l md:pl-6">
          {input.trim() && place.kind !== "search" && (
            <Button variant="ghost" size="sm" onClick={() => open({ kind: "search" })}>
              <ArrowLeftIcon />
              Back to results
            </Button>
          )}
          <Reader environmentId={environmentId} place={place} query={query} onOpen={open} />
        </div>
      </div>
    </div>
  );
}

import type { AlmanacCategory } from "@d4research/contracts/almanac";
import { splitNote, topicName } from "@d4research/client-runtime/state/almanac-text";
import { ChevronRightIcon, FileTextIcon, HomeIcon, StickyNoteIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { MemoryListing } from "./MemoryListing";
import { isInside, topicOf, type MemoryViewProps } from "./memoryPlace";

/** A title the narrow tree may cut, in full on hover. */
function TreeTitle({ title, className }: { title: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className={cn("min-w-0 truncate", className)}>{title}</span>} />
      <TooltipPopup side="right">{title}</TooltipPopup>
    </Tooltip>
  );
}

function Leaf({
  icon,
  title,
  current,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  current: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-sm hover:bg-accent [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
        current && "bg-accent font-medium",
      )}
      onClick={onClick}
    >
      {icon}
      <TreeTitle title={title} />
    </button>
  );
}

function Topic({ category, ...view }: MemoryViewProps & { category: AlmanacCategory }) {
  const { path, items } = category;
  const { place, onOpen } = view;
  const [chosen, setChosen] = useState<boolean | null>(null);
  const expanded = chosen ?? isInside(topicOf(place), path);
  const current = place.kind === "topic" && place.path === path;
  const name = topicName(path);
  return (
    <li>
      <div className={cn("flex items-center rounded-md hover:bg-accent", current && "bg-accent")}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${name}`}
          className="flex size-7 shrink-0 items-center justify-center text-muted-foreground"
          onClick={() => setChosen(!expanded)}
        >
          <ChevronRightIcon
            className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
          />
        </button>
        <button
          type="button"
          aria-current={current ? "page" : undefined}
          className="flex min-w-0 flex-1 items-baseline gap-2 py-1 pr-2 text-left text-sm"
          onClick={() => {
            setChosen(true);
            onOpen({ kind: "topic", path });
          }}
        >
          <TreeTitle title={name} className={cn("flex-1", current && "font-medium")} />
          <span className="text-xs text-muted-foreground tabular-nums">{items}</span>
        </button>
      </div>
      {expanded && (
        <div className="ml-3.5 border-l pl-1.5">
          <Branch {...view} path={path} />
        </div>
      )}
    </li>
  );
}

function Branch({ path, ...view }: MemoryViewProps & { path: string }) {
  const { environmentId, place, onOpen } = view;
  return (
    <MemoryListing environmentId={environmentId} path={path}>
      {({ categories, passages, memories }) => (
        <>
          {categories.map((category) => (
            <Topic key={category.path} {...view} category={category} />
          ))}
          {passages.map(({ sourceId, title, date }) => (
            <li key={sourceId}>
              <Leaf
                icon={<FileTextIcon />}
                title={title}
                current={place.kind === "page" && place.sourceId === sourceId}
                onClick={() =>
                  onOpen({ kind: "page", sourceId, title, date, topic: path, section: null })
                }
              />
            </li>
          ))}
          {memories.map((memory) => (
            <li key={memory.id}>
              <Leaf
                icon={<StickyNoteIcon />}
                title={splitNote(memory.text).title}
                current={place.kind === "note" && place.memory.id === memory.id}
                onClick={() => onOpen({ kind: "note", memory })}
              />
            </li>
          ))}
        </>
      )}
    </MemoryListing>
  );
}

export function MemoryTree(view: MemoryViewProps) {
  return (
    <nav aria-label="Memory pages" className="space-y-0.5">
      <Leaf
        icon={<HomeIcon />}
        title="All topics"
        current={view.place.kind === "home"}
        onClick={() => view.onOpen({ kind: "home" })}
      />
      <Branch {...view} path="" />
    </nav>
  );
}

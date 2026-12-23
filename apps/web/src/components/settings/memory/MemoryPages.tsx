import type { AlmanacMemory } from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  dayLabel,
  pageMatches,
  plainExcerpt,
  splitNote,
  topicName,
  topicTrail,
  type MemoryPlace,
  type PageMatch,
} from "@d4research/client-runtime/state/almanac-text";
import { ChevronRightIcon, FileTextIcon, FolderIcon, StickyNoteIcon } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { almanac } from "../../../state/almanac";
import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";
import { MemoryListing, MemoryMessage } from "./MemoryListing";
import type { MemoryViewProps } from "./memoryPlace";

type Open = (place: MemoryPlace) => void;

export function PageHeader({
  topic,
  title,
  meta,
  children,
  onOpen,
}: {
  /** The topic the page is in, or null outside the topics. */
  topic: string | null;
  title: string;
  meta?: ReadonlyArray<string | null>;
  children?: ReactNode;
  onOpen: Open;
}) {
  const details = meta?.filter(Boolean).join(" · ");
  return (
    <header className="space-y-1.5">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <li>
            <button
              type="button"
              className="hover:text-foreground hover:underline"
              onClick={() => onOpen({ kind: "home" })}
            >
              All topics
            </button>
          </li>
          {topicTrail(topic ?? "").map(({ path, name }) => (
            <Fragment key={path}>
              <li aria-hidden="true">
                <ChevronRightIcon className="size-3" />
              </li>
              <li>
                <button
                  type="button"
                  className="hover:text-foreground hover:underline"
                  onClick={() => onOpen({ kind: "topic", path })}
                >
                  {name}
                </button>
              </li>
            </Fragment>
          ))}
        </ol>
      </nav>
      <h2 className="text-xl leading-snug font-semibold break-words text-balance">{title}</h2>
      {details && <p className="text-xs text-muted-foreground">{details}</p>}
      {children}
    </header>
  );
}

function Entry({
  icon,
  title,
  excerpt,
  meta,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  excerpt?: string | undefined;
  meta?: ReadonlyArray<string | null>;
  onClick: () => void;
}) {
  const details = meta?.filter(Boolean).join(" · ");
  return (
    <li>
      <button
        type="button"
        className="flex w-full gap-3 rounded-md px-2 py-2.5 text-left hover:bg-accent [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
        onClick={onClick}
      >
        {icon}
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block text-sm font-medium break-words">{title}</span>
          {excerpt && (
            <span className="line-clamp-2 text-sm break-words text-muted-foreground">
              {excerpt}
            </span>
          )}
          {details && <span className="block text-xs text-muted-foreground">{details}</span>}
        </span>
      </button>
    </li>
  );
}

function NoteEntry({
  memory,
  topic,
  onOpen,
}: {
  memory: AlmanacMemory;
  topic?: string | null;
  onOpen: Open;
}) {
  const { title, body } = splitNote(memory.text);
  return (
    <Entry
      icon={<StickyNoteIcon />}
      title={title}
      excerpt={title.endsWith("…") ? undefined : plainExcerpt(body)}
      meta={[topic ? topicName(topic) : null, dayLabel(memory.date)]}
      onClick={() => onOpen({ kind: "note", memory })}
    />
  );
}

/** A search answers with the part of a note that matched, so its title has to be read. */
function NoteMatch({
  environmentId,
  memory,
  onOpen,
}: {
  environmentId: EnvironmentId;
  memory: AlmanacMemory;
  onOpen: Open;
}) {
  const inside = memory.text.startsWith("…");
  const note = useEnvironmentQuery(
    inside ? almanac.almanacDocumentQuery(environmentId, memory.id) : null,
  );
  if (!inside) return <NoteEntry memory={memory} topic={memory.category} onOpen={onOpen} />;
  return (
    <Entry
      icon={<StickyNoteIcon />}
      title={note.data ? splitNote(note.data.content).title : "Note"}
      excerpt={plainExcerpt(memory.text)}
      meta={[memory.category ? topicName(memory.category) : null, dayLabel(memory.date)]}
      onClick={() => onOpen({ kind: "note", memory })}
    />
  );
}

function PageEntry({
  page,
  topic,
  onOpen,
}: {
  page: PageMatch;
  topic: string | null;
  onOpen: Open;
}) {
  const { sourceId, title, section, date, text } = page;
  return (
    <Entry
      icon={<FileTextIcon />}
      title={title}
      excerpt={text}
      meta={[section && `Section: ${section}`, dayLabel(date)]}
      onClick={() => onOpen({ kind: "page", sourceId, title, date, topic, section })}
    />
  );
}

/** Home is the root topic; both list what is in them. */
export function TopicPage({
  environmentId,
  path,
  onOpen,
}: Omit<MemoryViewProps, "place"> & { path: string }) {
  const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  const siblings = useEnvironmentQuery(
    path ? almanac.almanacBrowseQuery({ environmentId, path: parent, offset: 0 }) : null,
  );
  const topic = siblings.data?.categories.find((category) => category.path === path);
  return (
    <article className="space-y-4">
      {path ? (
        <PageHeader topic={parent} title={topicName(path)} onOpen={onOpen}>
          {topic?.description && (
            <p className="text-sm text-muted-foreground">{topic.description}</p>
          )}
        </PageHeader>
      ) : (
        <header className="space-y-1.5">
          <h2 className="text-xl font-semibold">All topics</h2>
          <p className="text-sm text-muted-foreground">
            What your agents have saved. They read the same topics, pages and notes.
          </p>
        </header>
      )}
      <MemoryListing environmentId={environmentId} path={path} className="divide-y">
        {({ categories, passages, memories }) => (
          <>
            {categories.map((category) => (
              <Entry
                key={category.path}
                icon={<FolderIcon />}
                title={topicName(category.path)}
                excerpt={category.description}
                meta={[`${category.items} ${category.items === 1 ? "item" : "items"}`]}
                onClick={() => onOpen({ kind: "topic", path: category.path })}
              />
            ))}
            {pageMatches(passages).map((page) => (
              <PageEntry key={page.sourceId} page={page} topic={path || null} onOpen={onOpen} />
            ))}
            {memories.map((memory) => (
              <NoteEntry key={memory.id} memory={memory} onOpen={onOpen} />
            ))}
          </>
        )}
      </MemoryListing>
    </article>
  );
}

export function ResultsPage({
  environmentId,
  query,
  onOpen,
}: Omit<MemoryViewProps, "place"> & { query: string }) {
  const search = useEnvironmentQuery(
    almanac.almanacSearchQuery({ environmentId, query, limit: 20 }),
  );
  const recall = useEnvironmentQuery(
    almanac.almanacRecallQuery({ environmentId, query, limit: 20 }),
  );
  const pages = pageMatches(search.data?.passages ?? []);
  const notes = recall.data?.memories ?? [];
  const settled = (search.data ?? search.error) !== null && (recall.data ?? recall.error) !== null;
  const failed = [search, recall].filter((query) => query.error !== null);
  const matches = (weak: boolean) => {
    const inGroup = (item: { readonly weak?: boolean }) => (item.weak ?? false) === weak;
    const [foundPages, foundNotes] = [pages.filter(inGroup), notes.filter(inGroup)];
    return foundPages.length + foundNotes.length === 0 ? null : (
      <ul className="divide-y">
        {foundPages.map((page) => (
          <PageEntry key={page.sourceId} page={page} topic={null} onOpen={onOpen} />
        ))}
        {foundNotes.map((memory) => (
          <NoteMatch
            key={memory.id}
            environmentId={environmentId}
            memory={memory}
            onOpen={onOpen}
          />
        ))}
      </ul>
    );
  };
  const good = matches(false);
  const weak = settled ? matches(true) : null;
  return (
    <article className="space-y-4">
      <h2 className="text-xl font-semibold break-words">Results for “{query}”</h2>
      {[...new Set(failed.map((query) => query.error))].map((error) => (
        <MemoryMessage key={error} alert>
          {error}
        </MemoryMessage>
      ))}
      {failed.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          disabled={failed.some((query) => query.isPending)}
          onClick={() => {
            for (const query of failed) query.refresh();
          }}
        >
          Try again
        </Button>
      )}
      {search.data?.indexingIncomplete && (
        <MemoryMessage>
          Some pages are still being indexed, so results may be missing.
        </MemoryMessage>
      )}
      {good}
      {!settled && <MemoryMessage>Searching…</MemoryMessage>}
      {settled && !good && !weak && failed.length === 0 && (
        <MemoryMessage>No matches.</MemoryMessage>
      )}
      {weak &&
        (good ? (
          <details>
            <summary className="cursor-pointer px-2 text-sm text-muted-foreground">
              Less likely matches
            </summary>
            {weak}
          </details>
        ) : (
          <section>
            <p className="px-2 text-sm text-muted-foreground">
              Nothing matches closely. These may be related.
            </p>
            {weak}
          </section>
        ))}
      {settled && (search.data?.truncated || recall.data?.truncated) && (
        <MemoryMessage>Only the closest matches are shown.</MemoryMessage>
      )}
    </article>
  );
}

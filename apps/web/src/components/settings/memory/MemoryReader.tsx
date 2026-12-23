import { useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import type { AlmanacMemory } from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import {
  dayLabel,
  splitNote,
  splitPage,
  unreadReason,
  wholeNote,
  type MemoryPlace,
} from "@d4research/client-runtime/state/almanac-text";
import { useEffect, useRef, useState } from "react";
import { almanac } from "../../../state/almanac";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../../state/query";
import { useAtomCommand } from "../../../state/use-atom-command";
import ChatMarkdown from "../../ChatMarkdown";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { MemoryMessage } from "./MemoryListing";
import { PageHeader } from "./MemoryPages";

type Open = (place: MemoryPlace) => void;

const NOTE_LIMIT = 8192;
const OUTLINE_MIN = 3;

function scrollToHeading(container: HTMLElement | null, heading: string) {
  const found = [...(container?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? [])].find(
    (element) => element.textContent?.trim() === heading,
  );
  found?.scrollIntoView({ block: "start" });
}

export function DocumentPage({
  environmentId,
  page,
  onOpen,
}: {
  environmentId: EnvironmentId;
  page: Extract<MemoryPlace, { kind: "page" }>;
  onOpen: Open;
}) {
  const body = useRef<HTMLDivElement>(null);
  const { data, error } = useEnvironmentQuery(
    almanac.almanacDocumentQuery(environmentId, page.sourceId),
  );
  const parts = data && splitPage(data.content, page.title);
  const { section } = page;
  // A heading in a later part exists only once all parts are in.
  const loaded = data?.complete ?? false;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the rendered page to the section a search matched.
  useEffect(() => {
    if (loaded && section) scrollToHeading(body.current, section);
  }, [loaded, section]);
  return (
    <article className="space-y-5">
      <PageHeader
        topic={page.topic}
        title={page.title}
        meta={["Page", dayLabel(page.date)]}
        onOpen={onOpen}
      >
        {parts?.summary && <p className="text-sm text-muted-foreground">{parts.summary}</p>}
      </PageHeader>
      {error && <MemoryMessage alert>{error}</MemoryMessage>}
      {!data && !error && <MemoryMessage>Loading…</MemoryMessage>}
      {parts && parts.outline.length >= OUTLINE_MIN && (
        <nav aria-label="On this page" className="rounded-lg border bg-muted/40 px-4 py-3 text-sm">
          <p className="mb-1 font-medium">On this page</p>
          <ul>
            {parts.outline.map(({ level, text }, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- a page can repeat a heading.
              <li key={`${index}:${text}`} className={level === 3 ? "pl-4" : undefined}>
                <button
                  type="button"
                  className="py-0.5 text-left text-muted-foreground hover:text-foreground hover:underline"
                  onClick={() => scrollToHeading(body.current, text)}
                >
                  {text}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {parts && (
        <div ref={body} className="[&_:is(h1,h2,h3,h4)]:scroll-mt-20">
          <ChatMarkdown text={parts.content} cwd={undefined} headingLevelOffset={1} />
        </div>
      )}
      {data && !data.complete && (
        <MemoryMessage>
          {error ? "The rest of this page could not be loaded." : "Loading the rest…"}
        </MemoryMessage>
      )}
    </article>
  );
}

/** Notes are plain sentences: only `code` is marked up, and `<name>` is meant literally. */
function NoteText({ text }: { text: string }) {
  if (text.includes("\n")) return <ChatMarkdown text={text} cwd={undefined} />;
  return (
    <p className="text-sm leading-relaxed break-words">
      {text.split(/`([^`]+)`/).map((part, index) =>
        index % 2 === 1 ? (
          // oxlint-disable-next-line react/no-array-index-key -- parts of one fixed text.
          <code key={index} className="rounded bg-muted px-1 py-0.5 text-xs">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </p>
  );
}

export function NotePage({
  environmentId,
  memory,
  onOpen,
}: {
  environmentId: EnvironmentId;
  memory: AlmanacMemory;
  onOpen: Open;
}) {
  const m = useMessages();
  const update = useAtomCommand(almanac.almanacUpdateCommand);
  const forget = useAtomCommand(almanac.almanacForgetCommand);
  const canUpdate = useAtomValue(almanac.almanacUpdateCommand.permissionAtom(environmentId));
  const canForget = useAtomValue(almanac.almanacForgetCommand.permissionAtom(environmentId));
  const note = useEnvironmentQuery(almanac.almanacDocumentQuery(environmentId, memory.id));
  const [draft, setDraft] = useState<string | null>(null);
  const [version, setVersion] = useState<number>();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = wholeNote(memory.text, note);
  const unread = full === null ? null : unreadReason(note);
  const { label, title, body } = splitNote(full ?? memory.text);
  const newer = memory.replacedBy ?? memory.maybeReplacedBy;
  const save = async () => {
    if (draft === null) return;
    setBusy(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        memoryId: memory.id,
        text: draft.trim(),
        ...(version === undefined ? {} : { expectedVersion: version }),
      },
    });
    setBusy(false);
    if (result._tag === "Success") setDraft(null);
    else setError(formatEnvironmentQueryError(result.cause, m));
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    const result = await forget({ environmentId, input: { memoryId: memory.id } });
    setBusy(false);
    if (result._tag === "Success") {
      onOpen(memory.category ? { kind: "topic", path: memory.category } : { kind: "home" });
    } else setError(formatEnvironmentQueryError(result.cause, m));
  };
  return (
    <article className="space-y-5">
      <PageHeader
        topic={memory.category}
        title={title || "Note"}
        meta={["Note", dayLabel(memory.date), label]}
        onOpen={onOpen}
      />
      {newer && (
        <div
          role="note"
          className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm"
        >
          <span className="flex-1">
            {memory.replacedBy
              ? "A newer note replaced this one."
              : "A newer note may replace this one."}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onOpen({
                kind: "note",
                memory: { id: newer, date: null, text: "", category: null, replacedBy: null },
              })
            }
          >
            Open the newer note
          </Button>
        </div>
      )}
      {draft === null ? (
        <NoteText text={body} />
      ) : (
        <Textarea
          aria-label="Note text"
          value={draft}
          rows={12}
          maxLength={NOTE_LIMIT}
          onChange={(event) => setDraft(event.target.value)}
        />
      )}
      {unread && <MemoryMessage alert>This note could not be read. {unread}</MemoryMessage>}
      {full === null &&
        (note.error ? (
          <MemoryMessage alert>
            Only part of this note could be loaded, so it cannot be edited. {note.error}
          </MemoryMessage>
        ) : (
          <MemoryMessage>Loading the whole note…</MemoryMessage>
        ))}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        {draft !== null ? (
          <>
            <Button size="sm" disabled={busy || !draft.trim()} onClick={() => void save()}>
              Save
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </>
        ) : confirming ? (
          <>
            <span className="text-sm">Delete this note?</span>
            <Button variant="destructive" size="sm" disabled={busy} onClick={() => void remove()}>
              Delete
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
              Keep
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canUpdate || busy || full === null || unread !== null}
              onClick={() => {
                setDraft(full);
                setError(null);
                setVersion(note.data?.version);
              }}
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!canForget || busy}
              onClick={() => setConfirming(true)}
            >
              Delete
            </Button>
          </>
        )}
      </div>
      {error && <MemoryMessage alert>{error}</MemoryMessage>}
    </article>
  );
}

export function NewNotePage({
  environmentId,
  onOpen,
}: {
  environmentId: EnvironmentId;
  onOpen: Open;
}) {
  const m = useMessages();
  const remember = useAtomCommand(almanac.almanacRememberCommand);
  const canWrite = useAtomValue(almanac.almanacRememberCommand.permissionAtom(environmentId));
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ alert: boolean; text: string } | null>(null);
  const save = async () => {
    setBusy(true);
    setStatus(null);
    const result = await remember({ environmentId, input: { text: text.trim() } });
    setBusy(false);
    if (result._tag === "Success") {
      setText("");
      setStatus({
        alert: false,
        text: result.value.result.startsWith("duplicate")
          ? "This note was saved before."
          : "Note saved.",
      });
    } else setStatus({ alert: true, text: formatEnvironmentQueryError(result.cause, m) });
  };
  return (
    <article className="space-y-4">
      <PageHeader topic={null} title="New note" onOpen={onOpen}>
        <p className="text-sm text-muted-foreground">
          Save one fact. The first sentence becomes the title.
        </p>
      </PageHeader>
      <Textarea
        aria-label="Note text"
        value={text}
        rows={8}
        maxLength={NOTE_LIMIT}
        disabled={!canWrite || busy}
        onChange={(event) => setText(event.target.value)}
      />
      <Button disabled={!canWrite || busy || !text.trim()} onClick={() => void save()}>
        Save note
      </Button>
      {status && <MemoryMessage alert={status.alert}>{status.text}</MemoryMessage>}
    </article>
  );
}

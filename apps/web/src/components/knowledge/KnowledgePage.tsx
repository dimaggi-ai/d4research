import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useContext, useState } from "react";
import { randomUUID } from "../../lib/utils";
import {
  useConnectedEnvironmentIds,
  useEnvironment,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { stormGate } from "../../state/storm-gate";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMessages } from "gt-react";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { KnowledgeInbox } from "./KnowledgeInbox";
import { KnowledgeMarkdown } from "./KnowledgeMarkdown";

export function KnowledgePage() {
  const ids = useConnectedEnvironmentIds();
  const primary = usePrimaryEnvironmentId();
  const [selected, setSelected] = useState<EnvironmentId | null>(null);
  const environmentId =
    selected && ids.includes(selected)
      ? selected
      : primary && ids.includes(primary)
        ? primary
        : ids[0];
  return (
    <div className="h-full overflow-auto">
      <WorkspacePageContainer width="expanded">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold">Knowledge</h1>
            <p className="text-sm text-muted-foreground">
              Storm Gate sources, exact facts, and proposals.
            </p>
          </div>
          <Select
            value={environmentId ?? null}
            onValueChange={(value) => {
              const id = ids.find((candidate) => candidate === value);
              if (id) setSelected(id);
            }}
          >
            <SelectTrigger aria-label="Knowledge environment">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              {ids.map((id) => (
                <EnvironmentOption key={id} id={id} />
              ))}
            </SelectPopup>
          </Select>
        </header>
        {environmentId ? (
          <KnowledgeEnvironment key={environmentId} environmentId={environmentId} />
        ) : (
          <p>Connect an environment to open Knowledge.</p>
        )}
      </WorkspacePageContainer>
    </div>
  );
}
function EnvironmentOption({ id }: { id: EnvironmentId }) {
  const environment = useEnvironment(id);
  return <SelectItem value={id}>{environment?.label ?? id}</SelectItem>;
}
function KnowledgeEnvironment({ environmentId }: { environmentId: EnvironmentId }) {
  const registry = useContext(RegistryContext);
  const status = useEnvironmentQuery(stormGate.status({ environmentId, input: {} }));
  const [tab, setTab] = useState<"sources" | "search" | "facts" | "inbox">("sources");
  return (
    <>
      <div className="flex flex-wrap items-center gap-2" aria-label="Knowledge sections">
        {(["sources", "search", "facts", "inbox"] as const).map((item) => (
          <Button
            key={item}
            variant={tab === item ? "secondary" : "ghost"}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
          >
            {item === "inbox" ? "Proposal inbox" : item.charAt(0).toUpperCase() + item.slice(1)}
          </Button>
        ))}
        <Button variant="outline" onClick={() => stormGate.refresh(environmentId, registry)}>
          Refresh
        </Button>
      </div>
      {status.error && <p role="alert">{status.error}</p>}
      {status.isPending && !status.data && <p role="status">Checking Storm Gate…</p>}
      {status.data && (
        <p className="text-sm text-muted-foreground">
          {status.data.enabled
            ? status.data.running
              ? `Running · ${status.data.namespace}`
              : `Configured · ${status.data.namespace}`
            : "Enable Storm Gate in Settings → Second brain."}
          {status.data.detail ? ` ${status.data.detail}` : ""}
        </p>
      )}
      {status.data?.enabled && (
        <>
          {tab === "sources" && <Sources environmentId={environmentId} />}
          {tab === "search" && <Search environmentId={environmentId} />}
          {tab === "facts" && <Facts environmentId={environmentId} />}
          {tab === "inbox" && <KnowledgeInbox environmentId={environmentId} />}
        </>
      )}
    </>
  );
}
export function CursorControls({
  history,
  next,
  onChange,
}: {
  history: readonly (string | undefined)[];
  next: string | null | undefined;
  onChange: (history: (string | undefined)[]) => void;
}) {
  return (
    <div className="flex gap-2">
      <Button
        variant="outline"
        disabled={history.length === 1}
        onClick={() => onChange(history.slice(0, -1))}
      >
        Previous
      </Button>
      <Button
        variant="outline"
        disabled={!next}
        onClick={() => {
          if (next) onChange([...history, next]);
        }}
      >
        Next
      </Button>
    </div>
  );
}
function Sources({ environmentId }: { environmentId: EnvironmentId }) {
  const [history, setHistory] = useState<(string | undefined)[]>([undefined]);
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const canWrite = useAtomValue(stormGate.save.permissionAtom(environmentId));
  const sources = useEnvironmentQuery(
    stormGate.sources({
      environmentId,
      input: { limit: 20, ...(history.at(-1) ? { after: history.at(-1)! } : {}) },
    }),
  );
  return (
    <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2fr)]">
      <section className="min-w-0 space-y-4" aria-label="Sources">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium">Sources</h2>
          <Button
            disabled={!canWrite}
            onClick={() => {
              setCreating(true);
              setSelected(null);
            }}
          >
            Create source
          </Button>
        </div>
        {!canWrite && (
          <p className="text-sm text-muted-foreground">
            Read only. Writing requires settings:write permission.
          </p>
        )}
        {sources.error && <p role="alert">{sources.error}</p>}
        {sources.isPending && <p role="status">Loading sources…</p>}
        {sources.data?.items.length === 0 && <p>No sources in this namespace.</p>}
        <ul className="divide-y">
          {sources.data?.items.map((source) => (
            <li key={source.id} className="min-w-0 py-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setSelected(source.id);
                  setCreating(false);
                }}
              >
                <span className="truncate">{source.uri}</span>
              </Button>
              <p className="break-all text-xs text-muted-foreground">
                Revision {source.current_revision}
              </p>
            </li>
          ))}
        </ul>
        <CursorControls history={history} next={sources.data?.next_cursor} onChange={setHistory} />
      </section>
      <section className="min-w-0 space-y-4" aria-label="Source content">
        {creating ? (
          <SourceEditor
            key="create"
            environmentId={environmentId}
            onSaved={(id) => {
              setSelected(id);
              setCreating(false);
            }}
          />
        ) : selected ? (
          <SourceDetail key={selected} environmentId={environmentId} sourceId={selected} />
        ) : (
          <p className="text-muted-foreground">
            Select a source to read its original text and revisions.
          </p>
        )}
      </section>
    </div>
  );
}
export function SourceDetail({
  environmentId,
  sourceId,
  initialRevision,
}: {
  environmentId: EnvironmentId;
  sourceId: string;
  initialRevision?: string;
}) {
  const [revisionId, setRevisionId] = useState(initialRevision);
  const [history, setHistory] = useState<(string | undefined)[]>([undefined]);
  const [editing, setEditing] = useState(false);
  const detail = useEnvironmentQuery(
    stormGate.source({ environmentId, input: { sourceId, ...(revisionId ? { revisionId } : {}) } }),
  );
  const revisions = useEnvironmentQuery(
    stormGate.revisions({
      environmentId,
      input: { sourceId, limit: 20, ...(history.at(-1) ? { after: history.at(-1)! } : {}) },
    }),
  );
  const canWrite = useAtomValue(stormGate.save.permissionAtom(environmentId));
  return (
    <article className="min-w-0 space-y-4">
      {detail.error && <p role="alert">{detail.error}</p>}
      {detail.isPending && <p role="status">Loading source…</p>}
      {detail.data && (
        <>
          <h2 className="break-all font-medium">{detail.data.source.uri}</h2>
          <p className="break-all text-xs text-muted-foreground">
            Revision {detail.data.revision.revision_id} · {detail.data.revision.created_at}
          </p>
          {editing ? (
            <SourceEditor
              environmentId={environmentId}
              source={{
                id: sourceId,
                revision: detail.data.revision.revision_id,
                content: detail.data.revision.content ?? "",
              }}
              onSaved={() => {
                setEditing(false);
                setRevisionId(undefined);
                detail.refresh();
              }}
            />
          ) : (
            <>
              {detail.data.revision.content === undefined ? (
                <p>Original text was not returned.</p>
              ) : (
                <KnowledgeMarkdown
                  text={detail.data.revision.content}
                  name={detail.data.source.uri}
                  environmentId={environmentId}
                />
              )}
              <Button
                variant="outline"
                disabled={
                  !canWrite ||
                  detail.data.revision.content === undefined ||
                  detail.data.revision.revision_id !== detail.data.source.current_revision
                }
                onClick={() => setEditing(true)}
              >
                Edit current revision
              </Button>
            </>
          )}
        </>
      )}
      <h3 className="font-medium">Revision history</h3>
      {revisions.error && <p role="alert">{revisions.error}</p>}
      <div className="flex flex-wrap gap-2">
        {revisions.data?.items.map((revision) => (
          <Button
            key={revision.revision_id}
            variant="outline"
            disabled={editing}
            onClick={() => setRevisionId(revision.revision_id)}
          >
            {revision.created_at} · {revision.revision_id}
          </Button>
        ))}
      </div>
      <CursorControls history={history} next={revisions.data?.next_cursor} onChange={setHistory} />
    </article>
  );
}
function SourceEditor({
  environmentId,
  source,
  onSaved,
}: {
  environmentId: EnvironmentId;
  source?: { id: string; revision: string; content: string };
  onSaved: (id: string) => void;
}) {
  const save = useAtomCommand(stormGate.save);
  const canWrite = useAtomValue(stormGate.save.permissionAtom(environmentId));
  const [baseSource] = useState(source);
  const m = useMessages();
  const [uri, setUri] = useState("");
  const [content, setContent] = useState(baseSource?.content ?? "");
  const [key, setKey] = useState(() => randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await save({
        environmentId,
        input: baseSource
          ? {
              kind: "edit",
              sourceId: baseSource.id,
              expectedRevision: baseSource.revision,
              content,
              idempotencyKey: key,
            }
          : { kind: "create", uri: uri.trim(), content, idempotencyKey: key },
      });
      if (result._tag === "Failure")
        setError(
          `${formatEnvironmentQueryError(result.cause, m)} Your draft is retained. If the source changed, copy your draft and reload its current revision before saving again.`,
        );
      else onSaved(result.value.source_id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };
  return (
    <div className="space-y-3">
      {!source && (
        <Input
          aria-label="Source URI"
          placeholder="Source URI"
          maxLength={4096}
          value={uri}
          disabled={busy || !canWrite}
          onChange={(event) => {
            setUri(event.target.value);
            setKey(randomUUID());
          }}
        />
      )}
      <Textarea
        aria-label="Source original text"
        rows={18}
        maxLength={2000000}
        value={content}
        disabled={busy || !canWrite}
        onChange={(event) => {
          setContent(event.target.value);
          setKey(randomUUID());
        }}
      />
      <Button
        disabled={!canWrite || busy || (!source && !uri.trim())}
        onClick={() => void submit()}
      >
        {busy ? "Saving…" : "Save source"}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function Search({ environmentId }: { environmentId: EnvironmentId }) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<"hybrid" | "structural">("hybrid");
  const [submitted, setSubmitted] = useState<{
    query: string;
    mode: "hybrid" | "structural";
  } | null>(null);
  const [selected, setSelected] = useState<{ sourceId: string; revisionId: string } | null>(null);
  const results = useEnvironmentQuery(
    submitted ? stormGate.search({ environmentId, input: { ...submitted, topK: 10 } }) : null,
  );
  return (
    <section className="min-w-0 space-y-4">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (query.trim()) {
            setSubmitted({ query: query.trim(), mode });
            setSelected(null);
          }
        }}
      >
        <div className="min-w-48 flex-1">
          <Input
            aria-label="Search knowledge"
            placeholder="Search original source text"
            maxLength={2000}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Select
          value={mode}
          onValueChange={(value) => {
            if (value === "hybrid" || value === "structural") setMode(value);
          }}
        >
          <SelectTrigger aria-label="Search mode">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="hybrid">Hybrid</SelectItem>
            <SelectItem value="structural">Structural</SelectItem>
          </SelectPopup>
        </Select>
        <Button type="submit" disabled={!query.trim()}>
          Search
        </Button>
      </form>
      {results.isPending && <p role="status">Searching…</p>}
      {results.error && <p role="alert">{results.error}</p>}
      {results.data && (
        <>
          <p className="text-sm text-muted-foreground">
            {results.data.results.length} results · {results.data.mode} · {results.data.elapsed_ms}{" "}
            ms · {results.data.indexing.indexed_chunks}/{results.data.indexing.total_chunks} chunks
            indexed{results.data.indexing.complete ? "" : " · indexing incomplete"}
          </p>
          {results.data.results.length === 0 && <p>No matching source text.</p>}
          <ul className="divide-y">
            {results.data.results.map((result) => (
              <li
                key={`${result.source_id}:${result.revision_id}:${result.start_offset}`}
                className="space-y-2 py-4"
              >
                <Button
                  variant="ghost"
                  onClick={() =>
                    setSelected({ sourceId: result.source_id, revisionId: result.revision_id })
                  }
                >
                  {result.path || result.source_id}
                </Button>
                <p className="break-all text-xs text-muted-foreground">
                  Revision {result.revision_id} · offsets {result.start_offset}–{result.end_offset}{" "}
                  · {result.answer_class}
                </p>
                <pre className="text-sm whitespace-pre-wrap break-words">{result.text}</pre>
              </li>
            ))}
          </ul>
        </>
      )}
      {selected && (
        <SourceDetail
          key={`${selected.sourceId}:${selected.revisionId}`}
          environmentId={environmentId}
          sourceId={selected.sourceId}
          initialRevision={selected.revisionId}
        />
      )}
    </section>
  );
}
function Facts({ environmentId }: { environmentId: EnvironmentId }) {
  const [entity, setEntity] = useState("");
  const [attribute, setAttribute] = useState("");
  const [validAt, setValidAt] = useState("");
  const [knownAt, setKnownAt] = useState("");
  const [input, setInput] = useState<{
    entity: string;
    attribute: string;
    validAt?: string;
    knownAt?: string;
  } | null>(null);
  const fact = useEnvironmentQuery(input ? stormGate.fact({ environmentId, input }) : null);
  return (
    <section className="space-y-4">
      <h2 className="font-medium">Exact fact lookup</h2>
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          setInput({
            entity: entity.trim(),
            attribute: attribute.trim(),
            ...(validAt.trim() ? { validAt: validAt.trim() } : {}),
            ...(knownAt.trim() ? { knownAt: knownAt.trim() } : {}),
          });
        }}
      >
        <Input
          aria-label="Fact entity"
          placeholder="Entity"
          maxLength={4096}
          value={entity}
          onChange={(event) => setEntity(event.target.value)}
        />
        <Input
          aria-label="Fact attribute"
          placeholder="Attribute"
          maxLength={4096}
          value={attribute}
          onChange={(event) => setAttribute(event.target.value)}
        />
        <Input
          aria-label="Valid at (optional)"
          placeholder="Valid at (optional timestamp)"
          maxLength={4096}
          value={validAt}
          onChange={(event) => setValidAt(event.target.value)}
        />
        <Input
          aria-label="Known at (optional)"
          placeholder="Known at (optional timestamp)"
          maxLength={4096}
          value={knownAt}
          onChange={(event) => setKnownAt(event.target.value)}
        />
        <div>
          <Button type="submit" disabled={!entity.trim() || !attribute.trim()}>
            Look up fact
          </Button>
        </div>
      </form>
      {fact.isPending && <p role="status">Looking up fact…</p>}
      {fact.error && <p role="alert">{fact.error}</p>}
      {fact.data && (
        <>
          <pre className="overflow-auto rounded border p-4 text-sm whitespace-pre-wrap">
            {JSON.stringify(fact.data.value, null, 2)}
          </pre>
          <p className="text-sm">
            Version {fact.data.version} · valid from {fact.data.valid_from} · recorded{" "}
            {fact.data.recorded_at} · {fact.data.answer_class}
          </p>
          <p className="text-sm">Human acceptance: {fact.data.evidence.note}</p>
        </>
      )}
    </section>
  );
}

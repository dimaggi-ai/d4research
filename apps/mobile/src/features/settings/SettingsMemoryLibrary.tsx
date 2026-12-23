import { useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  dayLabel,
  pageMatches,
  plainExcerpt,
  splitNote,
  splitPage,
  topicName,
  unreadReason,
  wholeNote,
  type MemoryPlace,
  type PageMatch,
} from "@d4research/client-runtime/state/almanac-text";
import type { AlmanacMemory } from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { useHardwareBack } from "../../lib/backHandler";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { almanac } from "../../state/almanac";
import { useDebouncedValue } from "../../state/queries";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { SettingsActionRow } from "./components/SettingsActionRow";
import { SettingsSection } from "./components/SettingsSection";

type ViewProps = {
  readonly environmentId: EnvironmentId;
  readonly onOpen: (place: MemoryPlace) => void;
};

const EXCERPT = 120;

const joined = (parts: ReadonlyArray<string | null>) => parts.filter(Boolean).join(" · ");

const excerpt = (text: string) =>
  text.length > EXCERPT ? `${text.slice(0, EXCERPT).replace(/\s+\S*$/, "")}…` : text;

function Message({ children, alert = false }: { children: string; alert?: boolean }) {
  return (
    <Text textRole="footnote" className="p-4" {...(alert ? { accessibilityRole: "alert" } : {})}>
      {children}
    </Text>
  );
}

function Header({ meta, title, summary }: { meta: string; title: string; summary?: string }) {
  return (
    <View className="gap-1 px-2">
      <Text textRole="footnote" className="text-foreground-muted">
        {meta}
      </Text>
      <Text textRole="title" accessibilityRole="header" selectable>
        {title}
      </Text>
      {summary ? <Text className="text-foreground-muted">{summary}</Text> : null}
    </View>
  );
}

function Markdown({ text }: { text: string }) {
  const { nativeTextStyle } = useMarkdownPreviewStyles();
  return (
    <SelectableMarkdownText
      markdown={text}
      textStyle={nativeTextStyle}
      onLinkPress={(href) => void tryOpenWebLink(href, "markdown-link")}
    />
  );
}

function PageRow({
  page,
  topic,
  onOpen,
}: {
  page: PageMatch;
  topic: string | null;
  onOpen: ViewProps["onOpen"];
}) {
  const { sourceId, title, section, date, text } = page;
  return (
    <SettingsActionRow
      icon="doc.text"
      label={title}
      description={joined([dayLabel(date), excerpt(text)])}
      onPress={() => onOpen({ kind: "page", sourceId, title, date, topic, section })}
    />
  );
}

function NoteRow({
  environmentId,
  memory,
  topic,
  onOpen,
}: ViewProps & { memory: AlmanacMemory; topic: string | null }) {
  // A search answers with the part of a note that matched, so its title has to be read.
  const inside = memory.text.startsWith("…");
  const note = useEnvironmentQuery(
    inside ? almanac.almanacDocumentQuery(environmentId, memory.id) : null,
  );
  const { title, body } = splitNote(note.data?.content ?? memory.text);
  return (
    <SettingsActionRow
      icon="doc"
      label={inside && !note.data ? "Note" : title}
      description={joined([
        topic && topicName(topic),
        dayLabel(memory.date),
        inside
          ? excerpt(plainExcerpt(memory.text))
          : title.endsWith("…")
            ? null
            : excerpt(plainExcerpt(body)),
      ])}
      onPress={() => onOpen({ kind: "note", memory })}
    />
  );
}

/** One topic's contents. The provider sends them in parts, which add up here. */
function TopicRows({
  environmentId,
  path,
  offset = 0,
  onOpen,
}: ViewProps & { path: string; offset?: number }) {
  const [more, setMore] = useState(false);
  const browse = useEnvironmentQuery(almanac.almanacBrowseQuery({ environmentId, path, offset }));
  const { data } = browse;
  if (!data) return <Message alert={browse.error !== null}>{browse.error ?? "Loading…"}</Message>;
  // Every part repeats the topics.
  const topics = offset === 0 ? data.categories : [];
  const next = data.nextOffset;
  if (offset === 0 && topics.length + data.passages.length + data.memories.length === 0) {
    return <Message>Nothing is stored here yet.</Message>;
  }
  return (
    <>
      {topics.map((topic) => (
        <SettingsActionRow
          key={topic.path}
          icon="folder"
          label={topicName(topic.path)}
          {...(topic.description ? { description: topic.description } : {})}
          detail={String(topic.items)}
          onPress={() => onOpen({ kind: "topic", path: topic.path })}
        />
      ))}
      {pageMatches(data.passages).map((page) => (
        <PageRow key={page.sourceId} page={page} topic={path || null} onOpen={onOpen} />
      ))}
      {data.memories.map((memory) => (
        <NoteRow
          key={memory.id}
          environmentId={environmentId}
          memory={memory}
          topic={null}
          onOpen={onOpen}
        />
      ))}
      {next === null ? null : more ? (
        <TopicRows environmentId={environmentId} path={path} offset={next} onOpen={onOpen} />
      ) : (
        <SettingsActionRow
          label={data.total === null ? "Show more" : `Show ${data.total - next} more`}
          onPress={() => setMore(true)}
        />
      )}
    </>
  );
}

function TopicPage({ path, ...view }: ViewProps & { path: string }) {
  const parent = path.slice(0, Math.max(0, path.lastIndexOf("/")));
  const siblings = useEnvironmentQuery(
    path
      ? almanac.almanacBrowseQuery({ environmentId: view.environmentId, path: parent, offset: 0 })
      : null,
  );
  const summary = siblings.data?.categories.find((topic) => topic.path === path)?.description;
  return (
    <>
      {path ? (
        <Header
          meta={topicName(parent) || "All topics"}
          title={topicName(path)}
          {...(summary ? { summary } : {})}
        />
      ) : null}
      <SettingsSection {...(path ? {} : { title: "All topics" })}>
        <TopicRows {...view} path={path} />
      </SettingsSection>
    </>
  );
}

function ResultsPage({ query, ...view }: ViewProps & { query: string }) {
  const { environmentId, onOpen } = view;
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
  const errors = new Set([search.error, recall.error].filter((error) => error !== null));
  const matches = (weak: boolean) => {
    const inGroup = (item: { readonly weak?: boolean }) => (item.weak ?? false) === weak;
    const [foundPages, foundNotes] = [pages.filter(inGroup), notes.filter(inGroup)];
    return foundPages.length + foundNotes.length === 0 ? null : (
      <>
        {foundPages.map((page) => (
          <PageRow key={page.sourceId} page={page} topic={null} onOpen={onOpen} />
        ))}
        {foundNotes.map((memory) => (
          <NoteRow key={memory.id} {...view} memory={memory} topic={memory.category} />
        ))}
      </>
    );
  };
  const good = matches(false);
  const weak = settled ? matches(true) : null;
  return (
    <>
      {[...errors].map((error) => (
        <Message key={error} alert>
          {error}
        </Message>
      ))}
      {failed.length > 0 ? (
        <SettingsSection>
          <SettingsActionRow
            label="Try again"
            disabled={failed.some((query) => query.isPending)}
            onPress={() => {
              for (const query of failed) query.refresh();
            }}
          />
        </SettingsSection>
      ) : null}
      {search.data?.indexingIncomplete ? (
        <Message>Some pages are still being indexed, so results may be missing.</Message>
      ) : null}
      {good ? <SettingsSection title={`Results for “${query}”`}>{good}</SettingsSection> : null}
      {settled ? null : <Message>Searching…</Message>}
      {settled && !good && !weak && failed.length === 0 ? <Message>No matches.</Message> : null}
      {weak ? (
        <SettingsSection
          title={good ? "Less likely matches" : "Nothing matches closely. These may be related."}
        >
          {weak}
        </SettingsSection>
      ) : null}
      {settled && (search.data?.truncated || recall.data?.truncated) ? (
        <Message>Only the closest matches are shown.</Message>
      ) : null}
    </>
  );
}

function DocumentPage({
  environmentId,
  page,
}: {
  environmentId: EnvironmentId;
  page: Extract<MemoryPlace, { kind: "page" }>;
}) {
  const { data, error } = useEnvironmentQuery(
    almanac.almanacDocumentQuery(environmentId, page.sourceId),
  );
  const parts = data && splitPage(data.content, page.title);
  return (
    <>
      <Header
        meta={joined([page.topic && topicName(page.topic), "Page", dayLabel(page.date)])}
        title={page.title}
        {...(parts?.summary ? { summary: parts.summary } : {})}
      />
      {error ? <Message alert>{error}</Message> : null}
      {parts ? (
        <View className="px-2">
          <Markdown text={parts.content} />
        </View>
      ) : null}
      {data?.complete ? null : data && error ? (
        <Message>The rest of this page could not be loaded.</Message>
      ) : error ? null : (
        <Message>Loading…</Message>
      )}
    </>
  );
}

function NotePage({
  environmentId,
  memory,
  onOpen,
  onDeleted,
}: ViewProps & { memory: AlmanacMemory; onDeleted: () => void }) {
  const m = useMessages();
  const update = useAtomCommand(almanac.almanacUpdateCommand);
  const forget = useAtomCommand(almanac.almanacForgetCommand);
  const canUpdate = useAtomValue(almanac.almanacUpdateCommand.permissionAtom(environmentId));
  const canForget = useAtomValue(almanac.almanacForgetCommand.permissionAtom(environmentId));
  const note = useEnvironmentQuery(almanac.almanacDocumentQuery(environmentId, memory.id));
  const [draft, setDraft] = useState<string | null>(null);
  const [version, setVersion] = useState<number>();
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
    if (result._tag === "Success") onDeleted();
    else setError(formatEnvironmentQueryError(result.cause, m));
  };
  return (
    <>
      <Header
        meta={joined([
          memory.category && topicName(memory.category),
          "Note",
          dayLabel(memory.date),
          label,
        ])}
        title={title || "Note"}
      />
      {newer ? (
        <SettingsSection>
          <SettingsActionRow
            label="Open the newer note"
            description={
              memory.replacedBy
                ? "A newer note replaced this one."
                : "A newer note may replace this one."
            }
            onPress={() =>
              onOpen({
                kind: "note",
                memory: { id: newer, date: null, text: "", category: null, replacedBy: null },
              })
            }
          />
        </SettingsSection>
      ) : null}
      {draft !== null ? (
        <AppTextInput
          accessibilityLabel="Note text"
          multiline
          value={draft}
          maxLength={8192}
          onChangeText={setDraft}
        />
      ) : body ? (
        <View className="px-2">
          {/* A note on one line is plain text, where `<name>` is meant literally. */}
          {body.includes("\n") ? <Markdown text={body} /> : <Text selectable>{body}</Text>}
        </View>
      ) : null}
      {unread ? <Message alert>{`This note could not be read. ${unread}`}</Message> : null}
      {full !== null ? null : note.error ? (
        <Message alert>
          {`Only part of this note could be loaded, so it cannot be edited. ${note.error}`}
        </Message>
      ) : (
        <Message>Loading the whole note…</Message>
      )}
      {error ? <Message alert>{error}</Message> : null}
      <SettingsSection>
        {draft === null ? (
          <>
            <SettingsActionRow
              label="Edit"
              disabled={!canUpdate || busy || full === null || unread !== null}
              onPress={() => {
                setDraft(full);
                setError(null);
                setVersion(note.data?.version);
              }}
            />
            <SettingsActionRow
              label="Delete"
              tone="danger"
              disabled={!canForget || busy}
              onPress={() =>
                Dialog.confirm({
                  title: "Delete this note?",
                  confirmText: "Delete",
                  cancelText: "Keep",
                  destructive: true,
                  onConfirm: () => void remove(),
                })
              }
            />
          </>
        ) : (
          <>
            <SettingsActionRow
              label="Save"
              disabled={busy || !draft.trim()}
              onPress={() => void save()}
            />
            <SettingsActionRow
              label="Cancel"
              disabled={busy}
              onPress={() => {
                setDraft(null);
                setError(null);
              }}
            />
          </>
        )}
      </SettingsSection>
    </>
  );
}

/** Saved memory as a wiki: topics hold pages and notes, and each opens on its own. */
export function SettingsMemoryLibrary({
  environmentId,
  almanacEnabled,
}: {
  environmentId: EnvironmentId;
  almanacEnabled: boolean;
}) {
  const [input, setInput] = useState("");
  const query = useDebouncedValue(input.trim(), 300);
  // What was opened, in order, so Back returns to the topic or the results it was opened from.
  const [opened, setOpened] = useState<ReadonlyArray<MemoryPlace>>([]);
  const place = opened.at(-1);
  const back = () => setOpened((places) => places.slice(0, -1));
  useHardwareBack(opened.length > 0, () => {
    back();
    return true;
  });
  if (!almanacEnabled) return <Text>Set the Almanac command in the Settings view.</Text>;
  const view = {
    environmentId,
    onOpen: (next: MemoryPlace) => setOpened((places) => [...places, next]),
  };
  return (
    <View className="gap-6">
      <AppTextInput
        accessibilityLabel="Search memory"
        placeholder="Search pages and notes"
        value={input}
        maxLength={500}
        onChangeText={(text) => {
          setInput(text);
          setOpened([]);
        }}
      />
      {place ? (
        <SettingsSection>
          <SettingsActionRow icon="chevron.left" label="Back" onPress={back} />
        </SettingsSection>
      ) : null}
      {place?.kind === "topic" ? (
        <TopicPage key={place.path} {...view} path={place.path} />
      ) : place?.kind === "page" ? (
        <DocumentPage key={place.sourceId} environmentId={environmentId} page={place} />
      ) : place?.kind === "note" ? (
        <NotePage key={place.memory.id} {...view} memory={place.memory} onDeleted={back} />
      ) : query && input.trim() ? (
        <ResultsPage {...view} query={query} />
      ) : (
        <TopicPage {...view} path="" />
      )}
    </View>
  );
}

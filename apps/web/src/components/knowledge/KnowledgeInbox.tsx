import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import type {
  StormGateMemoryProposal,
  StormGatePageProposal,
} from "@d4research/contracts/stormGate";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { randomUUID } from "../../lib/utils";
import { stormGate } from "../../state/storm-gate";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMessages } from "gt-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { CursorControls, SourceDetail } from "./KnowledgePage";
import { KnowledgeMarkdown } from "./KnowledgeMarkdown";

const decodeJson = Schema.decodeUnknownSync(Schema.Json);

export function KnowledgeInbox({ environmentId }: { environmentId: EnvironmentId }) {
  const [kind, setKind] = useState<"page" | "memory">("page");
  const [history, setHistory] = useState<(string | undefined)[]>([undefined]);
  const proposals = useEnvironmentQuery(
    stormGate.proposals({
      environmentId,
      input: { kind, limit: 20, ...(history.at(-1) ? { after: history.at(-1)! } : {}) },
    }),
  );
  return (
    <section className="min-w-0 space-y-4">
      <div className="flex gap-2">
        <Button
          variant={kind === "page" ? "secondary" : "ghost"}
          onClick={() => {
            setKind("page");
            setHistory([undefined]);
          }}
        >
          Page proposals
        </Button>
        <Button
          variant={kind === "memory" ? "secondary" : "ghost"}
          onClick={() => {
            setKind("memory");
            setHistory([undefined]);
          }}
        >
          Memory proposals
        </Button>
      </div>
      {proposals.error && <p role="alert">{proposals.error}</p>}
      {proposals.isPending && <p role="status">Loading proposals…</p>}
      {proposals.data?.items.length === 0 && <p>No {kind} proposals.</p>}
      <div className="divide-y">
        {proposals.data?.kind === "page"
          ? proposals.data.items.map((proposal) => (
              <PageProposal key={proposal.id} environmentId={environmentId} proposal={proposal} />
            ))
          : proposals.data?.items.map((proposal) => (
              <MemoryProposal key={proposal.id} environmentId={environmentId} proposal={proposal} />
            ))}
      </div>
      <CursorControls history={history} next={proposals.data?.next_cursor} onChange={setHistory} />
    </section>
  );
}
function PageProposal({
  environmentId,
  proposal,
}: {
  environmentId: EnvironmentId;
  proposal: StormGatePageProposal;
}) {
  const resolve = useAtomCommand(stormGate.resolvePage);
  const canWrite = useAtomValue(stormGate.resolvePage.permissionAtom(environmentId));
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const review = async (action: "accept" | "reject") => {
    setBusy(true);
    setError(null);
    try {
      const result = await resolve({ environmentId, input: { id: proposal.id, action } });
      if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };
  return (
    <article className="min-w-0 space-y-3 py-5">
      <h3 className="break-all font-medium">{proposal.uri}</h3>
      <p className="break-all text-xs text-muted-foreground">
        {proposal.status} · {proposal.created_at} · expected revision {proposal.expected_revision}
      </p>
      {proposal.stale && (
        <p role="alert">
          This source changed after the proposal was created. Review the current source and request
          a new proposal.
        </p>
      )}
      <Button variant="outline" onClick={() => setShowSource(!showSource)}>
        {showSource ? "Hide current source" : "Compare with current source"}
      </Button>
      {showSource && <SourceDetail environmentId={environmentId} sourceId={proposal.source_id} />}
      <h4 className="text-sm font-medium">Proposed replacement text</h4>
      <KnowledgeMarkdown
        text={proposal.content}
        name={proposal.uri}
        environmentId={environmentId}
      />
      {proposal.status === "proposed" && (
        <div className="flex gap-2">
          <Button
            disabled={!canWrite || busy || proposal.stale}
            onClick={() => void review("accept")}
          >
            Accept page
          </Button>
          <Button
            variant="outline"
            disabled={!canWrite || busy}
            onClick={() => void review("reject")}
          >
            Reject
          </Button>
        </div>
      )}
      {!canWrite && (
        <p className="text-sm text-muted-foreground">
          Read only. Reviewing requires settings:write permission.
        </p>
      )}
      {busy && <p role="status">Saving review…</p>}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
function MemoryProposal({
  environmentId,
  proposal,
}: {
  environmentId: EnvironmentId;
  proposal: StormGateMemoryProposal;
}) {
  const accept = useAtomCommand(stormGate.acceptMemory);
  const reject = useAtomCommand(stormGate.rejectMemory);
  const canAccept = useAtomValue(stormGate.acceptMemory.permissionAtom(environmentId));
  const canReject = useAtomValue(stormGate.rejectMemory.permissionAtom(environmentId));
  const [entity, setEntity] = useState("");
  const [attribute, setAttribute] = useState("");
  const [value, setValue] = useState(() => JSON.stringify(proposal.text));
  const [validFrom, setValidFrom] = useState("");
  const [expectedVersion, setExpectedVersion] = useState("0");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [key, setKey] = useState(() => randomUUID());
  const m = useMessages();
  const review = async (action: "accept" | "reject") => {
    if (action === "accept") {
      const version = Number(expectedVersion);
      if (!Number.isSafeInteger(version) || version < 0) {
        setError("Expected version must be a nonnegative integer.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      if (action === "reject") {
        const result = await reject({ environmentId, input: { id: proposal.id } });
        if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
      } else {
        const parsed = decodeJson(JSON.parse(value) as unknown);
        const version = Number(expectedVersion);
        const result = await accept({
          environmentId,
          input: {
            id: proposal.id,
            entity: entity.trim(),
            attribute: attribute.trim(),
            value: parsed,
            validFrom: validFrom.trim(),
            expectedVersion: version,
            idempotencyKey: key,
            evidence: { acceptance: "human", note: note.trim() },
          },
        });
        if (result._tag === "Failure") setError(formatEnvironmentQueryError(result.cause, m));
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Enter a valid JSON value.");
    }
    setBusy(false);
  };
  return (
    <article className="min-w-0 space-y-3 py-5">
      <h3 className="break-all font-medium">{proposal.uri}</h3>
      <p className="break-all text-xs text-muted-foreground">
        {proposal.status} · revision {proposal.revision_id} · offsets {proposal.start_offset}–
        {proposal.end_offset} · {proposal.created_at}
      </p>
      <pre className="text-sm whitespace-pre-wrap break-words">{proposal.text}</pre>
      <blockquote className="border-l-2 pl-3 text-sm whitespace-pre-wrap">
        {proposal.evidence}
      </blockquote>
      <Button variant="outline" onClick={() => setShowSource(!showSource)}>
        {showSource ? "Hide evidence source" : "Read evidence revision"}
      </Button>
      {showSource && (
        <SourceDetail
          environmentId={environmentId}
          sourceId={proposal.source_id}
          initialRevision={proposal.revision_id}
        />
      )}
      {proposal.status === "proposed" && (
        <>
          <p className="text-sm text-muted-foreground">
            Review the evidence, then choose an exact fact and its current version. Use version 0
            for a new fact.
          </p>
          <fieldset
            disabled={!canAccept || busy}
            onChange={() => setKey(randomUUID())}
            className="grid gap-3 sm:grid-cols-2"
          >
            <Input
              aria-label="Accepted fact entity"
              placeholder="Entity"
              maxLength={4096}
              value={entity}
              onChange={(event) => setEntity(event.target.value)}
            />
            <Input
              aria-label="Accepted fact attribute"
              placeholder="Attribute"
              maxLength={4096}
              value={attribute}
              onChange={(event) => setAttribute(event.target.value)}
            />
            <Input
              aria-label="Fact valid from"
              placeholder="Valid from timestamp"
              maxLength={4096}
              value={validFrom}
              onChange={(event) => setValidFrom(event.target.value)}
            />
            <Input
              aria-label="Expected fact version"
              type="number"
              min={0}
              step={1}
              value={expectedVersion}
              onChange={(event) => setExpectedVersion(event.target.value)}
            />
            <div className="sm:col-span-2">
              <Textarea
                aria-label="Accepted fact JSON value"
                value={value}
                rows={3}
                onChange={(event) => setValue(event.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <Textarea
                aria-label="Human acceptance evidence note"
                placeholder="Why the evidence supports this fact"
                maxLength={4000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </fieldset>
          <div className="flex gap-2">
            <Button
              disabled={
                !canAccept ||
                busy ||
                !entity.trim() ||
                !attribute.trim() ||
                !validFrom.trim() ||
                !note.trim() ||
                !expectedVersion.trim()
              }
              onClick={() => void review("accept")}
            >
              Accept fact
            </Button>
            <Button
              variant="outline"
              disabled={!canReject || busy}
              onClick={() => void review("reject")}
            >
              Reject
            </Button>
          </div>
        </>
      )}
      {!canAccept && !canReject && (
        <p className="text-sm text-muted-foreground">
          Read only. Reviewing requires settings:write permission.
        </p>
      )}
      {busy && <p role="status">Saving review…</p>}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

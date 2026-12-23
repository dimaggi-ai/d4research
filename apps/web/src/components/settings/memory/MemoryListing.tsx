import type { AlmanacBrowseResult } from "@d4research/contracts/almanac";
import type { EnvironmentId } from "@d4research/contracts/baseSchemas";
import { useState, type ReactNode } from "react";
import { almanac } from "../../../state/almanac";
import { useEnvironmentQuery } from "../../../state/query";
import { Button } from "../../ui/button";

export function MemoryMessage({
  children,
  alert = false,
}: {
  children: ReactNode;
  alert?: boolean;
}) {
  return (
    <p role={alert ? "alert" : "status"} className="px-1.5 py-1 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

/** One topic's contents, as list items. The provider sends them in parts, which add up here. */
export function MemoryListing({
  environmentId,
  path,
  offset = 0,
  className,
  children,
}: {
  environmentId: EnvironmentId;
  path: string;
  offset?: number;
  className?: string;
  children: (contents: AlmanacBrowseResult) => ReactNode;
}) {
  const [more, setMore] = useState(false);
  const browse = useEnvironmentQuery(almanac.almanacBrowseQuery({ environmentId, path, offset }));
  const { data } = browse;
  if (!data) {
    return browse.error ? (
      <MemoryMessage alert>{browse.error}</MemoryMessage>
    ) : (
      <MemoryMessage>Loading…</MemoryMessage>
    );
  }
  // Every part repeats the topics.
  const contents = offset === 0 ? data : { ...data, categories: [] };
  const shown = contents.categories.length + contents.passages.length + contents.memories.length;
  if (shown === 0 && offset === 0)
    return <MemoryMessage>Nothing is stored here yet.</MemoryMessage>;
  return (
    <>
      <ul className={className}>{children(contents)}</ul>
      {data.nextOffset !== null &&
        (more ? (
          <MemoryListing
            environmentId={environmentId}
            path={path}
            offset={data.nextOffset}
            {...(className === undefined ? {} : { className })}
          >
            {children}
          </MemoryListing>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
            {data.total === null ? "Show more" : `Show ${data.total - data.nextOffset} more`}
          </Button>
        ))}
    </>
  );
}

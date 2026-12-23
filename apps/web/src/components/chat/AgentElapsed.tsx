import {
  workflowMemberCachedLabel,
  type RuntimeSubagent,
} from "@d4research/client-runtime/state/subagentRuntime";
import { isOrchestrationV2WorkActive } from "@d4research/contracts/orchestrationV2";
import { deriveSubagentElapsedMs } from "@d4research/shared/orchestrationTiming";
import { msg, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { useEffect, useRef } from "react";

function formatElapsedSeconds(totalSeconds: number, resolve: MessageResolver): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) {
    return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  }
  const hours = Math.floor(minutes / 60);
  if (hours === 0) {
    return resolve(
      msg({
        context: "elapsed time, minutes and seconds",
      })`${{ minutes }}m ${{ seconds: String(seconds % 60).padStart(2, "0") }}s`,
    );
  }
  return resolve(
    msg({
      context: "elapsed time, hours and minutes",
    })`${{ hours }}h ${{ minutes: String(minutes % 60).padStart(2, "0") }}m`,
  );
}

function formatCompactElapsedSeconds(totalSeconds: number, resolve: MessageResolver): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return resolve(msg({ context: "elapsed time, seconds" })`${{ seconds }}s`);
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return resolve(msg({ context: "elapsed time, minutes" })`${{ minutes }}m`);
  if (minutes >= 600) {
    return resolve(
      msg({ context: "elapsed time, hours" })`${{ hours: Math.floor(minutes / 60) }}h`,
    );
  }
  return formatElapsedSeconds(seconds, resolve);
}

type Timing = Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt">;

export function BackgroundWorkStatus({ label, timing }: { label: string; timing: Timing | null }) {
  const running = timing?.status === "running" && timing.startedAt;
  return (
    <span className="ms-auto flex shrink-0 items-baseline gap-2 text-xs text-muted-foreground">
      {running ? null : label}
      {timing?.startedAt ? (
        <span className="min-w-14 text-right">
          <AgentElapsed agent={timing} />
        </span>
      ) : null}
    </span>
  );
}

export function AgentElapsed({ agent, compact = false }: { agent: Timing; compact?: boolean }) {
  const m = useMessages();
  const format = compact ? formatCompactElapsedSeconds : formatElapsedSeconds;
  const textRef = useRef<HTMLSpanElement>(null);
  const live = isOrchestrationV2WorkActive(agent.status);
  const startedAt = agent.startedAt;
  const completedAt = agent.completedAt;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the elapsed-time DOM text synchronized with the running clock.
  useEffect(() => {
    if (!startedAt) {
      return;
    }
    const update = () => {
      if (textRef.current) {
        const elapsedMs = deriveSubagentElapsedMs(
          { status: agent.status, startedAt, completedAt },
          Date.now(),
        );
        const text = elapsedMs === null ? "" : format(elapsedMs / 1000, m);
        if (textRef.current.textContent !== text) textRef.current.textContent = text;
      }
    };
    update();
    if (!live) return;
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [live, startedAt, completedAt, agent.status, format, m]);

  const elapsedMs = deriveSubagentElapsedMs(agent, 0);
  if (elapsedMs === null) {
    return null;
  }
  return (
    <span ref={textRef} className="tabular-nums">
      {format(elapsedMs / 1000, m)}
    </span>
  );
}

/** A workflow member's duration, or that a resumed run reused its answer instead of running it. */
export function WorkflowMemberElapsed({
  member,
  compact = false,
}: {
  member: Pick<RuntimeSubagent, "status" | "startedAt" | "completedAt" | "cached">;
  compact?: boolean;
}) {
  const m = useMessages();
  return member.cached ? (
    <span>{workflowMemberCachedLabel(m)}</span>
  ) : (
    <AgentElapsed agent={member} compact={compact} />
  );
}

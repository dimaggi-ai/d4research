import {
  FULL_ACCESS_OVERRIDE_QUESTION,
  fullAccessOverrideExplanation,
} from "@d4research/client-runtime/state/thread-requests";
import {
  ShieldIcon,
  TerminalIcon,
  SquarePenIcon,
  EyeIcon,
  WrenchIcon,
  HammerIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { RuntimeRequestId, ProviderApprovalDecision } from "@d4research/contracts";
import { memo } from "react";
import { msg, T, useMessages } from "gt-react";
import { type PendingApproval } from "../../session-logic";
import { InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { WorkLogRow } from "./WorkLog";

const APPROVAL_PRESENTATION = {
  command: {
    icon: TerminalIcon,
    label: msg("Command approval"),
    detailLabel: msg("Command", { $context: "noun, shell command awaiting approval" }),
  },
  "file-change": {
    icon: SquarePenIcon,
    label: msg("File change approval"),
    detailLabel: msg("File change"),
  },
  "file-read": {
    icon: EyeIcon,
    label: msg("File read approval"),
    detailLabel: msg("File to read"),
  },
  permission: {
    icon: WrenchIcon,
    label: msg("App permission approval"),
    detailLabel: msg("Permission request"),
  },
  "mcp-elicitation": {
    icon: HammerIcon,
    label: msg("App access approval"),
    detailLabel: msg("App access request"),
  },
} satisfies Record<
  PendingApproval["requestKind"],
  { icon: LucideIcon; label: string; detailLabel: string }
>;

export const TimelinePendingApprovalRow = memo(function TimelinePendingApprovalRow({
  approval,
  shownInComposer = false,
  respondingRequestIds,
  canOperateThread,
  onRespondToApproval,
}: {
  approval: PendingApproval;
  shownInComposer?: boolean;
  respondingRequestIds: ReadonlyArray<RuntimeRequestId>;
  canOperateThread: boolean;
  onRespondToApproval:
    | ((requestId: RuntimeRequestId, decision: ProviderApprovalDecision) => Promise<unknown>)
    | undefined;
}) {
  const m = useMessages();
  const presentation = APPROVAL_PRESENTATION[approval.requestKind];
  const Icon = presentation.icon;
  const canRespond = approval.responseCapability === "live";
  if (shownInComposer && canRespond) {
    // The composer drawer shows the full request, reason and decision buttons; repeating them
    // here put the same long command on screen twice.
    return (
      <WorkLogRow
        role="group"
        aria-label={presentation.label}
        data-v2-item-type="approval_request"
        icon={<Icon className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
        label={
          <span className="block min-w-0 truncate text-foreground">
            {approval.summary ?? approval.detail?.split("\n", 1)[0] ?? presentation.label}
          </span>
        }
      >
        <span className="ms-7.5 inline-flex items-center gap-1 pb-1 text-xs text-warning">
          <ShieldIcon aria-hidden className="size-3 shrink-0" />
          Waiting for your approval below
        </span>
      </WorkLogRow>
    );
  }
  return (
    <WorkLogRow
      role="group"
      aria-label={m(presentation.label)}
      data-v2-item-type="approval_request"
      wrapLabel
      icon={<Icon className="block size-4 shrink-0 stroke-2 text-icon-muted" />}
      label={
        <code
          aria-label={m(presentation.detailLabel)}
          className="block max-h-40 min-w-0 overflow-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground select-text! wrap-anywhere [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          data-approval-detail="complete"
          tabIndex={0}
        >
          {approval.detail || m(presentation.label)}
        </code>
      }
    >
      <div className="ms-7.5 flex min-w-0 flex-col gap-1 pb-1 text-xs">
        {approval.appName ? (
          <span className="text-muted-foreground wrap-anywhere">{approval.appName}</span>
        ) : null}
        {approval.summary ? (
          <span className="text-foreground select-text wrap-anywhere">{approval.summary}</span>
        ) : null}
        {approval.reason ? (
          <span className="text-muted-foreground select-text wrap-anywhere">{approval.reason}</span>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {canRespond ? (
            <>
              <span className="inline-flex items-center gap-1 text-warning">
                <ShieldIcon aria-hidden className="size-3 shrink-0" />
                <T>Waiting for approval</T>
              </span>
              {onRespondToApproval ? (
                <>
                  <span aria-hidden className="text-muted-foreground">
                    ·
                  </span>
                  <ComposerPendingApprovalActions
                    presentation="inline"
                    requestId={approval.requestId}
                    disabled={!canOperateThread}
                    isResponding={respondingRequestIds.includes(approval.requestId)}
                    canRespond={canRespond}
                    options={approval.options}
                    onRespondToApproval={onRespondToApproval}
                  />
                </>
              ) : null}
            </>
          ) : (
            <span className="text-warning">
              <T>Provider process is gone. Interrupt or restart the run to respond.</T>
            </span>
          )}
          {approval.fullAccessOverride ? (
            <Popover>
              <PopoverTrigger openOnHover render={<InlineButton tone="muted" />}>
                {m(FULL_ACCESS_OVERRIDE_QUESTION)}
              </PopoverTrigger>
              <PopoverPopup
                aria-label={m(FULL_ACCESS_OVERRIDE_QUESTION)}
                tooltipStyle
                side="top"
                className="max-w-[min(22rem,calc(100vw-2rem))] whitespace-normal"
              >
                {fullAccessOverrideExplanation(approval.fullAccessOverride, m)}
              </PopoverPopup>
            </Popover>
          ) : null}
        </div>
      </div>
    </WorkLogRow>
  );
});

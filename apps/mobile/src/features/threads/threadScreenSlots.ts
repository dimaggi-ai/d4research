import type { AppBarAction } from "../../components/ui/AppBar.types";
import type { OrchestrationV2ProjectedTurnItem } from "@d4research/contracts/orchestrationV2";
import type { RunId } from "@d4research/contracts/baseSchemas";
import type { ToolCallVisibility } from "@d4research/contracts/settings";
import { createContext, type ComponentType } from "react";

export interface ThreadComposerSlotProps {
  readonly insertQuoteRef?: React.RefObject<((quote: string) => boolean) | null>;
  readonly onStopThread?: () => void;
  readonly running?: boolean;
  readonly canSteer?: boolean;
  readonly bottomInset: number;
  readonly contentMaxWidth: number | undefined;
  /** The feed reserves this height at its end, as it does for the thread composer. */
  readonly onHeightChange: (height: number) => void;
  readonly onEditorFocusChange: (focused: boolean) => void;
  /** Brings the feed to its end after a send, so the reply shows as it arrives. */
  readonly onSent: () => void;
}

/**
 * A route that shows an ordinary thread screen but owns its composer, as Nia's chat does: her
 * messages go through her own command, not a thread turn, and her thread has no workspace tools.
 */
export interface ThreadScreenSlots {
  readonly title: string;
  readonly actions?: ReadonlyArray<AppBarAction>;
  readonly Composer: ComponentType<ThreadComposerSlotProps>;
  /** Used here instead of the "Tool calls in chat" preference. */
  readonly toolCallVisibility?: ToolCallVisibility;
}

export const ThreadScreenSlotsContext = createContext<ThreadScreenSlots | null>(null);

type ThreadFeedItemsMap = (
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  activeRunId: RunId | null,
) => ReadonlyArray<OrchestrationV2ProjectedTurnItem>;

/** Rewrites the selected thread's rows before they become the feed. */
export const ThreadFeedItemsMapContext = createContext<ThreadFeedItemsMap | null>(null);

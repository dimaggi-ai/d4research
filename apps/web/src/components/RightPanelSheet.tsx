import { T } from "gt-react";
import { type ReactNode, type RefObject } from "react";

import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
  showCloseButton?: boolean;
  finalFocus?: RefObject<HTMLButtonElement | null>;
  /** Keeps the sheet clear of the workspace titlebar controls, which stay on top of docked sheets. */
  belowTitlebar?: boolean;
}) {
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        finalFocus={props.finalFocus}
        transitionDurationMs={props.animationDurationMs}
        side="right"
        showCloseButton={props.showCloseButton ?? false}
        keepMounted
        className={[
          "w-[min(42vw,28rem)] min-w-80 max-w-[28rem] pt-safe pr-safe pb-safe max-[760px]:w-[min(88vw,24rem)] max-[760px]:min-w-0",
          props.belowTitlebar
            ? "mt-(--workspace-topbar-height) h-[calc(100%-var(--workspace-topbar-height))] max-h-[calc(100%-var(--workspace-topbar-height))]"
            : "wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]",
        ].join(" ")}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>
            <T>Workspace panel</T>
          </SheetTitle>
        </SheetHeader>
        {props.children}
      </SheetPopup>
    </Sheet>
  );
}

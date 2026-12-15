import { T, useGT } from "gt-react";
import { CalendarClockIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { RightPanelSheet } from "../RightPanelSheet";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import type { SettingsScopeSearch } from "../settings/settingsScope";
import { Button } from "../ui/button";
import { SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon } from "./ComposerControl";

const ScheduledTasksSettings = lazy(() =>
  import("../settings/ScheduledTasksSettings").then((module) => ({
    default: module.ScheduledTasksSettings,
  })),
);

/** Every scheduled task of every connected environment, beside the chat. */
function ScheduledTasksSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [scope, setScope] = useState<SettingsScopeSearch>({});
  return (
    <RightPanelSheet
      animationDurationMs={180}
      open={open}
      onClose={onClose}
      showCloseButton
      belowTitlebar
    >
      <SheetHeader>
        <SheetTitle>
          <T>Scheduled tasks</T>
        </SheetTitle>
        <SheetDescription>
          <T>Create, edit, pause and run tasks on every connected environment.</T>
        </SheetDescription>
      </SheetHeader>
      {open ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          <SettingsScopeProvider search={scope} onChange={setScope}>
            <Suspense fallback={null}>
              <ScheduledTasksSettings />
            </Suspense>
          </SettingsScopeProvider>
        </div>
      ) : null}
    </RightPanelSheet>
  );
}

export function ScheduledTasksComposerButton({
  appearance = "chat",
}: {
  appearance?: "chat" | "control";
}) {
  const gt = useGT();
  const label = gt`Scheduled tasks`;
  const [open, setOpen] = useState(false);
  return (
    <>
      {appearance === "control" ? (
        <ComposerControl aria-label={label} onClick={() => setOpen(true)}>
          <ComposerControlIcon icon={CalendarClockIcon} />
        </ComposerControl>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => setOpen(true)}
                aria-label={label}
              />
            }
          >
            <CalendarClockIcon />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Scheduled tasks</T>
          </TooltipPopup>
        </Tooltip>
      )}
      <ScheduledTasksSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

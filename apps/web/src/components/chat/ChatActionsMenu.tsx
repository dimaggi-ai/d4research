import { T, useGT } from "gt-react";
import { TerminalIcon, CalendarClockIcon, EllipsisIcon, ListTodoIcon } from "lucide-react";
import { lazy, Suspense, useRef, useState, type RefObject } from "react";

import { RightPanelSheet } from "../RightPanelSheet";
import { SettingsScopeProvider } from "../settings/SettingsScopeContext";
import type { SettingsScopeSearch } from "../settings/settingsScope";
import { Button } from "../ui/button";
import { SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { Menu, MenuCheckboxItem, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";

const ScheduledTasksSettings = lazy(() =>
  import("../settings/ScheduledTasksSettings").then((module) => ({
    default: module.ScheduledTasksSettings,
  })),
);

/** Every scheduled task of every connected environment, beside the chat. */
function ScheduledTasksSheet({
  open,
  onClose,
  trigger,
}: {
  open: boolean;
  onClose: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const [scope, setScope] = useState<SettingsScopeSearch>({});
  return (
    <RightPanelSheet
      finalFocus={trigger}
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

export function ChatActionsMenu({
  threadTasks,
  toolCalls,
  onToggleTerminal,
}: {
  onToggleTerminal?: (() => void) | undefined;
  threadTasks?: { label: string; onToggle: () => void } | undefined;
  toolCalls?: { shown: boolean; onChange: (shown: boolean) => void } | undefined;
}) {
  const gt = useGT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu>
        <MenuTrigger
          render={
            <Button
              ref={trigger}
              className="shrink-0 [-webkit-app-region:no-drag]"
              variant="ghost"
              size="icon-sm"
              aria-label={gt`More`}
            />
          }
        >
          <EllipsisIcon className="size-4" />
        </MenuTrigger>
        <MenuPopup align="end" width="content">
          {onToggleTerminal && (
            <MenuItem onClick={onToggleTerminal}>
              <TerminalIcon />
              {gt`Terminal`}
            </MenuItem>
          )}
          {threadTasks ? (
            <MenuItem onClick={threadTasks.onToggle}>
              <ListTodoIcon />
              {threadTasks.label}
            </MenuItem>
          ) : null}
          <MenuItem onClick={() => setOpen(true)}>
            <CalendarClockIcon />
            {gt`Scheduled tasks`}
          </MenuItem>
          {toolCalls ? (
            <MenuCheckboxItem
              variant="switch"
              checked={toolCalls.shown}
              onCheckedChange={toolCalls.onChange}
            >
              {gt`Tool calls in chat`}
            </MenuCheckboxItem>
          ) : null}
        </MenuPopup>
      </Menu>
      <ScheduledTasksSheet trigger={trigger} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

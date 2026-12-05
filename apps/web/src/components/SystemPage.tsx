import { ActivityIcon } from "lucide-react";

import { isElectron } from "../env";
import { SystemPanel } from "./SystemPanel";
import { SidebarInset } from "./ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "./WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function SystemPage() {
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        <WorkspacePageHeader electron={isElectron}>
          <WorkspaceBreadcrumb ariaLabel="System Monitor breadcrumb">
            <WorkspaceBreadcrumbItem current>
              <ActivityIcon className="me-2 size-3.5" aria-hidden />
              System Monitor
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <SystemPanel />
      </div>
    </SidebarInset>
  );
}

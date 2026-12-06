import type { ToolActivityIcon } from "@d4research/contracts";
import { createContext, use } from "react";

const McpServerIconsCtx = createContext<ReadonlyMap<string, ToolActivityIcon>>(new Map());

/**
 * The icon T3 found for the MCP server a tool call came from, when T3 serves that server.
 * `sourceKey` is the call's `toolSource.key`, such as `mcp:axiom`.
 */
export function useMcpServerIcon(sourceKey: string | undefined): ToolActivityIcon | undefined {
  const icons = use(McpServerIconsCtx);
  return sourceKey?.startsWith("mcp:") ? icons.get(sourceKey.slice(4)) : undefined;
}

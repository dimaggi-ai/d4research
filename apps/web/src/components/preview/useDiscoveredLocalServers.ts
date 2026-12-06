import type { DiscoveredLocalServer } from "@d4research/contracts";
import { isLoopbackHost } from "@d4research/shared/preview";

import type { EnvironmentId } from "@d4research/contracts";
import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import { useDiscoveredPortsState } from "~/portDiscoveryState";

export interface PreviewableServer extends DiscoveredLocalServer {
  source: "scanner" | "configured" | "recent";
  /**
   * True when the port scanner currently sees this server listening. A
   * `configured` entry can also be `listening` when the scan enriched it.
   */
  listening: boolean;
  /**
   * Pre-resolution loopback url. `url` is the resolved navigation target
   * (volatile on a remote environment); history must key off this instead.
   */
  requestedUrl: string;
}

interface UseDiscoveredLocalServersInput {
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
  recentlySeenUrls?: ReadonlyArray<string> | undefined;
}

export function useDiscoveredLocalServers(
  input: UseDiscoveredLocalServersInput,
): ReadonlyArray<PreviewableServer> {
  const scannerState = useDiscoveredPortsState(input.environmentId, input.configuredUrls);

  return mergeServers({
    scanner: scannerState.servers.map((server) => ({
      ...server,
      url: resolveDiscoveredServerUrl(input.environmentId, server.url),
      requestedUrl: server.url,
    })),
    configuredUrls: input.configuredUrls ?? [],
    configuredUrlProbing: scannerState.configuredUrlProbing,
    recentlySeenUrls: input.recentlySeenUrls ?? [],
  });
}

export function mergeServers(input: {
  scanner: ReadonlyArray<DiscoveredLocalServer & { requestedUrl: string }>;
  configuredUrls: ReadonlyArray<string>;
  configuredUrlProbing?: boolean;
  recentlySeenUrls: ReadonlyArray<string>;
}): ReadonlyArray<PreviewableServer> {
  const seen = new Map<string, PreviewableServer>();

  for (const url of input.configuredUrls) {
    const parsed = parseLocalUrl(url);
    if (!parsed) continue;
    const key = canonicalKey(parsed.host, parsed.port);
    if (seen.has(key)) continue;
    seen.set(key, {
      host: parsed.host,
      port: parsed.port,
      url: parsed.url,
      requestedUrl: parsed.url,
      processName: null,
      pid: null,
      terminal: null,
      source: "configured",
      listening: false,
    });
  }

  for (const server of input.scanner) {
    const key = canonicalKey(server.host, server.port);
    const existing = seen.get(key);
    if (existing) {
      // A live server supplies the navigation URL and process metadata and flips `listening`.
      // A configured alias keeps its own URL as the history key only while URLs are not probed.
      seen.set(key, {
        ...server,
        requestedUrl:
          input.configuredUrlProbing === false ? existing.requestedUrl : server.requestedUrl,
        source: existing.source,
        listening: true,
      });
      continue;
    }
    seen.set(key, { ...server, source: "scanner", listening: true });
  }

  for (const url of input.recentlySeenUrls) {
    const parsed = parseLocalUrl(url);
    if (!parsed) continue;
    const key = canonicalKey(parsed.host, parsed.port);
    if (seen.has(key)) continue;
    seen.set(key, {
      host: parsed.host,
      port: parsed.port,
      url: parsed.url,
      requestedUrl: parsed.url,
      processName: null,
      pid: null,
      terminal: null,
      source: "recent",
      listening: false,
    });
  }

  return Array.from(seen.values()).toSorted((a, b) => {
    const sourceOrder: Record<PreviewableServer["source"], number> = {
      configured: 0,
      scanner: 1,
      recent: 2,
    };
    if (sourceOrder[a.source] !== sourceOrder[b.source]) {
      return sourceOrder[a.source] - sourceOrder[b.source];
    }
    return a.port - b.port;
  });
}

function canonicalKey(host: string, port: number): string {
  const normalizedHost = host.toLowerCase();
  return `${isLoopbackHost(normalizedHost) ? "loopback" : normalizedHost}:${port}`;
}

function parseLocalUrl(raw: string): { host: string; port: number; url: string } | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!isLoopbackHost(parsed.hostname)) return null;
    const port = parsed.port
      ? Number.parseInt(parsed.port, 10)
      : parsed.protocol === "http:"
        ? 80
        : 443;
    if (!Number.isFinite(port) || port <= 0) return null;
    return { host: parsed.hostname, port, url: parsed.href };
  } catch {
    return null;
  }
}

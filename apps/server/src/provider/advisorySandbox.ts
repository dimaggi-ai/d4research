// oxlint-disable effecttsgo/node-builtin-import -- one synchronous lookup of a host executable.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// These CLIs have no enforceable read-only mode of their own.
const drivers: ReadonlySet<string> = new Set(["agy", "muse", "junie"]);

/** Bubblewrap, which D4 uses to hold Agy read-only. It exists on Linux only. */
export const bubblewrapPath: string | undefined = [
  "/usr/bin/bwrap",
  "/bin/bwrap",
  "/usr/local/bin/bwrap",
].find((path) => NodeFS.existsSync(path));

/** True when the CLI must not act as an advisory delegate on this machine. */
export const lacksReadOnlySandbox = (
  driver: string,
  bubblewrap: string | null = bubblewrapPath ?? null,
) => drivers.has(driver) && !(driver === "agy" && bubblewrap !== null);

/**
 * Bubblewrap arguments that run Agy with the whole disk read-only. Its state folder is an empty
 * memory folder that holds only the sign-in token, so user settings, MCP servers and conversations
 * stay out of reach. /run is hidden because it holds the Docker and user service sockets.
 */
export const agyReadOnlyArgs = (home: string, cwd: string): ReadonlyArray<string> => {
  const state = NodePath.join(home, ".gemini");
  const token = NodePath.join(state, "antigravity-cli", "antigravity-oauth-token");
  return [
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/var/tmp",
    "--tmpfs",
    "/run",
    "--ro-bind-try",
    "/run/systemd/resolve",
    "/run/systemd/resolve",
    // After the empty folders, so a project below /tmp stays visible.
    "--ro-bind",
    cwd,
    cwd,
    "--tmpfs",
    state,
    "--ro-bind-try",
    token,
    token,
    "--tmpfs",
    NodePath.join(home, ".cache"),
    "--unshare-pid",
    "--unshare-ipc",
    "--die-with-parent",
    "--new-session",
    "--chdir",
    cwd,
  ];
};

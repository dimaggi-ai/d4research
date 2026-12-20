import { createServer, type Socket } from "node:net";

export interface GuardReview {
  session: string;
  turn?: string;
  details: string;
}

// One private socket per Codex app-server. No reusable approvals.
export async function openGuardReview(dir: string) {
  const name = dir + "/review.sock";
  let sequence = 0;
  const clients = new Set<Socket>();
  let review: ((call: GuardReview, signal: AbortSignal) => Promise<boolean>) | undefined;
  const server = createServer((socket) => {
    clients.add(socket);
    const cancellation = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      clients.delete(socket);
      cancellation.abort();
    });
    socket.setTimeout(100_000, () => socket.destroy());
    let data = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      // Keep reading so a cancelled hook immediately expires its pending card.
      if (data.includes("\n")) return socket.destroy();
      data += chunk;
      if (data.length > 65536) return socket.destroy();
      if (!data.includes("\n")) return;
      if (data.indexOf("\n") !== data.length - 1) return socket.destroy();
      try {
        const { session, turn, details } = JSON.parse(data);
        if (
          !review ||
          typeof session !== "string" ||
          !session ||
          (turn != null && typeof turn !== "string") ||
          typeof details !== "string" ||
          !details
        )
          return socket.destroy();
        void review({ session, turn, details }, cancellation.signal).then(
          (ok) => socket.end(ok === true ? "allow\n" : "deny\n"),
          () => socket.destroy(),
        );
      } catch {
        socket.destroy();
      }
    });
  });
  server.maxConnections = 8;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(name, () => resolve());
  });
  return {
    endpoint: process.pid + ":" + name,
    nextId: () => "guard-" + dir.split("/").at(-1) + "-" + ++sequence,
    register(handler: NonNullable<typeof review>) {
      review = handler;
    },
    close() {
      review = undefined;
      server.close();
      for (const socket of clients) socket.destroy();
    },
  };
}

// oxlint-disable effecttsgo/node-builtin-import -- Tests verify signatures and exercise the transport against local HTTP/2 sockets.
import * as NodeCrypto from "node:crypto";
// eslint-disable-next-line t3code/namespace-node-imports -- Node's EventEmitter export assignment hides once on namespace imports in the server typecheck.
import { once } from "node:events";
import * as NodeHttp2 from "node:http2";

import { describe, expect, it, vi } from "vite-plus/test";

import { createApnsTransport } from "./apnsTransport.ts";

const makeCredentials = () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    credentials: {
      privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
      keyId: "KEY123",
      teamId: "TEAM123",
    },
    publicKey,
  };
};

const withServer = async (
  run: (server: NodeHttp2.Http2Server, endpoint: string) => Promise<void>,
) => {
  const server = NodeHttp2.createServer();
  const sessions = new Set<NodeHttp2.ServerHttp2Session>();
  server.on("session", (session) => {
    sessions.add(session);
    session.on("close", () => sessions.delete(session));
    session.on("error", () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a local TCP address.");
  try {
    await run(server, `http://127.0.0.1:${address.port}`);
  } finally {
    for (const session of sessions) session.destroy();
    const closed = once(server, "close");
    server.close();
    await closed;
  }
};

const notification = {
  deviceToken: "ab".repeat(32),
  topic: "ai.dimaggi.d4research.dev",
  environment: "sandbox" as const,
  payload: {
    aps: { alert: { title: "d4research", body: "Attention required" } },
    threadId: "thread",
  },
};

describe("APNs transport", () => {
  it("signs ES256 JWTs and refreshes the cached token at 50 minutes", async () => {
    const { credentials, publicKey } = makeCredentials();
    await withServer(async (server, endpoint) => {
      const tokens: string[] = [];
      server.on("stream", (stream, headers) => {
        tokens.push(String(headers.authorization).replace(/^bearer /, ""));
        stream.respond({ ":status": 200 });
        stream.end();
      });
      let currentTime = 1_800_000_000_000;
      const transport = createApnsTransport(credentials, { endpoint, now: () => currentTime });
      await transport.send(notification);
      currentTime += 49 * 60 * 1_000;
      await transport.send(notification);
      currentTime += 60 * 1_000;
      await transport.send(notification);
      currentTime -= 60 * 1_000;
      await transport.send(notification);
      expect(tokens[1]).toBe(tokens[0]);
      expect(tokens[2]).not.toBe(tokens[0]);
      expect(tokens[3]).not.toBe(tokens[2]);
      for (const [index, token] of tokens.entries()) {
        const [header, claims, signature] = token.split(".");
        expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
          alg: "ES256",
          kid: "KEY123",
        });
        expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
          iss: "TEAM123",
          iat: 1_800_000_000 + (index === 2 ? 3_000 : index === 3 ? 2_940 : 0),
        });
        expect(Buffer.from(signature!, "base64url")).toHaveLength(64);
        expect(
          NodeCrypto.verify(
            "sha256",
            Buffer.from(`${header}.${claims}`),
            { key: publicKey, dsaEncoding: "ieee-p1363" },
            Buffer.from(signature!, "base64url"),
          ),
        ).toBe(true);
      }
    });
  });

  it.each([
    { status: 200 },
    { status: 410, reason: "Unregistered" },
    { status: 400, reason: "BadDeviceToken" },
    { status: 429, reason: "TooManyRequests" },
    { status: 403, reason: "ExpiredProviderToken" },
  ])("sends alert headers and preserves APNs outcome $status $reason", async (result) => {
    await withServer(async (server, endpoint) => {
      const received = new Promise<{ headers: Record<string, unknown>; body: string }>(
        (resolve) => {
          server.on("stream", (stream, headers) => {
            let body = "";
            stream.setEncoding("utf8");
            stream.on("data", (chunk: string) => (body += chunk));
            stream.on("end", () => {
              resolve({ headers, body });
              stream.respond({ ":status": result.status });
              stream.end(
                "reason" in result ? JSON.stringify({ reason: result.reason }) : undefined,
              );
            });
          });
        },
      );
      const transport = createApnsTransport(makeCredentials().credentials, {
        endpoint,
        now: () => 1_800_000_000_000,
      });
      expect(await transport.send(notification)).toEqual(result);
      const request = await received;
      expect(request.headers).toMatchObject({
        ":method": "POST",
        ":path": `/3/device/${notification.deviceToken}`,
        "apns-topic": notification.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": "1800000300",
        "content-type": "application/json",
      });
      expect(JSON.parse(request.body)).toEqual(notification.payload);
    });
  });

  it("cancels an in-flight request and closes its HTTP/2 session", async () => {
    await withServer(async (server, endpoint) => {
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      const controller = new AbortController();
      const incoming = once(server, "stream");
      const sending = transport.send(notification, controller.signal);
      const rejected = expect(sending).rejects.toMatchObject({
        name: "AbortError",
        retryable: false,
      });
      const [stream] = await incoming;
      const closed = once(stream.session!, "close");
      controller.abort();
      await rejected;
      await closed;
    });
  });

  it("enforces a total deadline even when the peer accepts but does not respond", async () => {
    await withServer(async (server, endpoint) => {
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      vi.useFakeTimers();
      try {
        const incoming = once(server, "stream");
        const sending = transport.send(notification);
        const rejected = expect(sending).rejects.toMatchObject({
          name: "TimeoutError",
          retryable: false,
        });
        const [stream] = await incoming;
        const closed = once(stream.session!, "close");
        await vi.advanceTimersByTimeAsync(10_000);
        await rejected;
        await closed;
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("rejects a prematurely closed stream", async () => {
    await withServer(async (server, endpoint) => {
      server.on("stream", (stream) => stream.close());
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      await expect(transport.send(notification)).rejects.toThrow("APNs response has no status.");
    });
  });

  it("marks connection failure before writing as safe to retry", async () => {
    let endpoint = "";
    await withServer(async (_server, value) => {
      endpoint = value;
    });
    const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
    await expect(transport.send(notification)).rejects.toMatchObject({ retryable: true });
  });

  it("does not open a session when the caller has already cancelled", async () => {
    await withServer(async (server, endpoint) => {
      const sessions = vi.fn();
      server.on("session", sessions);
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      await expect(transport.send(notification, AbortSignal.abort())).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(sessions).not.toHaveBeenCalled();
    });
  });

  it("retains the status when an intermediary returns a non-JSON response", async () => {
    await withServer(async (server, endpoint) => {
      server.on("stream", (stream) => {
        stream.respond({ ":status": 503 });
        stream.end("Service unavailable");
      });
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      expect(await transport.send(notification)).toEqual({ status: 503 });
    });
  });

  it("does not expose a token echoed as an APNs reason", async () => {
    await withServer(async (server, endpoint) => {
      server.on("stream", (stream) => {
        stream.respond({ ":status": 400 });
        stream.end(JSON.stringify({ reason: notification.deviceToken }));
      });
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      expect(await transport.send(notification)).toEqual({ status: 400 });
    });
  });

  it("rejects a response that exceeds its bounded buffer", async () => {
    await withServer(async (server, endpoint) => {
      server.on("stream", (stream) => {
        stream.respond({ ":status": 500 });
        stream.end("a".repeat(16_385));
      });
      const transport = createApnsTransport(makeCredentials().credentials, { endpoint });
      await expect(transport.send(notification)).rejects.toThrow(
        "APNs response exceeded the size limit.",
      );
    });
  });
});

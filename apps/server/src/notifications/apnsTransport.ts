// oxlint-disable effecttsgo/node-builtin-import -- APNs requires Node's HTTP/2 client and ES256 signing at this boundary.
// oxlint-disable effecttsgo/global-timers -- The Promise HTTP/2 adapter owns its cancellation deadline outside the Effect runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp2 from "node:http2";

// oxlint-disable-next-line effecttsgo/extends-native-error -- The Promise HTTP/2 boundary preserves native abort and timeout names for callers.
export class ApnsTransportError extends Error {
  readonly retryable: boolean;
  constructor(cause: unknown, retryable: boolean) {
    super(cause instanceof Error ? cause.message : "APNs delivery failed.", { cause });
    this.retryable = retryable;
    this.name = cause instanceof Error ? cause.name : "ApnsTransportError";
  }
}

export const createApnsTransport = (
  credentials: { readonly privateKey: string; readonly keyId: string; readonly teamId: string },
  options: {
    readonly endpoint?: string;
    readonly now?: () => number;
    readonly timeoutMs?: number;
  } = {},
) => {
  const key = NodeCrypto.createPrivateKey(credentials.privateKey);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
    throw new Error("APNs signing requires a P-256 private key.");
  }
  const now = options.now ?? Date.now;
  let cached: { readonly token: string; readonly issuedAt: number } | undefined;
  const authorization = () => {
    const issuedAt = Math.floor(now() / 1_000);
    if (!cached || issuedAt < cached.issuedAt || issuedAt - cached.issuedAt >= 50 * 60) {
      const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: credentials.keyId })).toString(
        "base64url",
      );
      const claims = Buffer.from(
        JSON.stringify({ iss: credentials.teamId, iat: issuedAt }),
      ).toString("base64url");
      const input = `${header}.${claims}`;
      const signature = NodeCrypto.sign("sha256", Buffer.from(input), {
        key,
        dsaEncoding: "ieee-p1363",
      }).toString("base64url");
      cached = { token: `${input}.${signature}`, issuedAt };
    }
    return `bearer ${cached.token}`;
  };

  const send = async (
    input: {
      readonly deviceToken: string;
      readonly topic: string;
      readonly environment: "sandbox" | "production";
      readonly payload: Readonly<Record<string, unknown>>;
    },
    signal?: AbortSignal,
  ): Promise<{ status: number; reason?: string }> => {
    signal?.throwIfAborted();
    const body = JSON.stringify(input.payload);
    const token = authorization();
    const endpoint =
      options.endpoint ??
      (input.environment === "sandbox"
        ? "https://api.sandbox.push.apple.com"
        : "https://api.push.apple.com");

    return new Promise((resolve, reject) => {
      const session = NodeHttp2.connect(endpoint);
      let stream: NodeHttp2.ClientHttp2Stream | undefined;
      let settled = false;
      let requestStarted = false;
      const finish = (error?: unknown, result?: { status: number; reason?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        stream?.destroy();
        session.destroy();
        if (result) resolve(result);
        else reject(new ApnsTransportError(error, !requestStarted));
      };
      const abort = () => finish(signal?.reason);
      const timeout = setTimeout(
        () => finish(new DOMException("APNs request timed out.", "TimeoutError")),
        options.timeoutMs ?? 10_000,
      );
      session.on("error", finish);
      session.on("close", () => finish(new Error("APNs connection closed before the response.")));
      signal?.addEventListener("abort", abort, { once: true });

      session.once("connect", () => {
        try {
          stream = session.request({
            ":method": "POST",
            ":path": `/3/device/${input.deviceToken}`,
            authorization: token,
            "apns-topic": input.topic,
            "apns-push-type": "alert",
            "apns-priority": "10",
            "apns-expiration": String(Math.floor(now() / 1_000) + 300),
            "content-type": "application/json",
          });
          let status = 0;
          let response = "";
          stream.setEncoding("utf8");
          stream.on("response", (headers) => {
            status = Number(headers[":status"]);
          });
          stream.on("data", (chunk: string) => {
            response += chunk;
            if (response.length > 16_384)
              finish(new Error("APNs response exceeded the size limit."));
          });
          stream.on("error", finish);
          stream.on("close", () => finish(new Error("APNs stream closed before the response.")));
          stream.on("end", () => {
            if (!status) {
              finish(new Error("APNs response has no status."));
              return;
            }
            let reason: string | undefined;
            if (response) {
              try {
                const parsed: unknown = JSON.parse(response);
                if (typeof parsed === "object" && parsed !== null && "reason" in parsed) {
                  if (typeof parsed.reason === "string" && /^[A-Za-z]{1,63}$/.test(parsed.reason))
                    reason = parsed.reason;
                }
              } catch {
                // The HTTP status remains useful when a proxy returns a non-JSON error body.
              }
            }
            if (reason === "ExpiredProviderToken") cached = undefined;
            finish(undefined, reason === undefined ? { status } : { status, reason });
          });
          requestStarted = true;
          stream.end(body);
        } catch (error) {
          finish(error);
        }
      });
    });
  };

  return { send };
};

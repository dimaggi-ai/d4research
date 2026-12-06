import * as PlatformNodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  EnvironmentHttpApi,
  ScheduledTaskWebhookDeliveryId,
  ScheduledTaskError,
} from "@d4research/contracts";
import {
  ScheduledTaskService,
  type WebhookTriggerRequest,
  type WebhookTriggerResult,
} from "./ScheduledTaskService.ts";
import * as RelayDeliveryProof from "./RelayDeliveryProof.ts";
import { WEBHOOK_MAX_BODY_BYTES } from "./webhookRoute.ts";
import * as WebhookRoute from "./webhookRoute.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Workflows from "../workflows/Workflows.ts";

class WebhookTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.webhooks) {}

const workflowDeliveries: Array<Parameters<Workflows.Workflows["Service"]["deliver"]>[0]> = [];
const hooks = Layer.mock(Workflows.Workflows)({
  deliver: (delivery) =>
    Effect.sync(() => {
      workflowDeliveries.push(delivery);
      return delivery.token === "tok" ? Option.some({ runId: "run-1" }) : Option.none();
    }).pipe(
      Effect.filterOrFail(
        () => delivery.token !== "busy",
        () => new Workflows.WorkflowHookBusyError({ hook: "push" }),
      ),
    ),
});

const handlerFor = (
  trigger: (
    request: WebhookTriggerRequest,
  ) => Effect.Effect<WebhookTriggerResult, ScheduledTaskError>,
) =>
  HttpRouter.toWebHandler(
    HttpApiBuilder.layer(WebhookTestApi).pipe(
      Layer.provide(WebhookRoute.layer),
      Layer.provide(RelayDeliveryProof.layer),
      Layer.provide(Layer.mock(ScheduledTaskService)({ triggerWebhook: trigger })),
      Layer.provide([hooks, ManagedPolicy.layerTest()]),
      Layer.provide(
        HttpPlatform.layer.pipe(
          Layer.provideMerge(NodeServices.layer),
          Layer.provideMerge(Etag.layerWeak),
        ),
      ),
      Layer.provide([NodeServices.layer, PlatformNodeCrypto.layerSignature]),
    ),
    { disableLogger: true },
  );

const post = (
  path: string,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) => new Request(`http://env.local${path}`, { method: "POST", body, headers });

describe("webhook route", () => {
  it.live("a workflow's hook starts a run and never reaches the scheduled tasks", () =>
    Effect.gen(function* () {
      let tasks = 0;
      const { handler, dispose } = handlerFor(() => {
        tasks += 1;
        return Effect.succeed({ _tag: "not_found" });
      });
      const send = (token: string) =>
        Effect.promise(() =>
          handler(post(`/api/hooks/wf-inbound.push/${token}?a=1`, "hello", { "X-Delivery": "d1" })),
        );
      const accepted = yield* send("tok");
      expect(accepted.status).toBe(202);
      expect(yield* Effect.promise(() => accepted.json())).toEqual({ runId: "run-1" });
      expect((yield* send("wrong")).status).toBe(404);
      const busy = yield* send("busy");
      expect([busy.status, busy.headers.get("retry-after")]).toEqual([429, "60"]);
      expect(yield* Effect.promise(() => busy.json())).toEqual({ error: "rate_limited" });
      expect(tasks).toBe(0);
      expect(workflowDeliveries[0]).toMatchObject({
        hookId: "wf-inbound.push",
        request: { method: "POST", query: "a=1", body: "hello", headers: { "x-delivery": "d1" } },
      });
      yield* Effect.promise(dispose);
    }),
  );

  it("passes the raw request to the service and answers 202 with the delivery id", async () => {
    let received: WebhookTriggerRequest | undefined;
    const { handler, dispose } = handlerFor((request) => {
      received = request;
      return Effect.succeed({
        _tag: "accepted",
        deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
        outcome: "accepted",
      });
    });
    try {
      const response = await handler(
        post("/api/hooks/scheduled-task%3Ahook/tok?x=1", '{"a":1}', {
          "Content-Type": "application/json",
          "X-GitHub-Event": "push",
        }),
      );
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({ deliveryId: "delivery:1" });
      expect(received?.hookId).toBe("scheduled-task:hook");
      expect(received?.token).toBe("tok");
      expect(received?.query).toBe("x=1");
      expect(received?.headers["x-github-event"]).toBe("push");
      expect(received?.bodyText).toBe('{"a":1}');
    } finally {
      await dispose();
    }
  });

  // Live clock: the server checks proofs against real time.
  it.live("trusts no relay headers on an environment not linked to T3 Connect", () =>
    Effect.gen(function* () {
      const received: Array<WebhookTriggerRequest> = [];
      const { handler, dispose } = handlerFor((request) => {
        received.push(request);
        return Effect.succeed({ _tag: "not_found" });
      });
      const receivedAt = "2026-10-04T10:00:00.000Z";
      const proof = "untrusted-proof";
      yield* Effect.promise(() =>
        handler(
          post("/api/hooks/id/tok", "{}", {
            "x-t3-relay-delivery-id": "relay-1",
            "x-t3-relay-received-at": receivedAt,
            "x-t3-relay-delivery": proof,
          }),
        ),
      );
      yield* Effect.promise(() => dispose());
      expect(received[0]?.relayDeliveryId).toBeUndefined();
    }),
  );

  it("maps service outcomes to status codes and names each outcome for the relay", async () => {
    const deliveryId = ScheduledTaskWebhookDeliveryId.make("delivery:1");
    const cases: ReadonlyArray<[WebhookTriggerResult, number, string]> = [
      [{ _tag: "accepted", deliveryId, outcome: "accepted" }, 202, "accepted"],
      [{ _tag: "accepted", deliveryId, outcome: "duplicate" }, 202, "duplicate"],
      [{ _tag: "accepted", deliveryId, outcome: "prompt_too_long" }, 202, "prompt_too_long"],
      [{ _tag: "not_found" }, 404, "not_found"],
      [{ _tag: "rejected_signature" }, 401, "rejected_signature"],
      [{ _tag: "disabled" }, 409, "disabled"],
      [{ _tag: "blocked_by_policy" }, 403, "blocked_by_policy"],
      [{ _tag: "rate_limited", outcome: "rate_limited" }, 429, "rate_limited"],
      [{ _tag: "rate_limited", outcome: "queue_full" }, 429, "queue_full"],
      [{ _tag: "expired" }, 410, "expired"],
    ];
    for (const [result, status, outcome] of cases) {
      const { handler, dispose } = handlerFor(() => Effect.succeed(result));
      try {
        const response = await handler(post("/api/hooks/id/tok", "{}"));
        expect(response.status).toBe(status);
        expect(response.headers.get("x-t3-hook-outcome")).toBe(outcome);
      } finally {
        await dispose();
      }
    }
  });

  it("keeps a browser's session cookie out of the request a task reads", async () => {
    const received: Array<WebhookTriggerRequest> = [];
    const { handler, dispose } = handlerFor((request) => {
      received.push(request);
      return Effect.succeed({
        _tag: "accepted",
        deliveryId: ScheduledTaskWebhookDeliveryId.make("delivery:1"),
        outcome: "accepted",
      });
    });
    try {
      const response = await handler(
        new Request("http://env.local/api/hooks/id/tok", {
          headers: { Cookie: "t3_session=session-secret", "x-github-event": "push" },
        }),
      );
      expect(response.status).toBe(202);
      expect(received[0]?.headers).not.toHaveProperty("cookie");
      expect(received[0]?.headers["x-github-event"]).toBe("push");
    } finally {
      await dispose();
    }
  });

  it("rejects oversized bodies and malformed paths before reaching the service", async () => {
    let calls = 0;
    const { handler, dispose } = handlerFor(() => {
      calls += 1;
      return Effect.succeed({ _tag: "not_found" });
    });
    try {
      const big = new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1);
      expect((await handler(post("/api/hooks/id/tok", big))).status).toBe(413);
      expect((await handler(post("/api/hooks/id", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/id/tok/extra", "{}"))).status).toBe(404);
      expect((await handler(post("/api/hooks/%E0/tok", "{}"))).status).toBe(404);
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let sent = 0; sent <= WEBHOOK_MAX_BODY_BYTES; sent += 64 * 1024) {
            controller.enqueue(new Uint8Array(64 * 1024));
          }
          controller.close();
        },
      });
      const streamed = await handler(
        new Request("http://env.local/api/hooks/id/tok", {
          method: "POST",
          body: chunked,
          // Node's fetch needs duplex for streamed bodies.
          duplex: "half",
        }),
      );
      expect(streamed.status).toBe(413);
      expect(calls).toBe(0);
    } finally {
      await dispose();
    }
  });
});

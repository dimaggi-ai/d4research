import { describe, it } from "@effect/vitest";

import * as Story from "../testkit/story/Story.ts";

const { HttpAuth } = Story;

const { CURRENT_ORIGIN } = HttpAuth;

describe("Spec: Authenticated Environment HTTP Requests", () => {
  it.effect("triggers checkHttpOrigin on bearer network error but not on HTTP 500", () => {
    const bearerHost = HttpAuth.host("env-http-origin-bearer", {
      label: "Bearer host",
      httpBaseUrl: CURRENT_ORIGIN,
    });

    return Story.make({ name: "http-origin-check-bearer", hosts: [bearerHost] })(
      Story.Client.registerBearer(bearerHost),
      Story.Client.awaitConnected(bearerHost, { minGeneration: 1 }),

      HttpAuth.markDescriptors(bearerHost),
      HttpAuth.respond(bearerHost, "session", {
        kind: "status",
        status: 500,
        body: { message: "boom" },
      }),
      HttpAuth.fetch(bearerHost, "session", {
        auth: "current-prepared",
        inRegistry: true,
        timeoutMs: 1_000,
      }),
      HttpAuth.expectFailure({ _tag: "RemoteEnvironmentAuthUndeclaredStatusError" }),
      Story.settle(),
      HttpAuth.expectDescriptorChecks(bearerHost, 0),

      HttpAuth.respond(bearerHost, "session", null),
      Story.Host.configure(bearerHost, "enable httpNetworkError", (h) => {
        h.endpointBehavior().httpNetworkError = true;
      }),
      HttpAuth.fetch(bearerHost, "session", {
        auth: "current-prepared",
        inRegistry: true,
        timeoutMs: 1_000,
      }),
      HttpAuth.expectFailure({ _tag: "RemoteEnvironmentAuthFetchError" }),
      Story.settle(),
      Story.Host.configure(bearerHost, "disable httpNetworkError", (h) => {
        h.endpointBehavior().httpNetworkError = false;
      }),
      HttpAuth.expectDescriptorChecks(bearerHost, 1),
    );
  });

  it.effect("bounds detached checkHttpOrigin EnvironmentRegistry lease lookups at 5s", () => {
    const bearerHost = HttpAuth.host("env-http-detached-lease", {
      label: "Bearer host",
      httpBaseUrl: CURRENT_ORIGIN,
    });

    return Story.make({ name: "http-detached-registry-lease-bound", hosts: [bearerHost] })(
      Story.Client.registerBearer(bearerHost),
      Story.Client.awaitConnected(bearerHost, { minGeneration: 1 }),

      // Control: detached HTTP timeout runs checkHttpOrigin when registry lock releases within 5s.
      HttpAuth.markDescriptors(bearerHost),
      HttpAuth.holdRegistryLock(bearerHost),
      Story.Host.setHttpSilent(bearerHost, true),
      HttpAuth.startFetch("detached-control", bearerHost, "detached-session", { timeoutMs: 1_000 }),
      Story.advance("1 second"),
      HttpAuth.awaitPending("detached-control"),
      HttpAuth.expectFailure({ _tag: "RemoteEnvironmentAuthTimeoutError" }),
      Story.Host.setHttpSilent(bearerHost, false),
      HttpAuth.releaseRegistryLock(),
      Story.settle(8),
      HttpAuth.expectDescriptorChecks(bearerHost, 1),

      // Clear the supervisor's 5s HTTP_ORIGIN_CHECK_COOLDOWN_MS before verifying the 5s lease bound.
      Story.advance("6 seconds"),
      Story.settle(4),
      HttpAuth.markDescriptors(bearerHost),
      HttpAuth.holdRegistryLock(bearerHost),
      Story.Host.setHttpSilent(bearerHost, true),
      HttpAuth.startFetch("detached-bounded", bearerHost, "detached-session", { timeoutMs: 1_000 }),
      Story.advance("1 second"),
      HttpAuth.awaitPending("detached-bounded"),
      HttpAuth.expectFailure({ _tag: "RemoteEnvironmentAuthTimeoutError" }),
      Story.Host.setHttpSilent(bearerHost, false),
      Story.advance("5 seconds"),
      Story.settle(6),
      HttpAuth.releaseRegistryLock(),
      Story.settle(8),
      HttpAuth.expectDescriptorChecks(bearerHost, 0),
    );
  });
});

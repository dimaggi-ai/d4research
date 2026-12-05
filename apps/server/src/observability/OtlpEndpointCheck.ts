import type { OtlpEndpointCheckInput, OtlpEndpointCheckResult } from "@d4research/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export class OtlpEndpointCheck extends Context.Service<
  OtlpEndpointCheck,
  {
    readonly check: (input: OtlpEndpointCheckInput) => Effect.Effect<OtlpEndpointCheckResult>;
  }
>()("d4research/observability/OtlpEndpointCheck") {}


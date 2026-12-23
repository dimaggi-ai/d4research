import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * `Relay`: a delivery the relay signed. `Direct`: no valid relay proof, so the request is handled
 * as a direct call. `Unavailable`: the proof names a key this environment cannot check yet, so the
 * relay should deliver again rather than lose the delivery id and receive time.
 */
type RelayDelivery =
  | { readonly _tag: "Relay"; readonly deliveryId: string; readonly receivedAt: string }
  | { readonly _tag: "Direct" }
  | { readonly _tag: "Unavailable" };

export class RelayDeliveryProof extends Context.Service<
  RelayDeliveryProof,
  {
    readonly verify: (input: {
      readonly headers: Readonly<Record<string, string>>;
      readonly hookId: string;
    }) => Effect.Effect<RelayDelivery>;
  }
>()("d4research/scheduledTasks/RelayDeliveryProof") {}

// d4research does not link environments to T3 Connect. Forwarded headers
// never establish a trusted delivery identity on this release line.
export const layer = Layer.succeed(
  RelayDeliveryProof,
  RelayDeliveryProof.of({
    // oxlint-disable-next-line effecttsgo/effect-fn-opportunity -- d4research code predating this style rule.
    verify: () => Effect.succeed({ _tag: "Direct" }),
  }),
);

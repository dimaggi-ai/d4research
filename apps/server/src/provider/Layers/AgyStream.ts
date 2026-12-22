import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const AgyInitEvent = Schema.Struct({
  event: Schema.Literal("init"),
  conversation_id: Schema.String,
});

const AgyStepUpdateEvent = Schema.Struct({
  event: Schema.Literal("step_update"),
  step_update: Schema.Struct({
    conversation_id: Schema.String,
    step_index: Schema.Number,
    state: Schema.String,
    step_type: Schema.String,
    tool_name: Schema.optional(Schema.NullOr(Schema.String)),
    duration_seconds: Schema.optional(Schema.NullOr(Schema.Number)),
    text_delta: Schema.optional(Schema.String),
  }),
});

const AgyResultEvent = Schema.Struct({
  event: Schema.Literal("result"),
  result: Schema.Struct({
    conversation_id: Schema.String,
    status: Schema.String,
    response: Schema.optional(Schema.String),
    usage: Schema.optional(
      Schema.Struct({
        input_tokens: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
        output_tokens: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
        thinking_tokens: Schema.optional(
          Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
        ),
        cache_read_tokens: Schema.optional(
          Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
        ),
        total_tokens: Schema.optional(
          Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
        ),
      }),
    ),
  }),
});

export const AgyStreamEvent = Schema.Union([AgyInitEvent, AgyStepUpdateEvent, AgyResultEvent]);
export type AgyStreamEvent = typeof AgyStreamEvent.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(AgyStreamEvent));

export function decodeAgyStreamLine(line: string): AgyStreamEvent | undefined {
  return Option.getOrUndefined(decodeLine(line));
}

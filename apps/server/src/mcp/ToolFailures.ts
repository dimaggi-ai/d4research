// The MCP result of a failed tool call keeps the failure's message and drops its code. So the
// code travels beside the result: the handler leaves it in the call's cell for analytics.
import { OrchestratorMcpFailure } from "@d4research/contracts";
import * as Context from "effect/Context";
import * as Schema from "effect/Schema";

/** One tool call's declared failure code, written by its handler. */
export const ToolCallFailure = Context.Reference<{ code?: string } | undefined>(
  "t3/mcp/ToolCallFailure",
  { defaultValue: () => undefined },
);

const isOrchestratorFailure = Schema.is(OrchestratorMcpFailure);

/**
 * Where an error whose tag covers several causes declares a finer closed code. The getter must
 * pick from a fixed list in the source, never build the code from a value.
 */
export const FailureCode: unique symbol = Symbol.for("t3/mcp/FailureCode");

/**
 * A declared failure's closed code: the orchestrator's `code`, else the code the error declares
 * under `FailureCode`, else its tag. Any other field can hold a value, so none is read.
 */
export const declaredFailureCode = (error: unknown) => {
  if (isOrchestratorFailure(error)) return error.code;
  if (typeof error === "object" && error !== null && FailureCode in error) {
    const code = error[FailureCode];
    if (typeof code === "string") return code;
  }
  const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : null;
  return typeof tag === "string" ? tag : undefined;
};

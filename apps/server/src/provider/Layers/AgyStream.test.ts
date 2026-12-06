import { describe, expect, it } from "@effect/vitest";

import { decodeAgyStreamLine } from "./AgyStream.ts";

describe("decodeAgyStreamLine", () => {
  it("decodes assistant text deltas and terminal usage", () => {
    expect(
      decodeAgyStreamLine(
        JSON.stringify({
          event: "step_update",
          step_update: {
            conversation_id: "conversation-1",
            step_index: 2,
            state: "ACTIVE",
            step_type: "agent_response",
            text_delta: "hello",
          },
        }),
      ),
    ).toMatchObject({
      event: "step_update",
      step_update: { step_type: "agent_response", text_delta: "hello" },
    });
    for (const usage of [
      undefined,
      {
        input_tokens: 120,
        output_tokens: 30,
        thinking_tokens: 10,
        cache_read_tokens: 20,
        total_tokens: 150,
      },
    ]) {
      const result = {
        conversation_id: "conversation-1",
        status: "SUCCESS",
        response: "ok",
        ...(usage ? { usage } : {}),
      };
      expect(decodeAgyStreamLine(JSON.stringify({ event: "result", result }))).toEqual({
        event: "result",
        result,
      });
    }
  });

  it("rejects non-protocol output", () => {
    expect(decodeAgyStreamLine("not-json")).toBeUndefined();
  });
});

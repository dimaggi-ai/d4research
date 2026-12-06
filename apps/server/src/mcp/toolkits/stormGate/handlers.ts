import * as Effect from "effect/Effect";
import * as Service from "../../../storm-gate/StormGateService.ts";
import * as Access from "../../McpToolAccess.ts";
import { StormGateToolkit } from "./tools.ts";
export const layer = Access.toLayer(
  StormGateToolkit,
  Effect.gen(function* () {
    const service = yield* Service.StormGateAgent;
    return {
      knowledge_search: Access.reads((input) => service.search(input)),
      knowledge_read: Access.reads((input) => service.readSource(input)),
      knowledge_fact: Access.reads((input) => service.getFact(input)),
      knowledge_propose_page: Access.writesWithCapability((input) => service.proposePage(input)),
      knowledge_propose_memory: Access.writesWithCapability((input) =>
        service.proposeMemory(input),
      ),
    } satisfies Access.Handlers<typeof StormGateToolkit.tools>;
  }),
);

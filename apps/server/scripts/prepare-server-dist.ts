// oxlint-disable effecttsgo/node-builtin-import -- carried over from the fork's Effect language-service suppression
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { prepareServerBuildDirectory } from "./server-build-artifacts.ts";

const serverDirectory = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);
await prepareServerBuildDirectory(serverDirectory);

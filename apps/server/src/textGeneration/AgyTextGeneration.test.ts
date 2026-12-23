import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AgySettings } from "@d4research/contracts/settings";
import { ProviderInstanceId } from "@d4research/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { makeAgyTextGeneration } from "./AgyTextGeneration.ts";

const settingsFrom = Schema.decodeSync(AgySettings);

it.layer(NodeServices.layer)("Agy text generation", (it) => {
  it.effect.each(["default", " DeFaUlT ", "gemini-test"])(
    "decodes a review guide from the CLI JSON envelope with %s",
    (model) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped();
        const binaryPath = path.join(cwd, "agy");
        yield* fs.writeFileString(
          binaryPath,
          `#!/usr/bin/env node
const args = process.argv.slice(2);
const expected = ${JSON.stringify(model.trim().toLowerCase() === "default" ? [] : ["--model", model])};
const index = args.indexOf("--model");
if (expected.length ? index < 0 || args[index + 1] !== expected[1] : index >= 0) throw new Error("Unexpected model arguments");
process.stdout.write('{"status":"SUCCESS","response":{"stops":[],"transcription":"Fixed transcript"}}');
`,
        );
        yield* fs.chmod(binaryPath, 0o755);
        const service = yield* makeAgyTextGeneration(settingsFrom({ binaryPath }));
        const result = yield* service.generateReviewGuide({
          cwd,
          projectCwd: cwd,
          modelSelection: { instanceId: ProviderInstanceId.make("agy"), model },
          number: 1,
          title: "Fix transport",
          description: "",
          baseBranch: "main",
          baseCommit: "abc123",
          settledReview: "",
        });
        assert.deepEqual(result, { stops: [] });
        assert.deepEqual(
          yield* service.generateTranscriptionPostProcessing({
            cwd: cwd,
            modelSelection: { instanceId: ProviderInstanceId.make("agy"), model },
            prompt: "Fix this transcript",
          }),
          { transcription: "Fixed transcript" },
        );
      }),
  );
});

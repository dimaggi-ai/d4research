import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Apns from "../notifications/Apns.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { authLocationFlags, type CliAuthLocationFlags, resolveCliAuthConfig } from "./config.ts";

const run = Effect.fn("apns.run")(function* <A, E>(
  flags: CliAuthLocationFlags,
  operation: (service: Apns.Apns["Service"]) => Effect.Effect<A, E>,
) {
  const logLevel = yield* GlobalFlag.LogLevel;
  const config = yield* resolveCliAuthConfig(flags, logLevel);
  return yield* Effect.gen(function* () {
    return yield* operation(yield* Apns.Apns);
  }).pipe(
    Effect.provide(
      Apns.layer().pipe(
        Layer.provide(SqlitePersistence.layerCliConfig),
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ServerConfig.layer(config)),
      ),
    ),
  );
});

export const apnsCommand = Command.make("apns").pipe(
  Command.withDescription("Configure direct Apple push notifications for this environment."),
  Command.withSubcommands([
    Command.make("status", { ...authLocationFlags }).pipe(
      Command.withDescription(
        "Show push configuration, device count, and the last delivery error.",
      ),
      Command.withHandler((flags) =>
        run(flags, (service) =>
          service.status.pipe(Effect.flatMap((result) => Console.log(JSON.stringify(result)))),
        ),
      ),
    ),
    Command.make("configure", {
      ...authLocationFlags,
      keyFile: Flag.String("key-file").pipe(
        Flag.withDescription("Path to the Apple APNs .p8 signing key."),
      ),
      keyId: Flag.String("key-id").pipe(Flag.withDescription("The 10-character Apple key ID.")),
      teamId: Flag.String("team-id").pipe(
        Flag.withDefault("CR2PTQ345T"),
        Flag.withDescription("The Apple developer team ID."),
      ),
    }).pipe(
      Command.withDescription(
        "Store an APNs signing key in this environment's private secret store.",
      ),
      Command.withHandler((flags) =>
        run(flags, (service) =>
          service.configure(flags).pipe(Effect.andThen(Console.log("APNs key configured."))),
        ),
      ),
    ),
    Command.make("test", { ...authLocationFlags }).pipe(
      Command.withDescription("Send a test alert to every registered iOS device."),
      Command.withHandler((flags) =>
        run(flags, (service) =>
          service.test.pipe(Effect.flatMap((result) => Console.log(JSON.stringify(result)))),
        ),
      ),
    ),
    Command.make("disable", { ...authLocationFlags }).pipe(
      Command.withDescription("Remove the APNs signing key and stop server push notifications."),
      Command.withHandler((flags) =>
        run(flags, (service) =>
          service.disable.pipe(Effect.andThen(Console.log("APNs push disabled."))),
        ),
      ),
    ),
  ]),
);

// oxlint-disable effecttsgo/node-builtin-import -- `node:crypto` names the backup of an undecryptable catalog by its content.
import * as NodeCrypto from "node:crypto";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionTarget,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionTarget,
} from "@d4research/client-runtime/connection";
import {
  ConnectionCatalogDocument as RuntimeConnectionCatalogDocument,
  type ConnectionCatalogDocument as RuntimeConnectionCatalogDocumentType,
} from "@d4research/client-runtime/platform";
import type { PersistedSavedEnvironmentRecord } from "@d4research/contracts/ipc";
import { fromLenientJson } from "@d4research/shared/schemaJson";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import * as DesktopSavedEnvironments from "../settings/DesktopSavedEnvironments.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { decryptLocalCatalog, encryptLocalCatalog } from "./localCatalogEncryption.ts";

const EncryptedConnectionCatalogDocument = Schema.Struct({
  version: Schema.Literal(1),
  encryptedCatalog: Schema.String,
  encryption: Schema.optionalKey(Schema.Literal("aes-256-gcm")),
});
type EncryptedConnectionCatalogDocument = typeof EncryptedConnectionCatalogDocument.Type;

const EncryptedConnectionCatalogDocumentJson = fromLenientJson(EncryptedConnectionCatalogDocument);
const decodeEncryptedConnectionCatalogDocumentJson = Schema.decodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const encodeEncryptedConnectionCatalogDocumentJson = Schema.encodeEffect(
  EncryptedConnectionCatalogDocumentJson,
);
const RuntimeConnectionCatalogDocumentJson = Schema.fromJsonString(
  RuntimeConnectionCatalogDocument,
);
const encodeRuntimeConnectionCatalogDocumentJson = Schema.encodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);
const decodeRuntimeConnectionCatalogDocumentJson = Schema.decodeEffect(
  RuntimeConnectionCatalogDocumentJson,
);

const DesktopConnectionCatalogStoreWriteOperation = Schema.Literals([
  "create-temporary-file-name",
  "encode-document",
  "create-directory",
  "write-temporary-file",
  "replace-catalog-file",
  "preserve-undecryptable-catalog",
  "keep-unreadable-catalog",
]);

const DesktopConnectionCatalogStoreMigrationOperation = Schema.Literals([
  "read-legacy-registry",
  "read-legacy-secret",
  "encode-catalog",
  "persist-catalog",
]);

const DesktopConnectionCatalogStoreProtectionOperation = Schema.Literals([
  "check-encryption-availability",
  "encrypt-catalog",
  "decrypt-catalog",
  "read-local-key",
  "create-local-key",
]);

export class DesktopConnectionCatalogStoreWriteError extends Schema.TaggedError<DesktopConnectionCatalogStoreWriteError>()(
  "DesktopConnectionCatalogStoreWriteError",
  {
    operation: DesktopConnectionCatalogStoreWriteOperation,
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog write failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopConnectionCatalogStoreDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDecodeError>()(
  "DesktopConnectionCatalogStoreDecodeError",
  {
    resource: Schema.Literal("encryptedCatalog"),
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode ${this.resource} for the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreReadError extends Schema.TaggedError<DesktopConnectionCatalogStoreReadError>()(
  "DesktopConnectionCatalogStoreReadError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to read the desktop connection catalog at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreDocumentDecodeError extends Schema.TaggedError<DesktopConnectionCatalogStoreDocumentDecodeError>()(
  "DesktopConnectionCatalogStoreDocumentDecodeError",
  {
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to decode the desktop connection catalog document at ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreMigrationError extends Schema.TaggedError<DesktopConnectionCatalogStoreMigrationError>()(
  "DesktopConnectionCatalogStoreMigrationError",
  {
    operation: DesktopConnectionCatalogStoreMigrationOperation,
    catalogPath: Schema.String,
    environmentId: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const environment =
      this.environmentId === undefined ? "" : ` for environment ${this.environmentId}`;
    return `Legacy desktop saved-environment migration failed during ${this.operation}${environment} into ${this.catalogPath}.`;
  }
}

export class DesktopConnectionCatalogStoreProtectionError extends Schema.TaggedError<DesktopConnectionCatalogStoreProtectionError>()(
  "DesktopConnectionCatalogStoreProtectionError",
  {
    operation: DesktopConnectionCatalogStoreProtectionOperation,
    catalogPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop connection catalog protection failed during ${this.operation} at ${this.catalogPath}.`;
  }
}

const isCatalogProtectionError = Schema.is(DesktopConnectionCatalogStoreProtectionError);

export class DesktopConnectionCatalogStore extends Context.Service<
  DesktopConnectionCatalogStore,
  {
    readonly get: Effect.Effect<
      Option.Option<string>,
      | DesktopConnectionCatalogStoreReadError
      | DesktopConnectionCatalogStoreDocumentDecodeError
      | DesktopConnectionCatalogStoreDecodeError
      | DesktopConnectionCatalogStoreMigrationError
      | DesktopConnectionCatalogStoreProtectionError
      | DesktopConnectionCatalogStoreWriteError
    >;
    readonly clear: Effect.Effect<void>;
    readonly set: (
      catalog: string,
    ) => Effect.Effect<
      boolean,
      DesktopConnectionCatalogStoreWriteError | DesktopConnectionCatalogStoreProtectionError
    >;
  }
>()("@d4research/desktop/app/DesktopConnectionCatalogStore") {}

function decodeSecretBytes(
  catalogPath: string,
  encoded: string,
): Effect.Effect<Uint8Array, DesktopConnectionCatalogStoreDecodeError> {
  return Effect.fromResult(Base64.decode(encoded)).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreDecodeError({
          resource: "encryptedCatalog",
          catalogPath,
          cause,
        }),
    ),
  );
}

const readDocument = (fileSystem: FileSystem.FileSystem, catalogPath: string) =>
  fileSystem.readFileString(catalogPath).pipe(
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed<string | null>(null)
        : Effect.fail(
            new DesktopConnectionCatalogStoreReadError({
              catalogPath,
              cause: error,
            }),
          ),
    ),
    Effect.flatMap((raw) =>
      raw === null
        ? Effect.succeedNone
        : decodeEncryptedConnectionCatalogDocumentJson(raw).pipe(
            Effect.map((document) => ({ document, raw })),
            Effect.asSome,
            Effect.mapError(
              (cause) =>
                new DesktopConnectionCatalogStoreDocumentDecodeError({
                  catalogPath,
                  cause,
                }),
            ),
          ),
    ),
  );

const writeDocument = Effect.fn("desktop.connectionCatalogStore.writeDocument")(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly catalogPath: string;
  readonly contents: string;
  readonly suffix: string;
}): Effect.fn.Return<void, DesktopConnectionCatalogStoreWriteError> {
  const directory = input.path.dirname(input.catalogPath);
  const tempPath = `${input.catalogPath}.${process.pid}.${input.suffix}.tmp`;
  yield* input.fileSystem.makeDirectory(directory, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreWriteError({
          operation: "create-directory",
          path: directory,
          cause,
        }),
    ),
  );
  yield* Effect.gen(function* () {
    yield* input.fileSystem
      .writeFileString(tempPath, input.contents, { mode: 0o600, flag: "wx" })
      .pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreWriteError({
              operation: "write-temporary-file",
              path: tempPath,
              cause,
            }),
        ),
      );
    yield* input.fileSystem.rename(tempPath, input.catalogPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "replace-catalog-file",
            path: input.catalogPath,
            cause,
          }),
      ),
    );
  }).pipe(
    Effect.ensuring(
      input.fileSystem.remove(tempPath, { force: true }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not remove a temporary connection catalog file.", {
            tempPath,
            error,
          }),
        ),
      ),
    ),
  );
});

function connectionId(prefix: "bearer" | "ssh", environmentId: string): string {
  return `${prefix}:${environmentId}`;
}

const migrateSavedEnvironmentRecords = Effect.fn(
  "desktop.connectionCatalogStore.migrateSavedEnvironmentRecords",
)(function* (
  records: readonly PersistedSavedEnvironmentRecord[],
  savedEnvironments: DesktopSavedEnvironments.DesktopSavedEnvironments["Service"],
  catalogPath: string,
): Effect.fn.Return<
  RuntimeConnectionCatalogDocumentType,
  DesktopConnectionCatalogStoreMigrationError
> {
  const targets: Array<RuntimeConnectionCatalogDocumentType["targets"][number]> = [];
  const profiles: Array<RuntimeConnectionCatalogDocumentType["profiles"][number]> = [];
  const credentials: Array<RuntimeConnectionCatalogDocumentType["credentials"][number]> = [];

  for (const record of records) {
    if (record.relayManaged !== undefined) {
      targets.push(
        new RelayConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
        }),
      );
      continue;
    }

    if (record.desktopSsh !== undefined) {
      const id = connectionId("ssh", record.environmentId);
      targets.push(
        new SshConnectionTarget({
          environmentId: record.environmentId,
          label: record.label,
          connectionId: id,
        }),
      );
      profiles.push(
        new SshConnectionProfile({
          connectionId: id,
          environmentId: record.environmentId,
          label: record.label,
          target: record.desktopSsh,
        }),
      );
      continue;
    }

    const id = connectionId("bearer", record.environmentId);
    targets.push(
      new BearerConnectionTarget({
        environmentId: record.environmentId,
        label: record.label,
        connectionId: id,
      }),
    );
    profiles.push(
      new BearerConnectionProfile({
        connectionId: id,
        environmentId: record.environmentId,
        label: record.label,
        httpBaseUrl: record.httpBaseUrl,
        wsBaseUrl: record.wsBaseUrl,
      }),
    );
    const token = yield* savedEnvironments.getSecret(record.environmentId).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "read-legacy-secret",
            catalogPath,
            environmentId: record.environmentId,
            cause,
          }),
      ),
    );
    if (Option.isSome(token)) {
      credentials.push({
        connectionId: id,
        credential: new BearerConnectionCredential({ token: token.value }),
      });
    }
  }

  return {
    schemaVersion: 1,
    targets,
    profiles,
    credentials,
    remoteDpopTokens: [],
    disabledEnvironmentIds: [],
    pinnedEnvironmentIds: [],
  };
});

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const random = yield* SecureRandom.SecureRandom;
  const savedEnvironments = yield* DesktopSavedEnvironments.DesktopSavedEnvironments;
  const catalogPath = path.join(environment.stateDir, "connection-catalog.json");
  // Preserve inaccessible Keychain catalogs for an explicitly opted-in migration later.
  const localCatalogPath = path.join(environment.stateDir, "connection-catalog.local.json");
  const keyDirectory = path.join(environment.stateDir, "local-secrets");
  const keyPath = path.join(keyDirectory, "connection-catalog.key");
  const encryptionAvailable = safeStorage.isEncryptionAvailable.pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreProtectionError({
          operation: "check-encryption-availability",
          catalogPath,
          cause,
        }),
    ),
  );

  const readLocalKey = Effect.gen(function* () {
    const key = yield* fileSystem.readFile(keyPath);
    if (key.length !== 32) {
      return yield* new DesktopConnectionCatalogStoreProtectionError({
        operation: "read-local-key",
        catalogPath: localCatalogPath,
        cause: new Error("Local connection encryption key has an invalid length."),
      });
    }
    yield* fileSystem.chmod(keyPath, 0o600);
    return key;
  }).pipe(
    Effect.mapError((cause) =>
      isCatalogProtectionError(cause)
        ? cause
        : new DesktopConnectionCatalogStoreProtectionError({
            operation: "read-local-key",
            catalogPath: localCatalogPath,
            cause,
          }),
    ),
  );

  const createLocalKey = Effect.gen(function* () {
    yield* fileSystem.makeDirectory(keyDirectory, { recursive: true });
    yield* fileSystem.chmod(keyDirectory, 0o700);
    if (yield* fileSystem.exists(keyPath)) return yield* readLocalKey;
    if (yield* fileSystem.exists(localCatalogPath)) {
      return yield* new DesktopConnectionCatalogStoreProtectionError({
        operation: "read-local-key",
        catalogPath: localCatalogPath,
        cause: new Error("The key for the existing local connection catalog is missing."),
      });
    }
    const key = yield* random.randomBytes(32);
    const suffix = yield* random.uuidV4();
    const temporary = path.join(keyDirectory, `${suffix}.tmp`);
    return yield* Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fileSystem.open(temporary, { flag: "wx", mode: 0o600 });
          yield* file.writeAll(key);
          yield* file.sync;
        }),
      );
      // Publish only a complete key, without replacing one created by another process.
      yield* fileSystem.link(temporary, keyPath).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.void,
        ),
      );
      return yield* readLocalKey;
    }).pipe(Effect.ensuring(fileSystem.remove(temporary, { force: true }).pipe(Effect.ignore)));
  }).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopConnectionCatalogStoreProtectionError({
          operation: "create-local-key",
          catalogPath: localCatalogPath,
          cause,
        }),
    ),
  );

  const writeLocalCatalog = Effect.fn("desktop.connectionCatalogStore.writeLocalCatalog")(
    function* (catalog: string) {
      const key = yield* createLocalKey;
      const nonce = yield* random.randomBytes(12).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreProtectionError({
              operation: "encrypt-catalog",
              catalogPath: localCatalogPath,
              cause,
            }),
        ),
      );
      const encryptedCatalog = Base64.encode(
        yield* Effect.try({
          try: () => encryptLocalCatalog(catalog, key, nonce),
          catch: (cause) =>
            new DesktopConnectionCatalogStoreProtectionError({
              operation: "encrypt-catalog",
              catalogPath: localCatalogPath,
              cause,
            }),
        }),
      );
      const encoded = yield* encodeEncryptedConnectionCatalogDocumentJson({
        version: 1,
        encryption: "aes-256-gcm",
        encryptedCatalog,
      }).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreWriteError({
              operation: "encode-document",
              path: localCatalogPath,
              cause,
            }),
        ),
      );
      const suffix = yield* random.uuidV4().pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreWriteError({
              operation: "create-temporary-file-name",
              path: localCatalogPath,
              cause,
            }),
        ),
      );
      yield* writeDocument({
        fileSystem,
        path,
        catalogPath: localCatalogPath,
        contents: `${encoded}\n`,
        suffix,
      });
    },
  );

  const decryptLocalDocument = Effect.fn("desktop.connectionCatalogStore.decryptLocalDocument")(
    function* (document: EncryptedConnectionCatalogDocument) {
      if (document.encryption !== "aes-256-gcm") {
        return yield* new DesktopConnectionCatalogStoreDocumentDecodeError({
          catalogPath: localCatalogPath,
          cause: new Error("Unsupported local connection encryption format."),
        });
      }
      const key = yield* readLocalKey;
      const encrypted = yield* decodeSecretBytes(localCatalogPath, document.encryptedCatalog);
      return yield* Effect.try({
        try: () => decryptLocalCatalog(encrypted, key),
        catch: (cause) =>
          new DesktopConnectionCatalogStoreProtectionError({
            operation: "decrypt-catalog",
            catalogPath: localCatalogPath,
            cause,
          }),
      });
    },
  );

  // A local catalog this build cannot decrypt or decode may still hold saved environments and
  // credentials, so a save copies it aside instead of destroying it.
  const keepUnreadableLocalCatalog = Effect.gen(function* () {
    const readable = yield* readDocument(fileSystem, localCatalogPath).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed(true),
          onSome: ({ document }) =>
            decryptLocalDocument(document).pipe(
              Effect.flatMap(decodeRuntimeConnectionCatalogDocumentJson),
              Effect.as(true),
            ),
        }),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (readable) {
      return;
    }
    const keptPath = `${localCatalogPath}.unreadable-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem.copyFile(localCatalogPath, keptPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "keep-unreadable-catalog",
            path: keptPath,
            cause,
          }),
      ),
    );
    yield* Effect.logWarning("Kept an unreadable connection catalog before replacing it.", {
      keptPath,
    });
  });

  // An unreadable catalog may still hold another build's saved environments and credentials.
  const keepUnreadableCatalogFile = Effect.gen(function* () {
    const keptPath = `${catalogPath}.unreadable-${yield* Clock.currentTimeMillis}`;
    yield* fileSystem.copyFile(catalogPath, keptPath).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "keep-unreadable-catalog",
            path: keptPath,
            cause,
          }),
      ),
    );
    yield* Effect.logWarning("Kept an unreadable connection catalog before replacing it.", {
      keptPath,
    });
  });

  const writeCatalog = Effect.fn("desktop.connectionCatalogStore.writeCatalog")(function* (
    catalog: string,
  ) {
    const encryptedCatalog = Base64.encode(
      yield* safeStorage.encryptString(catalog).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreProtectionError({
              operation: "encrypt-catalog",
              catalogPath,
              cause,
            }),
        ),
      ),
    );
    const encoded = yield* encodeEncryptedConnectionCatalogDocumentJson({
      version: 1,
      encryptedCatalog,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreWriteError({
            operation: "encode-document",
            path: catalogPath,
            cause,
          }),
      ),
    );
    const suffix = (yield* random.uuidV4()).replace(/-/g, "");
    yield* writeDocument({
      fileSystem,
      path,
      catalogPath,
      contents: `${encoded}\n`,
      suffix,
    });
  });

  // Electron regenerates its key when the OS keyring entry is lost, orphaning the catalog for
  // good. Read it as empty so the user can reconnect, but keep a copy first: the catalog stays
  // in place until the next save replaces it, and the content-derived name keeps repeated and
  // concurrent reads to one backup.
  const preserveUndecryptableCatalog = Effect.fn(
    "desktop.connectionCatalogStore.preserveUndecryptableCatalog",
  )(function* (
    contents: string,
    encryptedCatalog: Uint8Array,
    decryptError: ElectronSafeStorage.ElectronSafeStorageDecryptError,
  ) {
    const digest = NodeCrypto.createHash("sha256").update(encryptedCatalog).digest("hex");
    const backupPath = `${catalogPath}.${digest}.undecryptable`;
    const preserveError = (cause: unknown) =>
      new DesktopConnectionCatalogStoreWriteError({
        operation: "preserve-undecryptable-catalog",
        path: backupPath,
        cause,
      });
    if (!(yield* fileSystem.exists(backupPath).pipe(Effect.mapError(preserveError)))) {
      const suffix = (yield* random.uuidV4()).replace(/-/g, "");
      // Back up the document that failed to decrypt, not the file at `catalogPath`: a
      // concurrent `set` may already have replaced it.
      yield* writeDocument({ fileSystem, path, catalogPath: backupPath, contents, suffix }).pipe(
        Effect.mapError(preserveError),
      );
      yield* Effect.logWarning(
        "The desktop connection catalog can no longer be decrypted; starting a new one.",
        { catalogPath, backupPath, reason: decryptError._tag },
      );
    }
  });

  const decryptDocument = Effect.fn("desktop.connectionCatalogStore.decryptDocument")(
    function* (snapshot: {
      readonly document: EncryptedConnectionCatalogDocument;
      readonly raw: string;
    }) {
      const encryptedCatalog = yield* decodeSecretBytes(
        catalogPath,
        snapshot.document.encryptedCatalog,
      );
      return yield* safeStorage.decryptString(encryptedCatalog).pipe(
        Effect.asSome,
        Effect.catchTags({
          ElectronSafeStorageDecryptError: (error) =>
            preserveUndecryptableCatalog(snapshot.raw, encryptedCatalog, error).pipe(
              Effect.as(Option.none<string>()),
            ),
        }),
      );
    },
  );

  const keepUnreadableCatalog = readDocument(fileSystem, catalogPath).pipe(
    Effect.flatMap(Option.match({ onNone: () => Effect.succeedNone, onSome: decryptDocument })),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (catalog) =>
          decodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(Effect.asVoid),
      }),
    ),
    Effect.catchTags({
      DesktopConnectionCatalogStoreReadError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDocumentDecodeError: () => keepUnreadableCatalogFile,
      DesktopConnectionCatalogStoreDecodeError: () => keepUnreadableCatalogFile,
      SchemaError: () => keepUnreadableCatalogFile,
    }),
  );

  const migrateLegacyCatalog = Effect.gen(function* () {
    if (!(yield* encryptionAvailable)) {
      return Option.none<string>();
    }
    const records = yield* savedEnvironments.getRegistry.pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "read-legacy-registry",
            catalogPath,
            cause,
          }),
      ),
    );
    if (records.length === 0) {
      return Option.none<string>();
    }
    const catalog = yield* migrateSavedEnvironmentRecords(records, savedEnvironments, catalogPath);
    const encoded = yield* encodeRuntimeConnectionCatalogDocumentJson(catalog).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "encode-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    yield* writeCatalog(encoded).pipe(
      Effect.mapError(
        (cause) =>
          new DesktopConnectionCatalogStoreMigrationError({
            operation: "persist-catalog",
            catalogPath,
            cause,
          }),
      ),
    );
    return Option.some(encoded);
  });

  return DesktopConnectionCatalogStore.of({
    get: Effect.gen(function* () {
      const local = yield* readDocument(fileSystem, localCatalogPath);
      if (Option.isSome(local)) {
        return Option.some(yield* decryptLocalDocument(local.value.document));
      }
      const document = yield* readDocument(fileSystem, catalogPath);
      if (Option.isNone(document)) {
        return yield* migrateLegacyCatalog;
      }
      if (!(yield* encryptionAvailable)) {
        return Option.none<string>();
      }
      return yield* decryptDocument(document.value);
    }).pipe(Effect.withSpan("desktop.connectionCatalogStore.get")),
    set: Effect.fn("desktop.connectionCatalogStore.set")(function* (catalog) {
      const localExists = yield* fileSystem.exists(localCatalogPath).pipe(
        Effect.mapError(
          (cause) =>
            new DesktopConnectionCatalogStoreWriteError({
              operation: "replace-catalog-file",
              path: localCatalogPath,
              cause,
            }),
        ),
      );
      if (localExists || !(yield* encryptionAvailable)) {
        yield* keepUnreadableLocalCatalog;
        yield* writeLocalCatalog(catalog);
      } else {
        yield* keepUnreadableCatalog;
        yield* writeCatalog(catalog);
      }
      return true;
    }),
    clear: Effect.all(
      [
        fileSystem.remove(localCatalogPath, { force: true }),
        fileSystem.remove(catalogPath, { force: true }),
      ],
      { discard: true },
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not clear the desktop connection catalog.", {
          catalogPath,
          error,
        }),
      ),
      Effect.withSpan("desktop.connectionCatalogStore.clear"),
    ),
  });
});

export const layer = Layer.effect(DesktopConnectionCatalogStore, make);

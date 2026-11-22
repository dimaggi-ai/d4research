import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ApnsDeviceId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export const ApnsRegistration = Schema.Struct({
  deviceId: ApnsDeviceId,
  deviceToken: Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{64,512}$/)),
  topic: Schema.Literals([
    "ai.dimaggi.d4research",
    "ai.dimaggi.d4research.dev",
    "ai.dimaggi.d4research.preview",
  ]),
  environment: Schema.Literals(["sandbox", "production"]),
  environmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type ApnsRegistration = typeof ApnsRegistration.Type;

export const ApnsStatus = Schema.Struct({
  configured: Schema.Boolean,
  registeredDeviceCount: NonNegativeInt,
  lastError: Schema.NullOr(
    Schema.Struct({
      status: NonNegativeInt,
      reason: TrimmedNonEmptyString,
      occurredAt: NonNegativeInt,
    }),
  ),
});
export type ApnsStatus = typeof ApnsStatus.Type;

export class ApnsError extends Schema.TaggedError<ApnsError>()("ApnsError", {
  operation: Schema.Literals(["storage", "configuration", "send", "authorization"]),
}) {
  override get message(): string {
    return `APNs ${this.operation} failed.`;
  }
}

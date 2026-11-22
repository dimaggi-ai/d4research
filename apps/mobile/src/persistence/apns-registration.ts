import * as Effect from "effect/Effect";

import { runtime } from "../lib/runtime";
import { MobileSecureStorage } from "./mobile-secure-storage";

const registrationKey = (environmentId: string) =>
  `t3code.apns-registration.${Array.from(environmentId, (character) => character.codePointAt(0)!.toString(16)).join("-")}`;

export const hasApnsRegistration = (environmentId: string) =>
  runtime.runPromise(
    MobileSecureStorage.pipe(
      Effect.flatMap((storage) => storage.getItem(registrationKey(environmentId))),
      Effect.map((value) => value === "1"),
    ),
  );

export const setHasApnsRegistration = (environmentId: string, registered: boolean) =>
  runtime.runPromise(
    MobileSecureStorage.pipe(
      Effect.flatMap((storage) =>
        registered
          ? storage.setItem(registrationKey(environmentId), "1")
          : storage.removeItem(registrationKey(environmentId)),
      ),
    ),
  );

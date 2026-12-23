import type { AuthClientPresentationMetadata } from "@d4research/contracts/auth";
import { Platform } from "react-native";

export function authClientMetadata(appVersion?: string): AuthClientPresentationMetadata {
  return {
    label: "d4research Mobile",
    deviceType: "mobile",
    ...(Platform.OS === "ios" ? { os: "iOS" } : Platform.OS === "android" ? { os: "Android" } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
}

import { requireOptionalNativeModule } from "expo";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

interface T3PromptTidyModule {
  isAvailable(): boolean;
  tidy(text: string, instructions: string): Promise<string>;
}

// iOS only. Android, older iOS, and devices without Apple Intelligence have no
// on-device model, so callers hide the feature when this is null.
const nativeModule = requireOptionalNativeModule<T3PromptTidyModule>("T3PromptTidy");

function isPromptTidyAvailable(): boolean {
  try {
    return nativeModule?.isAvailable() ?? false;
  } catch {
    return false;
  }
}

/**
 * Whether the Apple Intelligence model is ready. It can still be downloading or
 * be turned off in the Settings app, so this rechecks whenever the app returns
 * to the foreground.
 */
export function usePromptTidyAvailability(): boolean {
  const [available, setAvailable] = useState(isPromptTidyAvailable);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Availability changes when the app returns to the foreground.
  useEffect(() => {
    if (!nativeModule) return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") setAvailable(isPromptTidyAvailable());
    });
    return () => subscription.remove();
  }, []);
  return available;
}

export function respondWithOnDeviceModel(prompt: string, instructions: string): Promise<string> {
  if (!nativeModule) return Promise.reject(new Error("Apple Intelligence is not available."));
  return nativeModule.tidy(prompt, instructions);
}

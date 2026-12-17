import { GTProvider } from "gt-react";
import { useSyncExternalStore, type ReactNode } from "react";

import { getFormattingLocale, subscribeI18n } from "./runtime";

export function useFormattingLocale(): string | undefined {
  // The server snapshot lets static markup (tests, previews) read the same locale.
  return useSyncExternalStore(subscribeI18n, getFormattingLocale, getFormattingLocale);
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return <GTProvider>{children}</GTProvider>;
}

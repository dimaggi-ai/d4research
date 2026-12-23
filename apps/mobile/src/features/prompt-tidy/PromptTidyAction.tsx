import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { SymbolView } from "../../components/ui/AppSymbol";
import { mobilePreferencesAtom } from "../../state/preferences";
import { respondWithOnDeviceModel, usePromptTidyAvailability } from "./nativePromptTidy";
import { PROMPT_TIDY_MAX_CHARS, tidyPrompt } from "./promptTidy";

/**
 * Tidies the composer draft in place with the on-device model. The rewrite
 * lands in the draft for review before sending, and Undo restores the original
 * until the draft is edited, sent, or swapped for another one.
 */
export function usePromptTidy(
  draftKey: string,
  draft: string,
  onChangeDraft: (value: string) => void,
) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const enabled =
    AsyncResult.isSuccess(preferences) && preferences.value.promptTidyEnabled === true;
  const available = usePromptTidyAvailability();
  const [busy, setBusy] = useState(false);
  const [lastTidy, setLastTidy] = useState<{
    readonly draftKey: string;
    readonly before: string;
    readonly after: string;
  } | null>(null);
  if (lastTidy !== null && (lastTidy.draftKey !== draftKey || lastTidy.after !== draft)) {
    setLastTidy(null);
  }
  const currentRef = useRef({ draftKey, draft });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The tidy callback reads the latest draft outside render.
  useEffect(() => {
    currentRef.current = { draftKey, draft };
  }, [draftKey, draft]);

  const tidy = useCallback(async () => {
    const started = currentRef.current;
    setBusy(true);
    const outcome = await tidyPrompt(started.draft, respondWithOnDeviceModel).then(
      (result) => ({ result, error: null }),
      (error: unknown) => ({ result: null, error }),
    );
    setBusy(false);
    if (outcome.result === null) {
      Dialog.alert(
        "Couldn't tidy this draft",
        outcome.error instanceof Error
          ? outcome.error.message
          : "Apple Intelligence did not respond.",
      );
      return;
    }
    const result = outcome.result;
    // The user kept typing or moved to another draft while the model ran.
    const current = currentRef.current;
    if (current.draftKey !== started.draftKey || current.draft !== started.draft) return;
    if (result.kind === "tidied") {
      onChangeDraft(result.text);
      setLastTidy({ draftKey: started.draftKey, before: started.draft, after: result.text });
    } else if (result.kind === "too-long") {
      Dialog.alert(
        "Draft too long to tidy",
        `Apple Intelligence can tidy drafts up to ${PROMPT_TIDY_MAX_CHARS.toLocaleString()} characters.`,
      );
    } else if (result.kind === "rejected") {
      Dialog.alert(
        "Draft left unchanged",
        "The rewrite changed code, paths, or references, so your draft was kept as written.",
      );
    }
  }, [onChangeDraft]);

  const undo = useCallback(() => {
    if (lastTidy === null) return;
    onChangeDraft(lastTidy.before);
    setLastTidy(null);
  }, [lastTidy, onChangeDraft]);

  return { visible: enabled && available, busy, canUndo: lastTidy !== null, tidy, undo };
}

export function PromptTidyAction(props: {
  readonly busy: boolean;
  readonly canUndo: boolean;
  readonly onTidy: () => void;
  readonly onUndo: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={props.canUndo ? "Undo tidy" : "Tidy draft with Apple Intelligence"}
      accessibilityRole="button"
      accessibilityState={{ busy: props.busy }}
      className="size-[44px] shrink-0 items-center justify-center active:opacity-70"
      disabled={props.busy}
      onPress={props.canUndo ? props.onUndo : props.onTidy}
    >
      <View className="size-[44px] items-center justify-center">
        {props.busy ? (
          <ActivityIndicator size="small" colorClassName="accent-icon-muted" />
        ) : (
          <SymbolView
            name={
              props.canUndo
                ? "arrow.uturn.backward"
                : { ios: "pencil.and.scribble", android: "edit" }
            }
            size={20}
            weight="regular"
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        )}
      </View>
    </Pressable>
  );
}

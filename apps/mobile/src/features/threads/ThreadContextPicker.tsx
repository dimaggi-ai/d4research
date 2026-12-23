import type { EnvironmentId, ThreadId } from "@d4research/contracts/baseSchemas";
import type { ScopedThreadRef } from "@d4research/contracts/environment";
import type { EnvironmentThreadShell } from "@d4research/client-runtime/state/models";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { listThreadContextCandidates } from "./thread-context-picker-presentation";

/** Visible alternative to @ mentions: pick a thread to attach as composer context. */
export function ThreadContextPicker(props: {
  readonly shells: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentId: EnvironmentId;
  readonly excludeThreadId: ThreadId | null;
  readonly onSelect: (thread: ScopedThreadRef) => void;
  readonly onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const candidates = listThreadContextCandidates(props.shells, {
    environmentId: props.environmentId,
    excludeThreadId: props.excludeThreadId,
    query,
  });
  return (
    <View className="gap-2 rounded-2xl border border-border bg-card p-2">
      <View className="flex-row items-center justify-between px-1">
        <Text className="text-sm font-t3-medium text-foreground">Reference a thread</Text>
        <Pressable
          accessibilityLabel="Close thread picker"
          accessibilityRole="button"
          onPress={props.onClose}
          className="px-2 py-1 active:opacity-70"
        >
          <Text className="text-sm text-foreground-muted">Close</Text>
        </Pressable>
      </View>
      <AppTextInput
        accessibilityLabel="Search threads"
        value={query}
        onChangeText={setQuery}
        placeholder="Search threads"
        autoCapitalize="none"
        autoCorrect={false}
        className="min-h-10 rounded-xl border-continuous bg-card px-3 text-base text-foreground"
      />
      <ScrollView className="max-h-64" keyboardShouldPersistTaps="always">
        {candidates.map((candidate) => (
          <Pressable
            key={candidate.id}
            accessibilityLabel={`Reference thread, ${candidate.label}`}
            accessibilityRole="button"
            onPress={() => props.onSelect(candidate.thread)}
            className="rounded-xl px-2 py-2 active:bg-subtle-strong"
          >
            <Text numberOfLines={1} className="text-base text-foreground">
              {candidate.label}
            </Text>
            <Text className="text-sm text-foreground-muted">Thread</Text>
          </Pressable>
        ))}
        {candidates.length === 0 ? (
          <Text className="px-2 py-3 text-sm text-foreground-muted">
            {query.trim() ? "No matching threads." : "No other threads on this machine yet."}
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}

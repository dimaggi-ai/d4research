import type { EnvironmentId, ProjectId } from "@d4research/contracts/baseSchemas";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { projectMemory } from "../../state/projectMemory";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { validateProjectMemoryDraft, type ProjectMemoryDraft } from "./project-memory-presentation";

const INPUT_CLASS_NAME =
  "min-h-11 min-w-0 flex-1 rounded-xl border-continuous bg-card px-3 text-base text-foreground";

/** Mobile mirror of web ProjectMemorySettings: define the notes every thread in this project receives. */
export function ProjectMemorySection(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly environmentLabel?: string | null;
}) {
  const { environmentId, projectId } = props;
  const query = useEnvironmentQuery(projectMemory.list({ environmentId, input: { projectId } }));
  const read = useAtomCommand(projectMemory.read, { reportFailure: false });
  const save = useAtomCommand(projectMemory.save, { reportFailure: false });
  const remove = useAtomCommand(projectMemory.remove, { reportFailure: false });
  const [draft, setDraft] = useState<ProjectMemoryDraft | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submitDraft = async () => {
    if (!draft) return;
    const validationError = validateProjectMemoryDraft(draft, {
      editing,
      existingNames: query.data?.map((memory) => memory.name) ?? [],
    });
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(true);
    setError(null);
    const result = await save({ environmentId, input: { projectId, ...draft } }).catch(() => null);
    if (result?._tag === "Success") {
      setDraft(null);
      query.refresh();
    } else setError("Could not save memory.");
    setBusy(false);
  };

  return (
    <SettingsSection
      title="Project notes and memory"
      footer="Shared across every thread in this project on this machine. Agents receive names and descriptions on the first message and read full entries only when needed. Do not store secrets."
    >
      <View className="gap-3 p-4">
        {props.environmentLabel ? (
          <Text className="text-sm text-foreground-muted">{props.environmentLabel}</Text>
        ) : null}
        {query.error || error ? (
          <Text className="text-sm text-danger-foreground">{error ?? query.error}</Text>
        ) : null}
        {query.isPending && !query.data ? (
          <Text className="text-sm text-foreground-muted">Loading memories…</Text>
        ) : null}
        {query.data?.length === 0 ? (
          <Text className="text-sm text-foreground-muted">No memories yet.</Text>
        ) : null}
        {query.data?.map((memory) => (
          <View key={memory.name} className="gap-1 border-b border-border-subtle pb-3">
            <View className="flex-row items-start gap-2">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-base text-foreground">{memory.name}</Text>
                <Text className="text-sm text-foreground-muted">{memory.description}</Text>
              </View>
              <Button
                label="Edit"
                tone="text"
                disabled={busy}
                onPress={async () => {
                  setBusy(true);
                  setError(null);
                  const result = await read({
                    environmentId,
                    input: { projectId, name: memory.name },
                  }).catch(() => null);
                  if (result?._tag === "Success") {
                    const { name, description, content } = result.value;
                    setDraft({ name, description, content });
                    setEditing(true);
                  } else setError("Could not read memory.");
                  setBusy(false);
                }}
              />
              <Button
                label="Delete"
                tone="text"
                disabled={busy}
                onPress={() =>
                  Dialog.confirm({
                    title: `Delete ${memory.name}?`,
                    confirmText: "Delete",
                    destructive: true,
                    onConfirm: async () => {
                      setBusy(true);
                      setError(null);
                      const result = await remove({
                        environmentId,
                        input: { projectId, name: memory.name },
                      }).catch(() => null);
                      if (result?._tag === "Success") {
                        if (draft?.name === memory.name) setDraft(null);
                        query.refresh();
                      } else setError("Could not delete memory.");
                      setBusy(false);
                    },
                  })
                }
              />
            </View>
          </View>
        ))}
        {draft ? (
          <View className="gap-3">
            <View className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground-muted">Name</Text>
              <AppTextInput
                accessibilityLabel="Memory name"
                className={INPUT_CLASS_NAME}
                value={draft.name}
                editable={!editing && !busy}
                maxLength={100}
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(name) => setDraft({ ...draft, name })}
              />
            </View>
            <View className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground-muted">
                When to use this memory
              </Text>
              <AppTextInput
                accessibilityLabel="Memory description"
                className={INPUT_CLASS_NAME}
                value={draft.description}
                editable={!busy}
                maxLength={300}
                onChangeText={(description) => setDraft({ ...draft, description })}
              />
            </View>
            <View className="gap-1">
              <Text className="text-sm font-t3-medium text-foreground-muted">Content</Text>
              <AppTextInput
                accessibilityLabel="Memory content"
                className={INPUT_CLASS_NAME}
                value={draft.content}
                editable={!busy}
                maxLength={16_000}
                multiline
                style={{ minHeight: 128, textAlignVertical: "top" }}
                onChangeText={(content) => setDraft({ ...draft, content })}
              />
            </View>
            <View className="flex-row gap-2">
              <Button
                label="Save"
                disabled={busy}
                loading={busy}
                onPress={() => void submitDraft()}
              />
              <Button label="Cancel" tone="text" disabled={busy} onPress={() => setDraft(null)} />
            </View>
          </View>
        ) : (
          <Button
            label="Add memory"
            tone="secondary"
            disabled={busy}
            onPress={() => {
              setDraft({ name: "", description: "", content: "" });
              setEditing(false);
            }}
          />
        )}
      </View>
    </SettingsSection>
  );
}

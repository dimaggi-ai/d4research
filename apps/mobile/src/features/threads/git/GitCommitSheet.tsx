import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { FitSheet } from "../../../components/ui/FitSheet";
import { SheetHeader } from "../../../components/ui/SheetHeader";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, View, Platform } from "react-native";
import { formatDiffCount } from "@d4research/client-runtime/diff-count";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { useEnvironmentQuery } from "../../../state/query";
import {
  gitRepositoryTargetFromRoute,
  type GitRepositoryRouteParams,
} from "../../../state/thread-git-target";
import { useThreadSelection } from "../../../state/use-thread-selection";
import { useSelectedThreadGitActions } from "../../../state/use-selected-thread-git-actions";
import { useSelectedThreadGitState } from "../../../state/use-selected-thread-git-state";
import { useSelectedThreadWorktree } from "../../../state/use-selected-thread-worktree";
import { vcsEnvironment } from "../../../state/vcs";
import { SheetActionButton } from "./gitSheetComponents";

type GitCommitSheetProps = StaticScreenProps<
  {
    readonly environmentId: string;
    readonly threadId: string;
  } & GitRepositoryRouteParams
>;

// The sheet unmounts on submit, but a reopened sheet needs to observe the action settling.
const retainedCommitDraftAtom = Atom.make<
  ReadonlyMap<
    string,
    {
      readonly refName: string | null;
      readonly excluded: ReadonlySet<string>;
      readonly commitMessage: string;
      readonly createdBranch: string | null | undefined;
    }
  >
>(new Map()).pipe(Atom.keepAlive);

export function GitCommitSheet(props: GitCommitSheetProps) {
  const repository = gitRepositoryTargetFromRoute(props.route.params);
  const gt = useGT();
  const navigation = useNavigation();
  const { selectedThread } = useThreadSelection();
  const threadWorktree = useSelectedThreadWorktree();
  const selectedThreadCwd = repository?.cwd ?? threadWorktree.selectedThreadCwd;
  const gitState = useSelectedThreadGitState(repository);
  const gitActions = useSelectedThreadGitActions(repository);
  const { canWriteSourceControl, canCreateFeatureBranch } = gitActions;

  const slimGitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd },
        })
      : null,
  );
  const gitStatus = useEnvironmentQuery(
    selectedThread !== null && selectedThreadCwd !== null
      ? vcsEnvironment.status({
          environmentId: selectedThread.environmentId,
          input: { cwd: selectedThreadCwd, omitWorkingTreeFiles: false },
        })
      : null,
  );

  // Retained full-file status can lag behind slim status across the idle TTL after a branch change.
  const hasStaleBranchFullStatus =
    gitStatus.data !== null &&
    slimGitStatus.data !== null &&
    gitStatus.data.refName !== slimGitStatus.data.refName;
  const commitStatus = hasStaleBranchFullStatus
    ? slimGitStatus.data
    : (gitStatus.data ?? slimGitStatus.data);
  const hasFullFiles = commitStatus !== null && commitStatus.workingTree.filesOmitted !== true;
  const isAwaitingBranchFiles = hasStaleBranchFullStatus && !hasFullFiles;
  const rawFilesError = gitStatus.error ?? (!hasFullFiles ? slimGitStatus.error : null) ?? null;
  const isFilesLoading =
    (Boolean(gitStatus.isPending) && (!hasFullFiles || rawFilesError !== null)) ||
    (commitStatus !== null && !hasFullFiles && rawFilesError === null);
  const filesError = isFilesLoading ? null : rawFilesError;
  const hasCurrentFiles = hasFullFiles && rawFilesError === null;
  const isDefaultRef = commitStatus?.isDefaultRef ?? false;
  const allFiles = hasCurrentFiles ? commitStatus.workingTree.files : [];

  const selectionKey =
    selectedThread !== null && selectedThreadCwd !== null
      ? `${selectedThread.environmentId}\u0000${selectedThreadCwd}`
      : null;
  const retained = useAtomValue(retainedCommitDraftAtom, (entries) =>
    selectionKey === null ? undefined : entries.get(selectionKey),
  );
  const setRetainedCommitDraft = useAtomSet(retainedCommitDraftAtom);
  const [dialogCommitMessage, setDialogCommitMessage] = useState(retained?.commitMessage ?? "");
  const [excludedFiles, setExcludedFiles] = useState<ReadonlySet<string>>(
    retained?.excluded ?? new Set(),
  );
  const [previousRetained, setPreviousRetained] = useState(retained);
  if (previousRetained !== retained) {
    setPreviousRetained(retained);
    if (retained === undefined) {
      if (previousRetained?.excluded === excludedFiles) {
        setExcludedFiles(new Set());
      }
      if (previousRetained?.commitMessage === dialogCommitMessage) {
        setDialogCommitMessage("");
      }
    }
  }
  const [selectionBranch, setSelectionBranch] = useState(
    retained !== undefined ? retained.refName : (commitStatus?.refName ?? null),
  );
  const [consumedTransfer, setConsumedTransfer] = useState<typeof retained>();
  const createdBranch =
    retained !== consumedTransfer && retained?.refName === selectionBranch
      ? retained.createdBranch
      : undefined;
  const busy = gitState.gitOperationLabel !== null || createdBranch === null;
  if (
    !isAwaitingBranchFiles &&
    commitStatus &&
    selectionBranch !== commitStatus.refName &&
    createdBranch !== null
  ) {
    setSelectionBranch(commitStatus.refName);
    setConsumedTransfer(retained);
    if (createdBranch !== commitStatus.refName) {
      setExcludedFiles(new Set());
    }
  }
  const [isEditingFiles, setIsEditingFiles] = useState(false);

  const selectedFiles = allFiles.filter((file) => !excludedFiles.has(file.path));
  const allSelected = selectedFiles.length === allFiles.length;
  const noneSelected = selectedFiles.length === 0;
  const selectedInsertions = selectedFiles.reduce((sum, file) => sum + file.insertions, 0);
  const selectedDeletions = selectedFiles.reduce((sum, file) => sum + file.deletions, 0);
  const selectedFilePreview = selectedFiles.slice(0, 3);

  const runCommitAction = async (featureBranch: boolean) => {
    if (
      !canWriteSourceControl ||
      (featureBranch && !canCreateFeatureBranch) ||
      !hasCurrentFiles ||
      noneSelected ||
      busy
    )
      return;
    const commitMessage = dialogCommitMessage.trim();
    const submitted = {
      refName: selectionBranch,
      excluded: excludedFiles,
      commitMessage: dialogCommitMessage,
      createdBranch: featureBranch ? null : createdBranch,
    };
    if (selectionKey !== null) {
      setRetainedCommitDraft((entries) => new Map(entries).set(selectionKey, submitted));
    }
    navigation.goBack();
    let checkedOutBranch: string | undefined;
    const result = await gitActions.onRunSelectedThreadGitAction({
      action: "commit",
      featureBranch,
      ...(commitMessage ? { commitMessage } : {}),
      ...(commitStatus?.refName ? { expectedBranch: commitStatus.refName } : {}),
      ...(excludedFiles.size > 0 ? { filePaths: selectedFiles.map((file) => file.path) } : {}),
      onProgress: (event) => {
        if (event.kind === "action_failed") checkedOutBranch = event.createdBranch;
      },
    });
    if (selectionKey !== null) {
      setRetainedCommitDraft((entries) => {
        if (entries.get(selectionKey) !== submitted) return entries;
        const next = new Map(entries);
        if (result?.commit.status === "created") {
          next.delete(selectionKey);
        } else {
          next.set(selectionKey, {
            ...submitted,
            createdBranch: checkedOutBranch ?? createdBranch,
          });
        }
        return next;
      });
    }
  };

  return (
    <FitSheet
      header={
        <SheetHeader
          title={gt`Commit changes`}
          subtitle={[
            repository?.name,
            commitStatus !== null ? (commitStatus.refName ?? gt`(detached HEAD)`) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          onCancel={() => navigation.goBack()}
          accessibilityLabel={gt`Cancel commit`}
        />
      }
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
      contentContainerClassName="px-5 pt-4 gap-5"
    >
      <View className="gap-3 bg-card p-4 android:rounded-[20px] ios:rounded-[22px] ios:border ios:border-border">
        <View className="android:gap-1 ios:flex-row ios:items-center ios:justify-between ios:gap-3">
          <Text className="text-foreground-muted text-sm font-medium">Branch</Text>
          <Text className="text-foreground text-base android:font-t3-medium ios:font-t3-bold">
            {commitStatus?.refName ?? "(detached HEAD)"}
          </Text>
        </View>
        {isDefaultRef ? (
          <Text className="text-xs leading-normal text-warning-foreground">
            Warning: this is the default branch.
          </Text>
        ) : null}
      </View>

      <View className="gap-3 bg-card p-4 android:rounded-[20px] ios:rounded-[22px] ios:border ios:border-border">
        <View className="flex-row items-center justify-between gap-3">
          <View className="gap-1">
            <Text className="text-foreground text-base android:font-t3-medium ios:font-t3-bold">
              Files
            </Text>
            {hasCurrentFiles ? (
              <Text className="text-foreground-muted text-xs leading-normal">
                {selectedFiles.length} selected · +{formatDiffCount(selectedInsertions)} / -
                {formatDiffCount(selectedDeletions)}
              </Text>
            ) : null}
          </View>
          <View className="flex-row items-center gap-2">
            {allFiles.length > 0 && isEditingFiles ? (
              <Pressable
                className="rounded-full px-3 android:min-h-12 android:justify-center android:active:bg-subtle ios:bg-subtle ios:py-2"
                onPress={() =>
                  setExcludedFiles(
                    allSelected
                      ? new Set([...excludedFiles, ...allFiles.map((file) => file.path)])
                      : new Set(),
                  )
                }
              >
                <Text className="android:text-primary-text android:text-sm android:font-t3-medium ios:text-foreground ios:text-2xs ios:font-t3-bold ios:uppercase">
                  {allSelected ? "Deselect all" : "Select all"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              className="rounded-full px-3 android:min-h-12 android:justify-center android:active:bg-subtle ios:bg-subtle ios:py-2"
              onPress={() => setIsEditingFiles((current) => !current)}
            >
              <Text className="android:text-primary-text android:text-sm android:font-t3-medium ios:text-foreground ios:text-2xs ios:font-t3-bold ios:uppercase">
                {isEditingFiles ? "Done" : "Edit"}
              </Text>
            </Pressable>
          </View>
        </View>

        {isFilesLoading ? (
          <View className="items-center py-4">
            <ActivityIndicator />
          </View>
        ) : filesError !== null ? (
          <View className="gap-3 py-3">
            <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
              {filesError}
            </Text>
            <Pressable
              accessibilityRole="button"
              className="self-start rounded-full px-3 android:min-h-12 android:justify-center android:active:bg-subtle ios:bg-subtle ios:py-2"
              onPress={() => {
                gitStatus.refresh();
                if (slimGitStatus.error !== null) slimGitStatus.refresh();
              }}
            >
              <Text className="android:text-primary-text android:text-sm android:font-t3-medium ios:text-foreground ios:text-2xs ios:font-t3-bold ios:uppercase">
                {gt`Try again`}
              </Text>
            </Pressable>
          </View>
        ) : !hasCurrentFiles || allFiles.length === 0 ? (
          <Text className="text-foreground-secondary text-sm leading-normal">
            No changed files are available to commit.
          </Text>
        ) : !isEditingFiles ? (
          <View className="gap-2">
            {selectedFilePreview.map((file) => (
              <View key={file.path} className="flex-row items-center justify-between gap-3">
                <Text className="text-foreground flex-1 text-sm font-medium" numberOfLines={1}>
                  {file.path}
                </Text>
                <Text className="text-xs font-t3-bold text-adaptive-emerald-700-300">
                  +{formatDiffCount(file.insertions)}
                </Text>
                <Text className="text-xs font-t3-bold text-adaptive-rose-700-300">
                  -{formatDiffCount(file.deletions)}
                </Text>
              </View>
            ))}
            {selectedFiles.length > selectedFilePreview.length ? (
              <Text className="text-foreground-muted text-xs leading-snug">
                +{selectedFiles.length - selectedFilePreview.length} more files
              </Text>
            ) : null}
          </View>
        ) : (
          <View className="gap-2">
            {allFiles.map((file) => {
              const included = !excludedFiles.has(file.path);
              return (
                <Pressable
                  key={file.path}
                  className={cn(
                    "px-4 py-3 android:rounded-xl ios:rounded-[18px] ios:border",
                    included ? "android:bg-subtle ios:border-border" : "ios:border-border-subtle",
                  )}
                  accessibilityRole="checkbox"
                  accessibilityLabel={file.path}
                  accessibilityState={{ checked: included }}
                  onPress={() => {
                    setExcludedFiles((current) => {
                      const next = new Set(current);
                      if (next.has(file.path)) {
                        next.delete(file.path);
                      } else {
                        next.add(file.path);
                      }
                      return next;
                    });
                  }}
                >
                  {Platform.OS !== "android" ? (
                    <View
                      className={`absolute inset-0 rounded-[18px] ${included ? "bg-card" : "bg-subtle"}`}
                    />
                  ) : null}
                  <View className="flex-row items-start justify-between gap-3">
                    {Platform.OS === "android" ? (
                      <View
                        className={cn(
                          "mt-0.5 size-5 items-center justify-center rounded-sm",
                          included ? "bg-primary" : "border border-input-border",
                        )}
                      >
                        {included ? (
                          <SymbolView
                            name="checkmark"
                            size={16}
                            tintColorClassName="accent-primary-foreground"
                            type="monochrome"
                          />
                        ) : null}
                      </View>
                    ) : null}
                    <View className="flex-1 gap-1">
                      <Text
                        selectable
                        className={`text-sm font-t3-bold ${included ? "text-foreground" : "text-foreground-muted"}`}
                      >
                        {file.path}
                      </Text>
                      {!included ? (
                        <Text className="text-foreground-muted text-2xs leading-normal">
                          Excluded from this commit
                        </Text>
                      ) : null}
                    </View>
                    <View className="items-end gap-1">
                      <Text className="text-xs font-t3-bold text-adaptive-emerald-700-300">
                        +{formatDiffCount(file.insertions)}
                      </Text>
                      <Text className="text-xs font-t3-bold text-adaptive-rose-700-300">
                        -{formatDiffCount(file.deletions)}
                      </Text>
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </View>
        )}
      </View>

      <View className="android:gap-3 android:rounded-[20px] android:bg-card android:p-4 ios:gap-2">
        <Text className="text-foreground android:text-base android:font-t3-medium ios:text-sm ios:font-t3-bold">
          Commit message
        </Text>
        <TextInput
          multiline
          accessibilityLabel={gt`Commit message`}
          value={dialogCommitMessage}
          onChangeText={setDialogCommitMessage}
          placeholder={gt`Leave empty to auto-generate`}
          textAlignVertical="top"
          className="min-h-[128px] px-4 py-3.5 android:rounded-xl android:bg-sheet-solid ios:rounded-[20px]"
        />
      </View>

      <View className="android:gap-2 ios:flex-row ios:gap-3">
        <View className="ios:flex-1">
          <SheetActionButton
            icon="arrow.branch"
            label={gt`Commit on new branch`}
            disabled={!canWriteSourceControl || !canCreateFeatureBranch || noneSelected || busy}
            onPress={() => void runCommitAction(true)}
          />
        </View>
        <View className="ios:flex-1">
          <SheetActionButton
            icon="checkmark.circle"
            label={gt`Commit`}
            tone="primary"
            disabled={!canWriteSourceControl || noneSelected || busy}
            onPress={() => void runCommitAction(false)}
          />
        </View>
      </View>
    </FitSheet>
  );
}

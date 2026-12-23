import { RuntimeMode, ProviderInteractionMode } from "@d4research/contracts/providerPolicy";
import { useGT } from "gt-react";
import { memo, useRef, type ReactNode, use } from "react";
import { EllipsisIcon } from "lucide-react";
import {
  Menu,
  MenuPopup,
  MenuTrigger,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator as MenuDivider,
} from "../ui/menu";
import { ComposerControl } from "./ComposerControl";
import { focusRequestedPermission, useComposerMenuProps } from "./composerEventScope";
import { useComposerMenuState } from "./useComposerMenuState";
import type { PipelineTargetPolicy } from "@d4research/contracts/settings";
import { shouldExitPlanForDevPipelineSelection } from "../../devPipeline";
import {
  RuntimeModeLimitsTargetContext,
  useProviderRuntimeModeLimits,
} from "../../state/runtimeModeLimits";

/** Sentinel for the "no research" row; scenario names can never be empty. */
const RESEARCH_OFF_VALUE = "__research_off__";

/**
 * The Build control is a picker: ordinary build, one of the dev pipelines, or
 * plan. Sentinels keep those two fixed rows from colliding with a pipeline a
 * user happens to name "build".
 */
const BUILD_MODE_VALUE = "__build__";

export function compactInteractionModeSelection(input: {
  readonly currentMode: ProviderInteractionMode;
  readonly nextMode: ProviderInteractionMode;
}): { readonly toggleMode: true; readonly clearDevPipeline: boolean } | null {
  if (input.nextMode === input.currentMode) return null;
  return {
    toggleMode: true,
    clearDevPipeline: input.nextMode === "plan",
  };
}

/** Mounted only while the menu is open, so opening it asks again which modes the folder allows. */
function RuntimeModeLimitsRecheck() {
  useProviderRuntimeModeLimits(use(RuntimeModeLimitsTargetContext), "picker");
  return null;
}

export const CompactComposerControlsMenu = memo(function CompactComposerControlsMenu(props: {
  interactionMode: ProviderInteractionMode;
  runtimeMode: RuntimeMode;
  compact: boolean;
  disabled?: boolean;
  pipelineTargetPolicy: PipelineTargetPolicy;
  isResearchMode: boolean;
  runtimeModeOptions: ReadonlyArray<{
    readonly mode: RuntimeMode;
    readonly label: string;
    readonly disabledReason?: string;
  }>;
  showInteractionModeToggle: boolean;
  canStartResearch: boolean;
  researchScenarios: ReadonlyArray<string>;
  activeResearchScenario: string | null;
  devPipelines: ReadonlyArray<string>;
  activeDevPipeline: string | null;
  traitsMenuContent?: ReactNode;
  showPermissions?: boolean;
  size?: "sm" | "xs";
  /** Close the portaled popup when its trigger hides. */
  hidden?: boolean;
  onToggleInteractionMode: () => void;
  onRuntimeModeChange: (mode: RuntimeMode) => void;
  onPipelineTargetPolicyChange: (policy: PipelineTargetPolicy) => void;
  onSelectResearchScenario: (scenarioName: string | null) => void;
  onSelectDevPipeline: (scenarioName: string | null) => void;
}) {
  const gt = useGT();
  const composerFloatingLayerProps = useComposerMenuProps();
  const size = props.size ?? "sm";
  const [open, setOpen] = useComposerMenuState(props.hidden || props.disabled);
  const triggerRef = useRef<HTMLButtonElement>(null);

  return (
    <Menu
      open={open}
      onOpenChange={(nextOpen) => {
        if (!props.disabled) setOpen(nextOpen);
      }}
      onOpenChangeComplete={(isOpen) => focusRequestedPermission(isOpen, triggerRef.current)}
    >
      <MenuTrigger
        render={
          <ComposerControl
            ref={triggerRef}
            size={size}
            className="shrink-0"
            aria-label={gt`More composer controls`}
            data-composer-shortcut={
              props.traitsMenuContent ? "composer.mode composer.effort" : "composer.mode"
            }
            disabled={props.disabled}
          />
        }
      >
        <EllipsisIcon aria-hidden="true" className="size-4" />
        {props.compact ? null : <span>Workflows</span>}
      </MenuTrigger>
      <MenuPopup align="start" {...composerFloatingLayerProps}>
        <RuntimeModeLimitsRecheck />
        {props.traitsMenuContent ? (
          <>
            {props.traitsMenuContent}
            <MenuDivider />
          </>
        ) : null}
        {props.showInteractionModeToggle ? (
          <>
            <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Mode</div>
            <MenuRadioGroup
              value={props.interactionMode}
              onValueChange={(value) => {
                if (props.disabled || !value) return;
                const transition = compactInteractionModeSelection({
                  currentMode: props.interactionMode,
                  nextMode: value as ProviderInteractionMode,
                });
                if (transition === null) return;
                if (transition.clearDevPipeline) props.onSelectDevPipeline(null);
                props.onToggleInteractionMode();
              }}
            >
              <MenuRadioItem disabled={props.disabled} value="default">
                Chat
              </MenuRadioItem>
              <MenuRadioItem disabled={props.disabled} value="plan">
                Plan
              </MenuRadioItem>
            </MenuRadioGroup>
            <MenuDivider />
          </>
        ) : null}
        {/* Pipelines are provider-agnostic orchestration, so they remain
            available even when a provider has no native Plan mode. */}
        <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Dev pipeline</div>
        <MenuRadioGroup
          value={props.activeDevPipeline ?? BUILD_MODE_VALUE}
          onValueChange={(value) => {
            if (props.disabled || !value) return;
            const scenarioName = value === BUILD_MODE_VALUE ? null : String(value);
            if (shouldExitPlanForDevPipelineSelection(props.interactionMode, scenarioName)) {
              props.onToggleInteractionMode();
            }
            props.onSelectDevPipeline(scenarioName);
          }}
        >
          <MenuRadioItem disabled={props.disabled} value={BUILD_MODE_VALUE}>
            Build
          </MenuRadioItem>
          {props.devPipelines.map((pipeline) => (
            <MenuRadioItem disabled={props.disabled} key={pipeline} value={pipeline}>
              {pipeline}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        <MenuDivider />
        {props.canStartResearch ? (
          <>
            <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">
              Research scenario
            </div>
            <MenuRadioGroup
              value={
                props.isResearchMode
                  ? (props.activeResearchScenario ?? RESEARCH_OFF_VALUE)
                  : RESEARCH_OFF_VALUE
              }
              onValueChange={(value) => {
                if (props.disabled || !value) return;
                props.onSelectResearchScenario(value === RESEARCH_OFF_VALUE ? null : String(value));
              }}
            >
              <MenuRadioItem disabled={props.disabled} value={RESEARCH_OFF_VALUE}>
                Off
              </MenuRadioItem>
              {props.researchScenarios.map((scenario) => (
                <MenuRadioItem disabled={props.disabled} key={scenario} value={scenario}>
                  {scenario}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
            <MenuDivider />
          </>
        ) : null}
        <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">
          Pipeline targets
        </div>
        <MenuRadioGroup
          value={props.pipelineTargetPolicy}
          onValueChange={(value) => {
            if (props.disabled || !value || value === props.pipelineTargetPolicy) return;
            props.onPipelineTargetPolicyChange(value as PipelineTargetPolicy);
          }}
        >
          <MenuRadioItem disabled={props.disabled} value="labeled-fallback">
            Use labeled fallback
          </MenuRadioItem>
          <MenuRadioItem disabled={props.disabled} value="exact">
            Exact targets only
          </MenuRadioItem>
        </MenuRadioGroup>
        <div className="max-w-64 px-2 pb-2 text-muted-foreground text-xs leading-4">
          Fallbacks must be listed by the pipeline. Run history records the requested and actual
          model.
        </div>
        <MenuDivider />
        <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">Agent access</div>
        <MenuRadioGroup
          data-composer-permissions=""
          value={props.runtimeMode}
          onValueChange={(value) => {
            if (props.disabled || !value || value === props.runtimeMode) return;
            props.onRuntimeModeChange(value as RuntimeMode);
          }}
        >
          {props.runtimeModeOptions.map((option) => (
            <MenuRadioItem
              disabled={props.disabled || option.disabledReason !== undefined}
              key={option.mode}
              value={option.mode}
            >
              {option.label}
              {option.disabledReason === undefined ? null : (
                <span className="block max-w-64 text-muted-foreground text-xs leading-4">
                  {option.disabledReason}
                </span>
              )}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
});

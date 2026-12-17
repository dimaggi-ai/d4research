import { useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties } from "react";
import { ChatCanvasContext, ChatCanvasTimelineContext } from "./ChatCanvasContext";
import { resolveChatCanvasLayout, type ChatCanvasPreview } from "./chatCanvasLayout";
import type { PreviewMiniPlayerObstacles } from "../preview/previewMiniPlayerLayout";
import { observeResize } from "../../lib/observeResize";

function panelWidthTransitions(element: HTMLElement) {
  const panels = element
    .closest("[data-panel-animations]")
    ?.querySelectorAll('[data-slot="sidebar-gap"], [data-preview-panel-mode="inline"]');
  return Array.from(panels ?? []).flatMap((panel) =>
    panel
      .getAnimations()
      .filter(
        (animation): animation is CSSTransition =>
          animation instanceof CSSTransition &&
          animation.transitionProperty === "width" &&
          animation.playState === "running",
      ),
  );
}

// Sample only the layout panels; seeking unrelated transitions can change their lifecycle.
function measureTransitionWidths(element: HTMLElement, transitions: CSSTransition[]) {
  if (transitions.length === 0) return null;
  const times = transitions.map((animation) => animation.currentTime);
  const endTimes = transitions.map((animation) =>
    Number(animation.effect?.getComputedTiming().endTime ?? 0),
  );
  // Opposite panel transitions can reach their narrowest points at different times.
  transitions.forEach((animation, index) => {
    animation.currentTime = 0;
    const startWidth = element.clientWidth;
    animation.currentTime = endTimes[index] ?? 0;
    if (startWidth < element.clientWidth) animation.currentTime = 0;
  });
  const narrowestWidth = element.clientWidth;
  transitions.forEach((animation, index) => {
    animation.currentTime = times[index] ?? null;
  });
  return { transitions, narrowestWidth };
}

export function ChatCanvas({
  composerOverlayElement,
  detailsCardTopInset = 0,
  children,
  ...props
}: Omit<ComponentProps<"div">, "className" | "style" | "ref"> & {
  composerOverlayElement: HTMLElement | null;
  detailsCardTopInset?: number;
}) {
  const elementRef = useRef<HTMLDivElement | null>(null);
  const widthProbeRef = useRef<HTMLDivElement | null>(null);
  const htmlPreviewWidthProbeRef = useRef<HTMLDivElement | null>(null);
  const [timelineElement, registerTimeline] = useState<HTMLElement | null>(null);
  const [preview, setPreview] = useState<ChatCanvasPreview | null>(null);
  const [detailsCard, setDetailsCard] = useState<PreviewMiniPlayerObstacles["detailsCard"]>(null);
  const reportDetailsCard = (next: PreviewMiniPlayerObstacles["detailsCard"]) => {
    setDetailsCard((current) =>
      current?.left === next?.left &&
      current?.right === next?.right &&
      current?.bottom === next?.bottom
        ? current
        : next,
    );
  };
  const [measurements, setMeasurements] = useState({
    width: 0,
    narrowestWidth: 0,
    height: 0,
    padding: 48,
    maxChatWidth: 768,
    maxHtmlPreviewWidth: 768,
    minChatWidth: 640,
    composerHeight: 0,
    timelineGutter: 0,
    findBarLeft: 0,
    findBarRight: 0,
    findBarBottom: 0,
  });
  const reportPreview = (next: ChatCanvasPreview) => {
    setPreview((current) =>
      current?.key === next.key &&
      current.width === next.width &&
      current.position?.x === next.position?.x &&
      current.position?.y === next.position?.y &&
      current.source.width === next.source.width &&
      current.source.height === next.source.height
        ? current
        : next,
    );
  };
  const clearPreview = (key: string) =>
    setPreview((current) => (current?.key === key ? null : current));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observes canvas, find bar and composer DOM geometry to position the surrounding layout.
  useLayoutEffect(() => {
    const element = elementRef.current;
    const probe = widthProbeRef.current;
    const htmlPreviewProbe = htmlPreviewWidthProbeRef.current;
    if (!element || !probe || !htmlPreviewProbe) return;
    const findBar =
      detailsCardTopInset > 0 ? element.querySelector<HTMLElement>("[data-thread-find-bar]") : null;
    let disposed = false;
    // Seeking forces layout, so it runs once when a transition starts, not every frame.
    let transitionWidths: ReturnType<typeof measureTransitionWidths> = null;
    const measure = () => {
      const width = element.clientWidth;
      const transitions = panelWidthTransitions(element);
      if (
        transitions.length !== (transitionWidths?.transitions.length ?? 0) ||
        transitions.some((animation, index) => animation !== transitionWidths?.transitions[index])
      ) {
        const settling = measureTransitionWidths(element, transitions);
        if (settling && transitionWidths) {
          settling.narrowestWidth = Math.min(
            settling.narrowestWidth,
            transitionWidths.narrowestWidth,
          );
        }
        transitionWidths = settling;
        // The last resize can arrive while the transitions still count as running.
        if (settling) {
          void Promise.allSettled(settling.transitions.map((animation) => animation.finished)).then(
            () => {
              if (disposed || transitionWidths !== settling) return;
              measure();
            },
          );
        }
      }
      const canvasBounds = element.getBoundingClientRect();
      const findBarBounds = findBar?.getBoundingClientRect();
      const styles = getComputedStyle(probe);
      const next = {
        findBarLeft: findBarBounds ? findBarBounds.left - canvasBounds.left : 0,
        findBarRight: findBarBounds ? findBarBounds.right - canvasBounds.left : 0,
        findBarBottom: findBarBounds ? findBarBounds.bottom - canvasBounds.top : 0,
        width,
        narrowestWidth: transitionWidths?.narrowestWidth ?? width,
        height: element.clientHeight,
        padding: Number.parseFloat(styles.paddingLeft),
        maxChatWidth: Number.parseFloat(styles.width),
        maxHtmlPreviewWidth: Number.parseFloat(getComputedStyle(htmlPreviewProbe).width),
        minChatWidth: Number.parseFloat(styles.minWidth),
        composerHeight: composerOverlayElement?.getBoundingClientRect().height ?? 0,
        timelineGutter: timelineElement
          ? (timelineElement.offsetWidth - timelineElement.clientWidth) / 2
          : 0,
      };
      setMeasurements((current) =>
        Object.keys(next).every(
          (key) => current[key as keyof typeof current] === next[key as keyof typeof next],
        )
          ? current
          : next,
      );
    };
    measure();
    const observed: Element[] = [element, probe, htmlPreviewProbe];
    if (findBar) observed.push(findBar);
    if (composerOverlayElement) observed.push(composerOverlayElement);
    if (timelineElement) observed.push(timelineElement);
    const stopObserving = observeResize(observed, measure);
    return () => {
      disposed = true;
      stopObserving();
    };
  }, [composerOverlayElement, timelineElement, detailsCardTopInset]);
  const container = { width: measurements.width, height: measurements.height };
  const findBar =
    detailsCardTopInset > 0
      ? {
          left: measurements.findBarLeft,
          right: measurements.findBarRight,
          bottom: measurements.findBarBottom,
        }
      : null;
  const context = {
    container,
    lane: { padding: measurements.padding, minChatWidth: measurements.minChatWidth },
    layout: resolveChatCanvasLayout({
      ...measurements,
      container,
      preview,
      detailsCard,
      findBar,
    }),
    previewKey: preview?.key ?? null,
    reportPreview,
    clearPreview,
    registerTimeline,
    reportDetailsCard,
    detailsCardTopInset: findBar?.bottom ?? 0,
  };
  const { layout } = context;
  const frame = layout.overlapsChat ? layout.frame : null;
  // A floating preview over the lower half of the chat covers the timeline's last rows.
  const previewEndInset =
    !frame || frame.y + frame.height / 2 < container.height / 2
      ? null
      : Math.ceil(container.height - frame.y);
  const timelineContext = { previewEndInset, registerTimeline };
  const htmlPreviewLane =
    layout.htmlPreview.width > layout.chat.width
      ? {
          "--html-preview-lane-offset": `${layout.htmlPreview.left - layout.chat.left}px`,
          "--html-preview-lane-width": `${layout.htmlPreview.width}px`,
        }
      : null;
  return (
    <ChatCanvasContext value={context}>
      <div
        {...props}
        ref={elementRef}
        data-chat-canvas
        data-preview-overlaps-chat={layout.overlapsChat || undefined}
        className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        style={
          {
            "--chat-timeline-gutter": `${measurements.timelineGutter}px`,
            "--chat-lane-inset-start": `${layout.chat.insetStart}px`,
            "--chat-lane-inset-end": `${layout.chat.insetEnd}px`,
            ...htmlPreviewLane,
          } as CSSProperties
        }
      >
        <div
          ref={widthProbeRef}
          aria-hidden
          className="pointer-events-none invisible absolute h-0 w-(--chat-content-max-width) min-w-[40rem] box-content ps-3 sm:ps-12"
        />
        <div
          ref={htmlPreviewWidthProbeRef}
          aria-hidden
          className="pointer-events-none invisible absolute h-0 w-(--html-preview-max-width)"
        />
        <ChatCanvasTimelineContext value={timelineContext}>{children}</ChatCanvasTimelineContext>
      </div>
    </ChatCanvasContext>
  );
}

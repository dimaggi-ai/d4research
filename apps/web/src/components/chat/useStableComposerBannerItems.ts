import { shallow } from "zustand/shallow";
import { useState } from "react";

import type { ComposerBannerStackItem } from "./ComposerBannerStack";

function createBannerItemsKeeper() {
  let kept: ComposerBannerStackItem[] = [];
  return (items: ComposerBannerStackItem[]) => {
    if (!shallow(kept, items)) kept = items;
    return kept;
  };
}

/**
 * Keeps the previous list while it holds the same banners, usually none. ChatView rebuilds the list
 * with every streamed event, and a new one redraws the whole message box.
 */
export function useStableComposerBannerItems(items: ComposerBannerStackItem[]) {
  const [keep] = useState(createBannerItemsKeeper);
  return keep(items);
}

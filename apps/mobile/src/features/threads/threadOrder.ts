import * as ThreadOrder from "@d4research/client-runtime/state/thread-order";

import { mSource } from "gt-react-native";

export {
  applyPendingThreadOrder,
  computeThreadMoveAvailability,
  createPendingThreadOrder,
  createThreadMovePlanner,
  reconcilePendingThreadOrder,
  threadDropLifecycle,
  threadOrderAfterMove,
  type OrderRow,
  type PendingThreadOrder,
  type ThreadDragSection,
  type ThreadMoveAvailability,
  type ThreadMoveDestination,
} from "@d4research/client-runtime/state/thread-order";

export function threadDragAction(
  source: ThreadOrder.ThreadDragSection,
  destination: ThreadOrder.ThreadDragSection,
  resolve = mSource,
) {
  return ThreadOrder.threadDragAction(source, destination, resolve);
}

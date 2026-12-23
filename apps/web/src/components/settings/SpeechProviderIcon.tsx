import type { ReadAloudSettings } from "@d4research/contracts/readAloud";
import { CpuIcon, Volume2Icon, VolumeXIcon } from "lucide-react";

/** Hosted providers that older settings may name are not offered, so they show as off. */
export function SpeechProviderIcon({ provider }: { provider: ReadAloudSettings["provider"] }) {
  if (provider === "system") return <Volume2Icon aria-hidden className="size-4 shrink-0" />;
  if (provider === "local") return <CpuIcon aria-hidden className="size-4 shrink-0" />;
  return <VolumeXIcon aria-hidden className="size-4 shrink-0" />;
}

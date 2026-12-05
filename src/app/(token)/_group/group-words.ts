import type { ToneName } from "@/components/ui/tone";
import type { GroupDiverGap, GroupDiverStatus } from "@/features/groups/diver-status";
import type { DiverMessageKey } from "@/i18n/messages";
import type { RentableItemKind } from "@/lib/gear/rentals";

/** The group list's codes as words: one status word per diver, one word per gap. */
export const STATUS_KEYS: Record<GroupDiverStatus, DiverMessageKey> = {
  ready: "groupList.status.ready",
  halfway: "groupList.status.halfway",
  needs_card: "groupList.status.needsCard",
  not_started: "groupList.status.notStarted",
};

export const STATUS_TONES: Record<GroupDiverStatus, ToneName> = {
  ready: "success",
  halfway: "warning",
  needs_card: "warning",
  not_started: "neutral",
};

export const GAP_KEYS: Record<GroupDiverGap, DiverMessageKey> = {
  card: "groupList.gaps.card",
  nitrox: "groupList.gaps.nitrox",
  last_dive: "groupList.gaps.lastDive",
  gear: "groupList.gaps.gear",
  sizes: "groupList.gaps.sizes",
  emergency: "groupList.gaps.emergency",
};

/** The kit a group diver can say they will rent, worded from the diver bundle. */
export const GEAR_KEYS: Partial<Record<RentableItemKind, DiverMessageKey>> = {
  bcd: "rental.itemLabels.bcd",
  regulator: "rental.itemLabels.regulator",
  wetsuit: "rental.itemLabels.wetsuit",
  mask: "rental.itemLabels.mask",
  fins: "rental.itemLabels.fins",
  weights: "rental.itemLabels.weights",
  dive_computer: "rental.itemLabels.diveComputer",
};

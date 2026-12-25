import type { GearItemKind } from "@/lib/gear/gear";

/** The rental wall the demo shop opens with. */
export const DEMO_GEAR_FLEET: Array<{
  kind: GearItemKind;
  label: string;
  size?: string;
  serialNumber?: string;
  brandModel?: string;
  status?: "needs_service";
  serviceNote?: string;
}> = [
  {
    kind: "bcd",
    label: "BCD #1",
    size: "XS",
    brandModel: "Cressi Start",
    serialNumber: "CS-2201",
  },
  {
    kind: "bcd",
    label: "BCD #2",
    size: "S",
    brandModel: "Cressi Start",
    serialNumber: "CS-2202",
  },
  {
    kind: "bcd",
    label: "BCD #3",
    size: "M",
    brandModel: "Cressi Start",
    serialNumber: "CS-2203",
  },
  {
    kind: "bcd",
    label: "BCD #4",
    size: "M",
    brandModel: "ScubaPro Level",
    serialNumber: "SP-1187",
  },
  {
    kind: "bcd",
    label: "BCD #5",
    size: "L",
    brandModel: "ScubaPro Level",
    serialNumber: "SP-1188",
  },
  {
    kind: "bcd",
    label: "BCD #6",
    size: "XL",
    brandModel: "ScubaPro Level",
    serialNumber: "SP-1189",
  },
  { kind: "regulator", label: "Reg #1", brandModel: "Aqualung Core", serialNumber: "AL-88410" },
  { kind: "regulator", label: "Reg #2", brandModel: "Aqualung Core", serialNumber: "AL-88411" },
  { kind: "regulator", label: "Reg #3", brandModel: "Aqualung Core", serialNumber: "AL-88412" },
  {
    kind: "regulator",
    label: "Reg #4",
    brandModel: "ScubaPro MK11/C370",
    serialNumber: "SP-40233",
    status: "needs_service",
    serviceNote:
      "Second stage free-flows on the surface — off the wall until the bench looks at it.",
  },
  {
    kind: "regulator",
    label: "Reg #5",
    brandModel: "ScubaPro MK11/C370",
    serialNumber: "SP-40234",
  },
  { kind: "wetsuit", label: "3mm #1", size: "S", brandModel: "Bare Reactive 3mm" },
  { kind: "wetsuit", label: "3mm #2", size: "M", brandModel: "Bare Reactive 3mm" },
  { kind: "wetsuit", label: "3mm #3", size: "M", brandModel: "Bare Reactive 3mm" },
  { kind: "wetsuit", label: "3mm #4", size: "L", brandModel: "Bare Reactive 3mm" },
  { kind: "wetsuit", label: "3mm #5", size: "L", brandModel: "Bare Reactive 3mm" },
  { kind: "wetsuit", label: "3mm #6", size: "XL", brandModel: "Bare Reactive 3mm" },
  { kind: "boots", label: "Boots #1", size: "7" },
  { kind: "boots", label: "Boots #2", size: "9" },
  { kind: "boots", label: "Boots #3", size: "11" },
  { kind: "mask", label: "Mask #1" },
  { kind: "mask", label: "Mask #2" },
  { kind: "mask", label: "Mask #3" },
  { kind: "fins", label: "Fins #1", size: "S" },
  { kind: "fins", label: "Fins #2", size: "M" },
  { kind: "fins", label: "Fins #3", size: "L" },
  {
    kind: "dive_computer",
    label: "Computer #1",
    brandModel: "Suunto Zoop Novo",
    serialNumber: "SZ-77103",
  },
  {
    kind: "dive_computer",
    label: "Computer #2",
    brandModel: "Suunto Zoop Novo",
    serialNumber: "SZ-77104",
  },
  { kind: "gopro", label: "GoPro A", brandModel: "GoPro HERO12", serialNumber: "GP-5521" },
  { kind: "tank", label: "AL80-01", size: "AL80", serialNumber: "LUX-482201" },
  { kind: "tank", label: "AL80-02", size: "AL80", serialNumber: "LUX-482202" },
  { kind: "tank", label: "AL80-03", size: "AL80", serialNumber: "LUX-482203" },
  { kind: "tank", label: "AL80-04", size: "AL80", serialNumber: "LUX-482204" },
  { kind: "tank", label: "AL80-05", size: "AL80", serialNumber: "LUX-482205" },
  { kind: "tank", label: "AL80-06", size: "AL80", serialNumber: "LUX-482206" },
  { kind: "tank", label: "AL63-01", size: "AL63", serialNumber: "LUX-390118" },
  { kind: "tank", label: "AL63-02", size: "AL63", serialNumber: "LUX-390119" },
];

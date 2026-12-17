import { describe, expect, it } from "vitest";
import { seatSailed } from "./seat-sailed";

/** The rule that decides who the homecoming sentence counts; the rest of the evening is arithmetic over it. */
describe("seatSailed", () => {
  it("follows the crew's dock tap over the desk's mark, in both directions", () => {
    // The rail outranks the desk: a row still reading `no_show` under a boarding must not drop a counted body.
    expect(seatSailed({ noShow: true, dockResult: "boarded", afterDiveResultStands: false })).toBe(
      true,
    );
    // The crew marked them at the dock and the desk never tapped: status is still `booked`.
    expect(
      seatSailed({ noShow: false, dockResult: "not_boarded", afterDiveResultStands: false }),
    ).toBe(false);
  });

  it("falls back to the desk's mark only for a seat the crew never answered for", () => {
    expect(seatSailed({ noShow: true, dockResult: null, afterDiveResultStands: false })).toBe(
      false,
    );
    // An unfinished dock count counts; `listRollCallGaps` is already raising a gap over it.
    expect(seatSailed({ noShow: false, dockResult: null, afterDiveResultStands: false })).toBe(
      true,
    );
  });

  /**
   * No dock result, the desk's mark, and an after-dive `not_boarded`: the desk's door is open six
   * hours after departure, and an offline crew tap can sync after it.
   */
  it("counts a diver the crew recorded missing after a dive, whatever the desk marked", () => {
    expect(seatSailed({ noShow: true, dockResult: null, afterDiveResultStands: true })).toBe(true);
    expect(seatSailed({ noShow: false, dockResult: null, afterDiveResultStands: true })).toBe(true);
  });

  /** "Souls on board" stays how many the vessel left with (glossary, **sailed**); only the dock's silence yields. */
  it("keeps the dock's own word above a later checkpoint's", () => {
    expect(
      seatSailed({ noShow: false, dockResult: "not_boarded", afterDiveResultStands: true }),
    ).toBe(false);
    expect(seatSailed({ noShow: true, dockResult: "boarded", afterDiveResultStands: true })).toBe(
      true,
    );
  });
});

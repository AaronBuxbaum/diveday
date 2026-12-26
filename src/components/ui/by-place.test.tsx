import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { anElement } from "@/test/element-of";
import { byPlace, placeholders } from "./by-place";

describe("byPlace", () => {
  it("draws the same markup as a keyed map, repeats and all", () => {
    const parts = ["Reef", "Reef", "Wreck"];
    expect(
      renderToStaticMarkup(
        <p>
          {byPlace(parts, (part, place) => (
            <>
              {place > 0 ? " · " : null}
              <span>{part}</span>
            </>
          ))}
        </p>,
      ),
    ).toBe("<p><span>Reef</span> · <span>Reef</span> · <span>Wreck</span></p>");
  });

  it("keys every item, so React warns about none", () => {
    const nodes = byPlace(["a", "b"], (item) => <i>{item}</i>);
    expect(nodes.map((node) => anElement(node).key)).toEqual([".0", ".1"]);
  });
});

describe("placeholders", () => {
  it("draws count identical rows, each told its place", () => {
    expect(
      renderToStaticMarkup(
        <div>
          {placeholders(3, (place) => (
            <b data-place={place} />
          ))}
        </div>,
      ),
    ).toBe('<div><b data-place="0"></b><b data-place="1"></b><b data-place="2"></b></div>');
    expect(
      renderToStaticMarkup(
        <div>
          {placeholders(0, () => (
            <b />
          ))}
        </div>,
      ),
    ).toBe("<div></div>");
  });
});

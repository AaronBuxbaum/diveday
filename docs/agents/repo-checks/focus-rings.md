# focus-rings

`scripts/check-focus-rings.mjs` reads the class strings in every non-test `.ts` and `.tsx` file under `src`. The stylesheet half of the ring is `scripts/check-stylesheet.mjs`.

- **A ring drawn by hand**: a width or an offset (`outline-2`, `ring-offset-2`, `-outline-offset-2`) under any focus variant (`focus-visible:`, `peer-focus-visible:`, `has-[:focus-visible]:`, `[&:focus-visible]:` and their group and `/name` forms) is a second spelling of the ring. A hidden control's stand-in wears `focus-ring`; a row flush inside an `overflow-hidden` container wears `focus-visible:focus-ring-inset`. Colour is free.
- **An outline switched off** (`outline-none`, `outline-hidden`, `outline-0`, under any variant) on an element the global ring reaches, on a component tag, or in a class string outside any tag. A lowercase tag the ring never reaches (a `tabIndex={-1}` container a script focuses) is left alone, as are the elements in `FOCUS_SHOWN_ELSEWHERE` while the class that draws their focus on another box is in the same file. An entry whose element no longer switches its outline off is refused.
- **A ring a clipping ancestor cut**: each `CUT_RINGS` entry names a file, an anchor in the element's class string, and the tokens that keep its ring whole. A class string that lost one is refused.

Each refusal names the file and line. These read classes, not pixels: the pixel probe measures the rendered ring, and a component that renders in jsdom pins which element carries it in its own test.

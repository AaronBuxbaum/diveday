# surface-size

`scripts/check-surface-size.mjs` banks the total non-test source lines of each diver surface, `src/app/s` (the shop's public site) and `src/app/(token)` (the links a diver opens from an email), in the `surface-size` section of `scripts/ratchets.json`. These trees are what every booking-path change reads first, and a quarter of them was prose about their own history. The file-length half of `check-page-length.mjs` sees one file at a time, and a split keeps the total, so nothing measured the surface as a whole.

A fall is banked with `--write` in the same change. A rise is allowed only through `--absorb "<why>"`, which records the reason in the diff: a new diver step is a fine reason; a comment, a copy of a helper or code a split left behind is not. Before absorbing, delete what the change made unneeded.

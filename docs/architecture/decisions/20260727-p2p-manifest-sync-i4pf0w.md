# 20260727-p2p-manifest-sync-i4pf0w — Use QR-paired WebRTC data channels for offline phone-to-phone manifest sync

- **Status:** Rejected — Aaron chose one phone for the roll call on 2026-12-19 ([#5016](https://github.com/AaronBuxbaum/diveday/issues/5016)); none of this was built
- **Date:** 2026-07-27

## Context

Each staff phone carries its own encrypted copy of the manifest and sends its roll-call marks to the
server ([20260718-offline-manifest-snapshots](20260718-offline-manifest-snapshots.md)). Two phones
that are both without signal cannot see each other's marks until each has sent its own. Two crew
counting one boat can mark a person twice or disagree.

DiveDay runs in the browser with no native wrapper, so Web Bluetooth (no iOS Safari support) and
Web NFC (Android only) are not available to carry marks between phones.

## Decision

The proposal was to pair two phones by scanning QR codes both ways, open a WebRTC data channel, and
merge each phone's marks into the other's copy, with the server still the only authority. It is
rejected. One phone runs the roll call. While marks wait on a phone, the Deck there says other
phones see them once back in signal.

## Alternatives considered

- **Handing over a file of marks** — nobody would reach for it while boarding
- **Finding phones over local Wi-Fi** — no browser API does it
- **Pairing through the server** — needs the signal the boat does not have

## Consequences

Two crew who count on two phones without signal still learn of a disagreement only when both have
sent; the Deck then shows both reports for a person to settle
([20261112-roll-call-observes-evidence](20261112-roll-call-observes-evidence.md)). Reopen this if a shop asks for two
phones on one boat.

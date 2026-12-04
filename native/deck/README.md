# DiveDay Deck (iOS)

The crew app for iPhone and iPad: a Capacitor shell that opens the DiveDay staff app. Crew only; there is no diver app. Decision and limits: [ADR 20260804-ios-native-shell](../../docs/architecture/decisions/20260804-ios-native-shell.md), amendment of 2026-12-04.

This folder is its own package. Capacitor is never a dependency of the web app.

| File | What it is |
| --- | --- |
| `capacitor.config.json` | App id `day.dive.deck`, name, start URL (`https://www.dive.day/shop`) |
| `www/offline.html` | What the shell shows when the app cannot load and nothing is saved |
| `scripts/ios-project.mjs` | Generates `ios/` (not committed) and applies the shell's settings |
| `scripts/build-simulator.mjs` | Unsigned simulator build, no Apple account |
| `scripts/capture-simulator.mjs` | iPhone and iPad screenshots, online and with the server stopped |
| `scripts/testflight.mjs` | Signed archive and upload to TestFlight |

## What CI does without an Apple account

`.github/workflows/deck-ios.yml` runs on any pull request that touches `native/`, `src/lib/offline-blob-store/` or `src/lib/offline-manifest-store.ts`, and from the Actions tab (Deck iOS, Run workflow). It builds the shell, serves this repository's app with `pnpm dev`, opens the live demo in the shell, lets Today save the day's boats, then stops the server and opens the Deck again. The run's `deck-ios-screenshots` artifact holds the PNGs and a `summary.md`.

## What Aaron does, once

1. Join the Apple Developer Program as an individual or organization ($99 a year): https://developer.apple.com/programs/enroll/
2. On a Mac with Xcode installed, open Xcode, then Settings, Accounts, and sign in with that Apple ID.
3. In App Store Connect, add the app: https://appstoreconnect.apple.com/apps then the plus button, New App, platform iOS, name `DiveDay Deck`, bundle ID `day.dive.deck` (register it when the form offers to), SKU `diveday-deck`.
4. Find your Team ID at https://developer.apple.com/account under Membership details.
5. From the repository root, run this one command, with your Team ID in place of the placeholder:

```sh
pnpm --dir native/deck install --ignore-workspace && APPLE_TEAM_ID=ABCDE12345 pnpm --dir native/deck testflight
```

About fifteen minutes later the build appears in App Store Connect under TestFlight. Add yourself and the crew as internal testers there, and each person installs it with the TestFlight app.

The same membership signs the wallet passes that are already built.

## Working on it

On a Mac: `pnpm --dir native/deck install --ignore-workspace`, then `pnpm --dir native/deck ios:simulator`, then `pnpm --dir native/deck capture` (needs `idb`: `brew install facebook/fb/idb-companion` and `pipx install fb-idb`). Set `DECK_SERVER_URL` before `ios:project` to start somewhere other than production.

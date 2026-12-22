# offline-manifest-bundle

`scripts/check-offline-manifest-bundle.mjs` holds the message bundle of the offline boat manifest. `OfflineManifestView` is a Client Component, so every namespace its module graph reaches is downloaded by whoever opens the manifest, on a phone, from cache, possibly with no signal. `src/i18n/offline-manifest-messages.ts` ships two staff namespaces, `manifest` and `shared`, instead of the full staff bundle.

The compiler does not hold this. next-intl's translator is method-declared and so bivariant: passing the narrow translator to a helper typed `StaffTranslator` compiles, and a helper that reaches a third namespace renders a raw dotted key beside a diver's name on a roll call. So the guard reads:

- every non-test module in `src/features/boarding/offline-manifest/` and `src/features/boarding/manifest-deck/` (the Deck the viewer draws), and each `@/i18n/<name>` module they import;
- in each, with comments stripped, every quoted or backticked `"<namespace>.<key>"` whose namespace is a file in `src/i18n/locales/en-US/staff/` (diver keys such as `trip.` are another bundle and are left alone; `${…}` interpolation counts, so `` t(`gear.${kind}`) `` is read).

It refuses a reached namespace that is not shipped (naming the file and line), a shipped one nothing reaches (bytes for nothing), a view whose own files stop reading exactly the shipped set, an import of `@/i18n/staff-messages` in a view file or of `./staff-messages` in the module, a module that drops `./message-fallback` or changes its six locale imports, and an import in `src/i18n/message-fallback.ts`. It also refuses a scan that finds too few staff namespaces, no `@/i18n` module or no staff key, so a broken regex cannot pass on nothing.

Adding a namespace is deliberate: add its JSON for both locales to the module and its name to `SHIPPED` in the guard. That the bundle resolves at runtime, and refuses a namespace it does not ship, is held by `src/i18n/offline-manifest-messages.test.ts`.

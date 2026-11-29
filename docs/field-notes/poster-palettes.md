# Poster-led palettes: detail

Moved out of `CLAUDE.md` ('Poster-led event palettes and venue stamp inks (#1248)') to keep it within its budget, 2026-11-28. The rules stay there.

## Role mapping: tuning and determinism

Tuned on all 19 production posters. **Not fully deterministic across browsers:** on 5 of 19 posters, two or three colours are near-equally strong and the resampler decides between them (measured with three resamplers at 160 px). Every choice is a real poster colour and passes contrast; the admin sees the preview.

## The event page wears it: full text

**The event page wears it** (`frontend/src/utils/posterTheme.js`, applied on `App.jsx`'s `.event-page` wrapper). The palette becomes CSS custom properties overriding the theme tokens (`--color-bg-*`, `--color-text-*`, `--color-surface*`, `--color-border`, `--color-accent-*`, and the per-theme gradient tokens, which are literals and would otherwise keep the theme's orange); Tailwind utilities resolve `var()` where they are used, so no component knows a palette exists. Light themes (`LIGHT_THEMES` in `ThemeProvider.jsx`) get the light variant. `accent-400` must pass on `accent-500` tints up to `/30` (the hover) and `accent-500/600` under ground-coloured text, because those are the pairings the page uses. **Check a tint as painted** (`composite()`: sRGB alpha over the ground), never with `mix()`, which interpolates in OKLab: an OKLab check passed palettes that rendered at 3.9-4.4:1 (#1396). Derived text tones are re-checked against the ground. A mobile row on stage (`board-now`: strictly start <= now < end, not `isHappeningNow`'s 30-minute window) takes the poster's "on now" fill, sets every text token in the row to the ink (the only colour guaranteed to read on it), and says "On now, until 9:00 PM" in words. Venue stamps are FILLED, white on ink, so they read on any ground (an outlined red stamp falls to ~4.1:1 on the palest allowed grounds); `venueInk.test.js` pins white on every ink at 4.5:1. The page's type is Archivo (self-hosted, OFL, `font-display: optional` so it cannot shift layout), scoped to `.event-page`: `font-display` becomes condensed and `font-mono` wide and tabular.

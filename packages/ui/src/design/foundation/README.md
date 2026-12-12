# Foundation ownership

`tokens.css` is the single editable definition of shared design decisions. It
defines raw scales, semantic roles, and component contracts in that order.
`styles/design-platform.css` supplies the inherited raw palette, while
`styles/editorial.css` and `styles/shadcn-themes.css` are complete preference
presets that override semantic aliases under existing `data-hd-*` selectors.
They are not independent component themes.

`tokens.sheet.css` defines the Sheet surface. It loads after the presets and
redefines the card, panel-card and left-column surface tokens under
`body[data-hd-surface='sheet']`.
Cards, the default, is `tokens.css` itself.

The desktop loads `tokens.reading.css` on startup. The frame preview selects
the same foundation with `reading-study=on`.
It assigns the shared page, section, figure and navigation roles to the compact
scale. Window and file controls use the shared switcher variants.

The application imports the cascade once, in `styles/app.css`: reset and raw
palette, canonical tokens, preference presets, specialized bridges, and finally
the Tailwind semantic-utility bridge. Product styles consume these values and
must not define `--hd-*` tokens.

Run `pnpm design:tokens`, `pnpm design:doc`, and
`node script/design-audit.mjs --strict` after a foundation change.

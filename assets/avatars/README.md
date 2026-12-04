# HarnessDesk character artwork

The picker includes 65 portraits. The first three whales are blue, black and white.
Other whales wear the original costumes. Four work companions and 36 woodland,
ocean, desktop and garden or space characters complete the set.

![The 65 character portraits](preview.png)

Persisted whale IDs keep their original names, such as `wizard` and `builder`.
The work portraits have distinct IDs, including `code-reviewer` and `implementer`.
The renderer bundles the 128px portraits. The desktop ships the 384px PNGs as
Dock choices. The 64px reductions are suitable for small tiles. The blue, black and white
whales use their own plated variants in the app icon picker and Dock. Their
transparent art remains available for profiles.

The two named Leads each have five expressions in `assets/lead/112`.
The 48px folder holds their neutral faces for small navigation and turn slots.
The six brand colourways and the default app icon come from `assets/brand`.

## Regeneration

Run `pnpm run avatars` with [uv](https://docs.astral.sh/uv/) installed. The
script declares its Python dependencies and reads the transparent sheets in
`source/`. It finds gutters for each row, removes small fragments from adjacent
cells, and centres each face on a transparent square. The generated PNGs are
checked in. The application build uses them directly.

Each sheet's row-major ID list lives in `script/cut-avatars.py`. When adding a
picker choice, also add its label to `packages/ui/src/lib/avatars.ts` and its
ID to `packages/desktop/electron/dock-icon.mjs`. The UI and desktop tests
compare the picker, the Dock allowlist and the shipped files.

// Renders every raster the desktop app needs from assets/brand.
//
//   pnpm run icons
//
// Needs `rsvg-convert` (brew install librsvg) and macOS `iconutil`. The SVGs and dimensional marks are the
// source of truth; the rendered files are checked in so `pnpm dist` works without
// librsvg installed.
//
//   packages/desktop/build/icon.icns, icon-dark.icns   bundle icon (electron-builder)
//   packages/desktop/electron/assets/dockIcon.png      the same face as a raster, for the Dock
//   packages/desktop/electron/assets/trayTemplate*.png menu-bar status item (template image)
//   packages/desktop/electron/assets/mark.svg          the About window's mark (masked with currentColor)
//   packages/desktop/electron/assets/menu/*.png        the status item's menu: Lucide glyphs, template images
//   packages/desktop/electron/assets/brands/*.png      the same menu's agent rows: their makers' marks
//   packages/ui/src/assets/brand/mark.svg              the renderer's mark, inlined by BrandIcons
//
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { brandsIn } from './brands.mjs'

const root = resolve(import.meta.dirname, '..')
const svgs = join(root, 'assets/brand/svgs')
const buildDir = join(root, 'packages/desktop/build')
const assetsDir = join(root, 'packages/desktop/electron/assets')
const uiBrandDir = join(root, 'packages/ui/src/assets/brand')
mkdirSync(buildDir, { recursive: true })
mkdirSync(assetsDir, { recursive: true })
mkdirSync(uiBrandDir, { recursive: true })

const render = (svg, width, height, out) =>
  execFileSync('rsvg-convert', ['-w', String(width), '-h', String(height), join(svgs, svg), '-o', out])

/** The same, for a vector that is a string rather than a file in `assets/brand/svgs`. */
const renderSource = (source, size, out) => {
  const work = mkdtempSync(join(tmpdir(), 'harnessdesk-glyph-'))
  const file = join(work, 'glyph.svg')
  writeFileSync(file, source)
  execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), file, '-o', out])
  rmSync(work, { recursive: true, force: true })
}

const dockLight = readFileSync(join(svgs, 'harnessdesk-dock-icon-light.svg'), 'utf8')
const dockDark = readFileSync(join(svgs, 'harnessdesk-dock-icon-dark.svg'), 'utf8')
const blueMark = readFileSync(join(svgs, 'harnessdesk-icon-blue-transparent.svg'), 'utf8')

const swap = (source, from, to) => {
  if (!source.includes(from)) throw new Error(`build-icons: \`${from}\` is not in the source any more`)
  return source.replace(from, to)
}

/** The stop colours of a vector's one gradient, top first. */
const stops = (source, file) => {
  const found = [...source.matchAll(/stop-color="(#[0-9A-Fa-f]{6})"/g)].map((match) => match[1])
  if (found.length < 2) throw new Error(`build-icons: no gradient stops in ${file}`)
  return [found[0], found[found.length - 1]]
}

const [blueTop, blueBottom] = stops(blueMark, 'harnessdesk-icon-blue-transparent.svg')

// The container macOS draws an app icon in.
//
// macOS 26 masks every legacy `.icns` into this shape — Notes, Mail, Claude and
// this app's own bundle icon composite to the same alpha to the pixel, so the
// *app icon* needs nothing from us. A runtime icon is the exception: `app.dock
// .setIcon` goes through `applicationIconImage`, which fills the tile as given
// and is not masked, so a face has to arrive already in this shape or it sits in
// the Dock squarer than everything beside it.
//
// Measured on macOS 26.5.2 from the system's own composite: on the 824 plate, a
// superellipse corner of radius 270/1024 with exponent 2.70, which fits the
// measured edge to 2px. The plate we ship in the .icns is r=226 n=3.68 — the
// pre-26 shape, and still the right one there, since that file is what older
// macOS draws verbatim and macOS 26 re-masks anyway.
const CONTAINER = { radius: 270, exponent: 2.7 }

/**
 * The plate as a path: straight edges, and each corner walked as a superellipse.
 * Sampled rather than fitted to Béziers — this path is generated and never read,
 * and at 96 steps a corner's chord error is under a twentieth of a pixel at 1024.
 */
const containerPath = (x0, y0, side, { radius: r, exponent: n }) => {
  const x1 = x0 + side
  const y1 = y0 + side
  const at = (v) => v.toFixed(2)
  // One quarter, from the edge it leaves to the edge it meets.
  const corner = (cx, cy, sx, sy, xLeads) => {
    const steps = []
    for (let i = 0; i <= 96; i += 1) {
      const t = (i / 96) * (Math.PI / 2)
      const c = Math.cos(t) ** (2 / n)
      const s = Math.sin(t) ** (2 / n)
      steps.push(`L ${at(cx + sx * r * (xLeads ? c : s))} ${at(cy + sy * r * (xLeads ? s : c))}`)
    }
    return steps.join(' ')
  }
  return [
    `M ${at(x0)} ${at(y0 + r)}`,
    corner(x0 + r, y0 + r, -1, -1, true),
    `L ${at(x1 - r)} ${at(y0)}`,
    corner(x1 - r, y0 + r, 1, -1, false),
    `L ${at(x1)} ${at(y1 - r)}`,
    corner(x1 - r, y1 - r, 1, 1, true),
    `L ${at(x0 + r)} ${at(y1)}`,
    corner(x0 + r, y1 - r, -1, 1, false),
    'Z',
  ].join(' ')
}

/** The plate every runtime icon here wears: the 824 plate at +100, in that shape. */
const CONTAINER_D = containerPath(100, 100, 824, CONTAINER)

/** The same icon with its plate re-cut to a given shape. */
const recut = (source, d) => {
  const plate = /(<path id="plate"[^>]*\sd=")[^"]*(")/
  if (!plate.test(source)) throw new Error('build-icons: the plate path is not where it was')
  return source.replace(plate, `$1${d}$2`)
}

// The desktop icon keeps the native plate geometry, with the dimensional mark
// lit independently of that plate. Embed the PNG so librsvg can resolve it in
// the temporary SVG at every iconutil size.
const marks = Object.fromEntries(['blue', 'black', 'white'].map(colour => [
  colour, readFileSync(join(root, 'assets/brand/dimensional', `${colour}.png`)).toString('base64'),
]))

const markImage = (colour, side = 720, opacity = 1) => {
  const inset = (1024 - side) / 2
  return `<image x="${inset}" y="${inset}" width="${side}" height="${side}" opacity="${opacity}" xlink:href="data:image/png;base64,${marks[colour]}"/>`
}

const placeArtwork = (template, image) => {
  const markPath = /<path id="mark"[^>]*\/>/
  if (!markPath.test(template)) throw new Error('build-icons: missing mark on the plate')
  return template.replace('<svg ', '<svg xmlns:xlink="http://www.w3.org/1999/xlink" ')
    .replace(markPath, image)
}

const plated = (template, colour, opacity = 1) => placeArtwork(template, markImage(colour, 720, opacity))

const surface = (top, bottom) =>
  swap(swap(dockLight, 'stop-color="#F2F2F4"', `stop-color="${top}"`),
    'stop-color="#D9D9DE"', `stop-color="${bottom}"`)

// Each mascot is trimmed from its original character sheet. Fit all three
// to the same optical width on the 824px native plate.
const mascots = Object.fromEntries(['blue', 'black', 'white'].map(colour => {
  const png = readFileSync(join(root, 'assets/brand/mascots', `${colour}.png`)).toString('base64')
  return [colour, `<image x="165" y="165" width="694" height="694" xlink:href="data:image/png;base64,${png}"/>`]
}))
const whaleIcons = {
  blue: placeArtwork(surface('#FEFEFD', '#DCE2E9'), mascots.blue),
  black: placeArtwork(surface('#FBF9F4', '#DAD8D4'), mascots.black),
  white: placeArtwork(surface('#DCE7EE', '#A4B7C9'), mascots.white),
}
// --- .icns bundle icons
const icons = [
  { svg: 'harnessdesk-dock-icon-light.svg', icns: 'icon.icns' },
  { svg: 'harnessdesk-dock-icon-dark.svg', icns: 'icon-dark.icns' },
]
// iconutil wants exactly these names; each @2x is the same point size at double pixels.
const slots = [
  ['icon_16x16.png', 16], ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32], ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128], ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256], ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512], ['icon_512x512@2x.png', 1024],
]
for (const { svg, icns } of icons) {
  const work = mkdtempSync(join(tmpdir(), 'harnessdesk-icon-'))
  const iconset = join(work, 'icon.iconset')
  mkdirSync(iconset)
  for (const [name, px] of slots) render(svg, px, px, join(iconset, name))
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(buildDir, icns)])
  rmSync(work, { recursive: true, force: true })
  console.log(`${svg} -> packages/desktop/build/${icns}`)
}

renderSource(recut(dockLight, CONTAINER_D), 512, join(assetsDir, 'dockIcon.png'))

// Keep the persisted colourway IDs and the macOS runtime container.
const faces = [
  ['mark-paper', plated(surface('#FFFFFF', '#EBEEF2'), 'black')],
  ['mark-ink', plated(dockDark, 'white')],
  ['mark-steel', plated(dockDark, 'white', 0.68)],
  ['mark-blueprint', plated(surface(blueTop, blueBottom), 'white')],
  ['mark-blueline', plated(surface('#FFFFFF', '#F5F7FC'), 'blue')],
]
for (const size of [384, 128]) {
  const out = join(root, 'assets/brand/faces', String(size))
  mkdirSync(out, { recursive: true })
  const whales = join(out, 'whales')
  mkdirSync(whales, { recursive: true })
  for (const [id, source] of Object.entries(whaleIcons)) renderSource(recut(source, CONTAINER_D), size, join(whales, `${id}.png`))
  for (const [id, source] of faces) renderSource(recut(source, CONTAINER_D), size, join(out, `${id}.png`))
  renderSource(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1024 1024">${markImage('blue', 1024)}</svg>`, size, join(out, 'mark-plain.png'))
}

// --- Menu-bar status item. A template image is black + alpha; macOS recolours it for
// light and dark menu bars and for the highlighted state. 18pt tall, the menu-bar norm.
render('harnessdesk-menubar-template.svg', 25, 18, join(assetsDir, 'trayTemplate.png'))
render('harnessdesk-menubar-template.svg', 50, 36, join(assetsDir, 'trayTemplate@2x.png'))
console.log('harnessdesk-menubar-template.svg -> packages/desktop/electron/assets/trayTemplate{,@2x}.png')

// --- About window: the mark as an SVG mask, so it takes the text colour in light and dark.
copyFileSync(join(svgs, 'harnessdesk-icon-black-transparent.svg'), join(assetsDir, 'mark.svg'))
console.log('harnessdesk-icon-black-transparent.svg -> packages/desktop/electron/assets/mark.svg')

// --- the renderer's mark. The interface draws every brand on `currentColor` at
// one size, so ours arrives the same way rather than as a black shape that has
// to be special-cased in dark mode. The tight menu-bar crop is the one to take:
// the app-icon versions carries padding meant for a plate nothing draws here.
const markSource = readFileSync(join(svgs, 'harnessdesk-menubar-template.svg'), 'utf8')
writeFileSync(
  join(uiBrandDir, 'mark.svg'),
  markSource
    .replace(/<title>[^<]*<\/title>\s*/, '')
    .replaceAll('fill="#000000"', 'fill="currentColor"'),
)
console.log('harnessdesk-menubar-template.svg -> packages/ui/src/assets/brand/mark.svg')

// --- The status item's menu.
//
// A macOS menu item can carry an image beside its label, and it has to be a
// raster: `nativeImage` has no SVG decoder, and the shell has no build step of
// its own. So the glyphs are rendered here, from the same two collections the
// interface draws from — Lucide for actions, lobe-icons for the makers — and
// checked in beside the app.
//
// Every one is a *template* image: black plus alpha, which macOS recolours for
// a light or dark menu and inverts under the highlight. That is also why a
// brand mark loses its colours here and appears as its silhouette; a menu full
// of little logos in full colour is a menu nobody can read at a glance.
const menuDir = join(assetsDir, 'menu')
const brandsDir = join(assetsDir, 'brands')
mkdirSync(menuDir, { recursive: true })
mkdirSync(brandsDir, { recursive: true })

/** 16pt is the size a menu item's image is drawn at; @2x is the same in pixels doubled. */
const MENU_SIZES = [
  ['', 16],
  ['@2x', 32],
]

const uiRequire = createRequire(join(root, 'packages/ui/package.json'))

// Render the installed components through their public API. The internal
// representation of the path list has changed between Lucide releases.
const { createElement } = uiRequire('react')
const { renderToStaticMarkup } = uiRequire('react-dom/server')
const lucideIcons = uiRequire('lucide-react')

const lucide = name => {
  const componentName = name.split('-').map(word => word[0].toUpperCase() + word.slice(1)).join('')
  const icon = lucideIcons[componentName]
  if (!icon) throw new Error(`lucide: unknown icon ${name}`)
  return renderToStaticMarkup(createElement(icon, { color: '#000000', size: 24 }))
}

/** Menu row -> the glyph the interface already uses for that action. */
const MENU_GLYPHS = {
  'new-session': 'plus',
  'open-folder': 'folder',
  usage: 'gauge',
  settings: 'sliders-horizontal',
  show: 'monitor',
  quit: 'log-out',
}

// An agent's row is drawn with its maker's mark, not a glyph: the row names one
// agent, and the mark is what names it everywhere else in the app.

for (const [row, name] of Object.entries(MENU_GLYPHS)) {
  const source = lucide(name)
  for (const [suffix, px] of MENU_SIZES) renderSource(source, px, join(menuDir, `${row}${suffix}.png`))
}
console.log(`lucide -> packages/desktop/electron/assets/menu/*.png (${Object.keys(MENU_GLYPHS).length} glyphs)`)

// Ours, for the row that is about the app itself. Square here rather than the
// menu-bar crop: it sits in a column of 16pt squares.
for (const [suffix, px] of MENU_SIZES) {
  render('harnessdesk-icon-black-transparent.svg', px, px, join(menuDir, `about${suffix}.png`))
}
console.log('harnessdesk-icon-black-transparent.svg -> packages/desktop/electron/assets/menu/about{,@2x}.png')

/**
 * Every mark the interface can draw beside an agent, read out of `brands.ts`
 * rather than listed again here — for the same reason the Lucide glyphs above
 * are read out of `lucide-react`: the menu and the interface have to name an
 * agent with the same drawing, and a second copy of the list is a second thing
 * to forget. It used to be a copy, and the copy is what left a row with a
 * generic robot beside a name the app itself drew a logo for.
 *
 * The whole list, not the agents half: `brandForRuntime` returns whatever a
 * runtime *declares*, and a hand-written `agents.json` row may declare any key
 * in it. Models never get a menu row, but their marks cost a kilobyte and
 * being a total function costs nothing.
 *
 * The parser is `script/brands.mjs`, and tested there. The floor is the count
 * at the time of writing, and catches a block match that stopped early; lower
 * it only when the list is deliberately cut.
 */
const AGENT_BRANDS = brandsIn(readFileSync(join(root, 'packages/protocol/src/brands.ts'), 'utf8'), 47)

for (const brand of AGENT_BRANDS) {
  const source = readFileSync(uiRequire.resolve(`@lobehub/icons-static-svg/icons/${brand}.svg`), 'utf8')
  for (const [suffix, px] of MENU_SIZES) renderSource(source, px, join(brandsDir, `${brand}${suffix}.png`))
}
console.log(`lobe-icons -> packages/desktop/electron/assets/brands/*.png (${AGENT_BRANDS.length} marks)`)

// The agent with no mark of ours, and the row that has to draw something.
for (const [suffix, px] of MENU_SIZES) renderSource(lucide('bot'), px, join(brandsDir, `agent${suffix}.png`))
console.log('lucide bot -> packages/desktop/electron/assets/brands/agent{,@2x}.png')

/**
 * The README's pictures, shot like a film: recorded frames of the real interface on one backdrop, in one window with one
 * shadow, under a camera that moves in on what matters. Nothing on the interface is redrawn; the labels name who is at
 * work, and the cursor shows where a person presses.
 *
 *   node script/shots/readme-film.mjs --film race --theme light --frames <recorded frames> --out <dir>
 *   node script/shots/readme-film.mjs --still limits --theme dark --source <picture.png> --out <dir>
 *
 * A film writes `readme-<name>-<theme>.webp` (it loops) and `readme-<name>-<theme>-poster.png`; a still writes one PNG.
 * `--at 8.4` writes one moment of a film, to look at a move before waiting for the whole take.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const UI = join(ROOT, 'packages/ui')
const LOOK = {
  light: { ground: '#efefeb', edge: 'rgba(0,0,0,.08)', shadow: '0 2px 6px rgba(20,20,15,.06), 0 30px 70px -18px rgba(20,20,15,.28)', pill: '#1b1b1b', pillInk: '#fff' },
  dark: { ground: '#26262a', edge: 'rgba(255,255,255,.11)', shadow: '0 2px 6px rgba(0,0,0,.3), 0 30px 70px -14px rgba(0,0,0,.6)', pill: '#f4f4f1', pillInk: '#1b1b1b' },
}

/* Every place below is in the source picture's own pixels. A camera key is [second, centre x, centre y, zoom], where zoom 1
   shows the whole window on its backdrop. `start` is where the loop begins, so its first picture is the finished work; with
   `wideOnly` the labels leave as the camera moves in, where the interface's own header names the agent. */
export const FILMS = {
  /* Two agents build one brief, each in a browser of its own; the judge picks; a person merges. */
  race: {
    source: [2400, 1340], sourceFps: 20, stage: [1600, 960], margin: 84, seconds: 12, fps: 20, poster: 11.9, start: 11.2, wideOnly: true,
    // Two games fill the picture and move all the time: a smaller picture at a lower quality, and no frame built from the one before.
    encode: { width: 1200, quality: 28, whole: true },
    camera: [
      [0, 1200, 670, 1], [1.2, 1200, 670, 1], [2.2, 620, 470, 1.72], [3.7, 620, 470, 1.72], [4.8, 1780, 470, 1.72], [6.2, 1780, 470, 1.72],
      [7.3, 1200, 670, 1], [7.7, 1200, 670, 1], [8.6, 1200, 960, 1.5], [10.3, 1200, 960, 1.5], [11.2, 1200, 670, 1], [12, 1200, 670, 1],
    ],
    // Clear of the header, which says who was picked.
    pills: [
      { brand: 'codex', text: 'Codex · Astra 6.3', x: 600, y: -52 },
      { brand: 'claudecode', text: 'Claude Code · Opus 5.6', x: 1800, y: -52 },
    ],
    cursor: [[8.5, 1560, 1190], [9.4, 938, 1062], [10.7, 938, 1062]], press: 9.7,
  },
  /* One job goes round: written, checked, sent back, fixed, checked again, landed, and then it waits for a person. */
  run: {
    source: [2520, 1040], sourceFps: 10, stage: [1600, 740], margin: 64, seconds: 9.2, fps: 20, poster: 8.9, hold: true,
    camera: [
      [0, 1260, 520, 1], [0.8, 1260, 520, 1], [1.8, 1250, 590, 1.55], [4.4, 1250, 590, 1.55], [5.8, 1690, 590, 1.55],
      [7.6, 1690, 590, 1.55], [8.6, 1260, 520, 1], [9.2, 1260, 520, 1],
    ],
    pills: [
      { brand: 'codex', text: 'Codex', x: 450, y: 262 },
      { brand: 'claudecode', text: 'Claude Code', x: 1610, y: 250 },
      { brand: 'codex', text: 'Codex', x: 1372, y: 706 },
    ],
  },
}

/* A still is one window on the same backdrop, cut off by the picture's lower edge, as a camera close to a page sees it. */
export const STILL = { stage: [520, 340], inset: 34, top: 30 }

const ease = t => t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2
export const along = (keys, at) => {
  if (at <= keys[0][0]) return keys[0].slice(1)
  for (let i = 1; i < keys.length; i += 1) {
    const [from, ...a] = keys[i - 1]; const [to, ...b] = keys[i]
    if (at <= to) { const k = ease((at - from) / (to - from)); return a.map((value, n) => value + (b[n] - value) * k) }
  }
  return keys.at(-1).slice(1)
}

const mark = brand => readFileSync(join(UI, `node_modules/@lobehub/icons-static-svg/icons/${brand}.svg`), 'utf8').replace(/<title>.*?<\/title>/s, '')
const font = () => {
  return `@font-face{font-family:Geist;font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(join(UI, 'src/assets/fonts/geist-latin.woff2')).toString('base64')})}`
}
const base = look => `<style>${font()}*{box-sizing:border-box;margin:0}html,body{background:transparent}
#stage{position:relative;overflow:hidden;background:${look.ground};font-family:Geist,sans-serif}
#window{position:absolute;overflow:hidden;box-shadow:${look.shadow},0 0 0 1px ${look.edge}}
.pill{position:absolute;display:flex;align-items:center;gap:10px;height:44px;padding:0 20px 0 16px;border-radius:22px;background:${look.pill};color:${look.pillInk};font-size:21px;font-weight:560;white-space:nowrap;box-shadow:0 8px 22px -6px rgba(0,0,0,.35)}
.pill svg{width:22px;height:22px}</style>`

const film = async (page, name, theme, frames, out, at) => {
  const shot = FILMS[name]; const look = LOOK[theme]
  const [width, height] = shot.stage; const [sw, sh] = shot.source
  const fit = Math.min((width - shot.margin * 2) / sw, (height - shot.margin * 2 + 20) / sh)
  await page.setViewportSize({ width, height })
  await page.setContent(`${base(look)}<style>#window{border-radius:16px;transform-origin:0 0}#window img{display:block;width:100%;height:100%}
#cursor{position:absolute;width:40px;height:40px;filter:drop-shadow(0 3px 5px rgba(0,0,0,.35))}#ring{position:absolute;border-radius:50%;background:#3458f0}</style>
<div id="stage" style="width:${width}px;height:${height}px;border-radius:24px"><div id="window"><img id="frame"></div>
${shot.pills.map(one => `<div class="pill">${mark(one.brand)}${one.text}</div>`).join('')}
<div id="ring"></div><svg id="cursor" viewBox="0 0 24 24"><path d="M5 2.5v17l4.3-4 2.7 6.2 2.9-1.3-2.7-6h6z" fill="#111" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg></div>`)
  const pictures = readdirSync(frames).filter(file => /^f\d+\.png$/.test(file)).sort()
  const folder = at === undefined ? mkdtempSync(join(tmpdir(), 'readme-film-')) : out
  const moments = at === undefined ? Array.from({ length: Math.round(shot.seconds * shot.fps) }, (_, n) => (n / shot.fps + (shot.start ?? 0)) % shot.seconds) : at
  const files = []
  const take = async (second, path) => {
    const picture = pictures[Math.min(pictures.length - 1, Math.floor(second * shot.sourceFps + 1e-6))]
    const [x, y, zoom] = along(shot.camera, second)
    const cursor = shot.cursor ? along(shot.cursor, second) : null
    await page.evaluate(async ({ src, x, y, zoom, fit, width, height, sw, sh, pills, cursor, press }) => {
      const image = document.getElementById('frame')
      if (image.dataset.src !== src.key) { image.src = src.url; image.dataset.src = src.key; await image.decode() }
      const scale = fit * zoom
      const left = width / 2 - x * scale; const top = height / 2 - y * scale
      const pane = document.getElementById('window')
      pane.style.cssText = `left:${left}px;top:${top}px;width:${sw * scale}px;height:${sh * scale}px;border-radius:${16 * Math.sqrt(zoom)}px`
      document.querySelectorAll('.pill').forEach((node, n) => {
        const grow = 1 + (zoom - 1) * .35
        node.style.cssText = `left:${left + pills[n].x * scale}px;top:${top + pills[n].y * scale}px;transform:translate(-50%,-50%) scale(${grow});opacity:${pills[n].on}`
      })
      const point = document.getElementById('cursor'); const ring = document.getElementById('ring')
      point.style.opacity = cursor ? cursor.on : 0
      if (cursor) {
        const cx = left + cursor.x * scale; const cy = top + cursor.y * scale
        point.style.left = `${cx - 8}px`; point.style.top = `${cy - 4}px`; point.style.transform = `scale(${press.down ? .86 : 1})`
        const size = 20 + press.age * 90
        ring.style.cssText = `left:${cx - size / 2}px;top:${cy - size / 2}px;width:${size}px;height:${size}px;opacity:${press.age > 0 && press.age < 1 ? (1 - press.age) * .4 : 0}`
      } else ring.style.opacity = 0
    }, {
      src: { key: picture, url: `data:image/png;base64,${readFileSync(join(frames, picture)).toString('base64')}` },
      x, y, zoom, fit, width, height, sw, sh,
      pills: shot.pills.map(one => ({ ...one, on: shot.wideOnly ? Math.max(0, 1 - (zoom - 1) * 5) : 1 })),
      cursor: cursor && { x: cursor[0], y: cursor[1], on: Math.max(0, Math.min(1, (second - shot.cursor[0][0]) / .25, (shot.cursor.at(-1)[0] + .25 - second) / .25)) },
      press: { down: shot.press !== undefined && second >= shot.press && second < shot.press + .15, age: shot.press === undefined ? 0 : (second - shot.press) / .5 },
    })
    await page.locator('#stage').screenshot({ path, omitBackground: true })
    files.push(path)
  }
  for (const [n, second] of moments.entries()) await take(second, join(folder, at === undefined ? `f${String(n).padStart(4, '0')}.png` : `${name}-${theme}-${second.toFixed(1)}.png`))
  if (at !== undefined) return
  await take(shot.poster, join(out, `readme-${name}-${theme}-poster.png`)); files.pop()
  // One duration for each picture that differs from the one before it, so a held shot costs one frame.
  const unique = []
  for (const file of files) {
    const bytes = readFileSync(file)
    if (unique.length && bytes.equals(unique.at(-1).bytes)) unique.at(-1).ms += 1000 / shot.fps
    else unique.push({ file, bytes, ms: 1000 / shot.fps })
  }
  if (shot.hold) unique.at(-1).ms += 1600
  const shape = shot.encode?.whole ? ['-kmin', '0', '-kmax', '1'] : ['-mixed']
  execFileSync('img2webp', ['-loop', '0', ...shape, ...unique.flatMap(({ file, ms }) => ['-d', String(Math.round(ms)), '-lossy', '-q', String(shot.encode?.quality ?? 60), '-m', '4', file]), '-o', join(out, `readme-${name}-${theme}.webp`)], { stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 1 << 28 })
  rmSync(folder, { recursive: true, force: true })
}

const still = async (page, name, theme, source, out) => {
  const look = LOOK[theme]; const [width, height] = STILL.stage
  await page.setViewportSize({ width, height })
  await page.setContent(`${base(look)}<div id="stage" style="width:${width}px;height:${height}px;border-radius:12px">
<div id="window" style="left:${STILL.inset}px;right:${STILL.inset}px;top:${STILL.top}px;border-radius:12px"><img style="display:block;width:100%" src="data:image/png;base64,${readFileSync(source).toString('base64')}"></div></div>`)
  await page.locator('#stage').screenshot({ path: join(out, `readme-${name}-${theme}.png`), omitBackground: true })
}

const main = async () => {
  const { values } = parseArgs({ options: {
    film: { type: 'string' }, still: { type: 'string' }, theme: { type: 'string' }, frames: { type: 'string' }, source: { type: 'string' }, out: { type: 'string' }, at: { type: 'string', multiple: true },
  } })
  const from = values.film ? values.frames : values.source
  if (!values.out || !LOOK[values.theme] || !from || !existsSync(from) || Boolean(values.film) === Boolean(values.still) || (values.film && !FILMS[values.film])) {
    throw new Error(`usage: readme-film.mjs --theme light|dark --out <dir> (--film ${Object.keys(FILMS).join('|')} --frames <dir> [--at <second>] | --still <name> --source <png>)`)
  }
  const out = resolve(values.out); mkdirSync(out, { recursive: true })
  const module = await import(pathToFileURL(createRequire(join(ROOT, 'package.json')).resolve('@playwright/test')).href)
  const browser = await (module.chromium ?? module.default.chromium).launch()
  try {
    const page = await browser.newPage({ deviceScaleFactor: values.film ? (FILMS[values.film].encode?.width ?? FILMS[values.film].stage[0]) / FILMS[values.film].stage[0] : 2 })
    if (values.film) await film(page, values.film, values.theme, from, out, values.at?.map(Number))
    else await still(page, values.still, values.theme, from, out)
  } finally { await browser.close() }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main()

/**
 * The README's feature pictures: the website's own scenes (packages/ui/site-demo, the views
 * harnessdesk.app embeds live), opened headlessly at device scale 2 in both themes. A scene that
 * plays a loop is recorded as frames over one pass of it; every scene also gets its reduced-motion
 * still, which is the poster. Frames only; script/shots/readme-film.mjs turns them into the README's pictures.
 *
 * The README's tiles the website has no scene for (a switch, a walkthrough, computer use, a plugin's panel) are stills of the
 * shipped screens as the preview page composes them over synthetic stores (packages/ui/preview.html):
 * README_STILLS names each one's view and crop. Same device scale, same clock, same audit.
 *
 *   node script/shots/readme-scenes.mjs --out /tmp/hd-scenes [--scene showcase-run] [--still switch] [--theme dark]
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { COLLECT, textReasons, USER } from './audit.mjs'

const app = join(dirname(fileURLToPath(import.meta.url)), '../..')
const { values } = parseArgs({ options: { out: { type: 'string' }, scene: { type: 'string', multiple: true }, still: { type: 'string', multiple: true }, theme: { type: 'string' },
  fps: { type: 'string', default: '10' } } })
if (!values.out) throw new Error('--out is required')
const fps = Number(values.fps)

/* Seconds of motion to record from the start of the loop; a scene without one is a still. The Run's last step lands at
   6.6 s (site-demo/showcase.tsx). */
export const README_SCENES = {
  'showcase-run': { seconds: 9.4 },
  'close-limits': { view: 'dashboard-limits', close: [580, 420] },
  'close-flows': { view: 'tour-flows', close: [464, 384], flow: 'Write and review' },
}

/* The preview page's view (its query) for each still, the element it is cropped to, and the camera's
   width. Every person, phone and app on them is the fixture's placeholder. */
export const README_STILLS = {
  switch: { query: 'readme-tile=switch', crop: '[data-readme-tile]', width: 560, height: 800 },
  walkthrough: { query: 'readme-tile=walkthrough', crop: '[data-readme-tile]', width: 560, height: 800 },
  plugin: { query: 'readme-tile=plugin', crop: '[data-readme-tile]', width: 560, height: 800 },
  computer: { query: 'readme-tile=computer', crop: '[data-readme-tile]', width: 560, height: 800 },
}

const scenesAsked = values.scene ?? [], stillsAsked = values.still ?? []
const scenes = scenesAsked.length || stillsAsked.length ? scenesAsked : Object.keys(README_SCENES)
const stills = scenesAsked.length || stillsAsked.length ? stillsAsked : Object.keys(README_STILLS)
const themes = values.theme ? [values.theme] : ['light', 'dark']
const require = createRequire(join(app, 'packages/ui/package.json'))
const { createServer } = await import(pathToFileURL(require.resolve('vite')))
const playwright = await import(pathToFileURL(createRequire(join(app, 'package.json')).resolve('@playwright/test')))
const { chromium } = playwright.chromium ? playwright : playwright.default
const server = await createServer({ configFile: join(app, 'packages/ui/vite.site-demo.config.ts'),
  server: { host: '127.0.0.1', port: 0, strictPort: true }, logLevel: 'error' })
await server.listen()
const origin = server.resolvedUrls.local[0]
const browser = await chromium.launch({ headless: true })
try {
  for (const name of scenes) {
    const scene = README_SCENES[name]
    if (!scene) throw new Error(`No README scene named ${name}`)
    for (const theme of themes) {
      const out = join(values.out, name, theme)
      mkdirSync(out, { recursive: true })
      const open = async motion => {
        const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: 1600, height: 900 },
          timezoneId: 'America/Los_Angeles', reducedMotion: motion === 'reduce' ? 'reduce' : 'no-preference' })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        await page.clock.install({ time: new Date('2026-10-20T17:00:00Z') })
        await page.emulateMedia({ colorScheme: theme })
        await page.goto(`${origin}index.html?view=${scene.view ?? name}&theme=${theme}${motion === 'reduce' ? '&motion=reduce' : ''}`)
        const frame = page.locator('[data-site-scene]')
        await frame.waitFor()
        /* A close-up is the same page in a narrow window, so its type stays readable in a tile half the README wide. */
        if (scene.close) await frame.evaluate((node, [width, height]) => {
          const whole = node.style.width
          for (const one of [node, ...node.querySelectorAll('[style]')]) if (one.style.width === whole) one.style.width = `${width}px`
          node.style.height = `${height}px`
        }, scene.close)
        // A still settles first; a loop is recorded from where it starts, so it does not wait.
        if (motion === 'reduce') await page.clock.runFor(2500)
        /* The Flows page is a long list; bring the one this picture is about to the top. */
        if (scene.flow) await frame.evaluate((node, title) => {
          const heading = [...node.querySelectorAll('*')].find(one => !one.childElementCount && one.textContent.trim() === title)
          let pane = heading?.parentElement
          while (pane && !(pane.scrollHeight > pane.clientHeight && /auto|scroll/.test(getComputedStyle(pane).overflowY))) pane = pane.parentElement
          if (!heading || !pane) throw new Error(`No Flow on the page is called ${title}`)
          pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 38
        }, scene.flow)
        // The App hands focus to its first control as it opens; the scene blurs it after a beat.
        await page.mouse.move(0, 899)
        const audit = async () => {
          const reasons = textReasons(await page.evaluate(COLLECT), { user: USER })
          if (reasons.length) throw new Error(`${name}: unpublishable frame: ${reasons.join('\n')}`)
          if (errors.length) throw new Error(`${name}: page errors: ${errors.join('\n')}`)
        }
        return { page, frame, audit }
      }
      /* The poster: the scene as a visitor with reduced motion sees it, settled. */
      {
        const { page, frame, audit } = await open('reduce')
        await audit()
        await frame.screenshot({ path: join(out, 'poster.png') })
        await page.close()
      }
      if (!scene.seconds) continue
      const { page, frame, audit } = await open('motion')
      /* Hold time still, so a frame's capture never costs the loop any of its own time. */
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 50))
      const step = () => page.clock.runFor(1000 / fps)
      let n = 0
      for (; n < scene.seconds * fps; n++) {
        if (n % fps === 0) await audit()
        await frame.screenshot({ path: join(out, `f${String(n).padStart(4, '0')}.png`) })
        await step()
      }
      await audit()
      writeFileSync(join(out, 'frames.json'), JSON.stringify({ scene: name, theme, fps, frames: n }, null, 2))
      await page.close()
    }
  }
  if (stills.length) {
    const preview = await createServer({ root: join(app, 'packages/ui'), server: { host: '127.0.0.1', port: 0, strictPort: true }, logLevel: 'error' })
    await preview.listen()
    try {
      for (const name of stills) {
        const still = README_STILLS[name]
        if (!still) throw new Error(`No README still named ${name}`)
        for (const theme of themes) {
          const out = join(values.out, `still-${name}`, theme)
          mkdirSync(out, { recursive: true })
          const page = await browser.newPage({ deviceScaleFactor: 2, viewport: { width: still.width, height: still.height },
            timezoneId: 'America/Los_Angeles', reducedMotion: 'reduce' })
          const errors = []
          page.on('pageerror', error => errors.push(error.message))
          await page.clock.install({ time: new Date('2026-11-10T18:00:00Z') })
          await page.emulateMedia({ colorScheme: theme })
          await page.goto(`${preview.resolvedUrls.local[0]}preview.html?${still.query}&theme=${theme}`)
          const crop = page.locator(still.crop).first()
          await crop.waitFor()
          await page.clock.runFor(2500)
          await page.mouse.move(0, still.height - 1)
          const reasons = textReasons(await page.evaluate(COLLECT), { user: USER })
          if (reasons.length) throw new Error(`${name}: unpublishable frame: ${reasons.join('\n')}`)
          if (errors.length) throw new Error(`${name}: page errors: ${errors.join('\n')}`)
          await crop.screenshot({ path: join(out, 'poster.png') })
          await page.close()
        }
      }
    } finally {
      await preview.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}

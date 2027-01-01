import { expect, test, type JSHandle, type Locator, type Page } from '@playwright/test'

import { openThisBox } from './composer-box'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

/**
 * A message box nobody writes in is one 44px line, and it opens upwards to
 * 84px (docs/decisions.md, "A box nobody writes in is one line"). What a
 * person reads, the coin they aim at and the page beside it stay where they
 * are, whichever of the two it is.
 */
const REST = 44, OPEN = 84, STRIP = 36, CORNER = 16, STEP = 8
const WIDTHS = [1440, 480, 360] as const

const settled = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
const open = async (page: Page, query: string, width: number, height: number) => {
  await page.setViewportSize({ width, height })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/preview.html?${query}`)
  await page.evaluate(async () => { await document.fonts.ready })
}
/** The box in sight: a split keeps its other chats, and their boxes, off to the side. */
const boxOf = (scope: Locator) => scope.locator('[data-slot="composer"]:not([data-slot="side-by-side-tile"][data-hidden] *)').filter({ visible: true }).first()
const fieldOf = (scope: Locator) => boxOf(scope).locator('[data-slot="composer-text"]')

/** What scrolls a chat's messages; a Team's stream is one too. The Lead's page keeps the chat it was opened from, out of reach. */
const THREAD = '[data-slot="conversation-thread"]:not([inert] *), [data-slot="room-stream"]'
interface Marks { readonly box: Element; readonly threads: readonly Element[]; readonly lines: readonly { readonly words: Range; readonly at: number }[]; readonly clear: readonly number[] }
/**
 * The box, and in every chat in sight the last line of words that stands clear of it: the very words, so a line that
 * moves is seen to move. `clear` is the room from a chat's last words of all to what stands at its foot.
 */
const mark = (scope: Locator): Promise<JSHandle<Marks>> => scope.evaluateHandle((root, threadOf) => {
  const shown = (node: Element) => {
    const box = node.getBoundingClientRect()
    return box.width > 0 && box.height > 0 && box.right > 0 && box.left < innerWidth && !node.closest('[data-slot="side-by-side-tile"][data-hidden], [hidden]')
  }
  const box = [...root.querySelectorAll('[data-slot="composer"]')].find(shown)!
  const threads = [...root.querySelectorAll(threadOf)].filter(shown)
  const clear: number[] = []
  const lines = threads.map(thread => {
    const view = thread.getBoundingClientRect(), strips = [...thread.closest('[data-slot="conversation-shell"]')?.querySelectorAll('[data-strip]') ?? []].filter(shown)
    const foot = Math.min(view.bottom, ...[...strips, box].map(node => node.getBoundingClientRect().top))
    const words = document.createTreeWalker(thread, NodeFilter.SHOW_TEXT)
    let last: Marks['lines'][number] | null = null, lowest = -Infinity, end = -Infinity
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      const holder = node.parentElement!
      // Words for a screen reader alone stand in a box of one pixel.
      if (!node.textContent!.trim() || holder.clientWidth === 1 || !holder.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const [at, line] of [...range.getClientRects()].entries()) {
        if (line.height <= 1) continue
        end = Math.max(end, line.bottom)
        if (line.top >= view.top && line.bottom <= foot + 0.5 && line.bottom > lowest) { last = { words: range, at }; lowest = line.bottom }
      }
    }
    if (!last) throw new Error('a chat shows no line to hold on to')
    clear.push(foot - end)
    return last
  })
  return { box, threads, lines, clear }
}, THREAD)
const read = (marks: JSHandle<Marks>) => marks.evaluate(({ box, lines }) => {
  const round = (value: number) => Math.round(value * 10) / 10
  const own = box.getBoundingClientRect(), coin = [...box.querySelectorAll('[data-slot="composer-send"]')].filter(node => node.getClientRects().length > 0).at(-1)!.getBoundingClientRect()
  return { height: round(own.height), stays: { bottom: round(own.bottom), left: round(own.left), width: round(own.width), coin: [coin.x, coin.y, coin.width].map(round),
    lines: lines.map(({ words, at }) => round(words.getClientRects()[at]?.top ?? Number.NaN)) } }
})
/** `over` pixels from the end, or in the middle of what there is. Rows of a long chat are measured as they are drawn, so it is asked for until it holds. */
const scrollChats = (scope: Locator, over: number | 'middle') => scope.locator(THREAD).filter({ visible: true }).evaluateAll(async (threads, to) => {
  const rooms: number[] = []
  for (const thread of threads) {
    if (thread.closest('[data-slot="side-by-side-tile"][data-hidden]')) continue
    let still = 0
    for (let turn = 0; turn < 60 && still < 4; turn += 1) {
      const room = thread.scrollHeight - thread.clientHeight, at = to === 'middle' ? Math.floor(room / 2) : room - to
      still = Math.abs(thread.scrollTop - at) <= 1 || (to === 'middle' && turn > 0) ? still + 1 : 0
      if (still === 0) thread.scrollTop = at
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    }
    if (still < 4) throw new Error(`a chat does not stand still: ${thread.scrollTop} of ${thread.scrollHeight - thread.clientHeight}`)
    rooms.push(thread.scrollHeight - thread.clientHeight)
  }
  return rooms
}, over)
/** Somewhere else: a press in the chat, on none of its words. */
const leave = async (scope: Locator) => {
  await scope.locator(THREAD).and(scope.locator(':not([data-slot="side-by-side-tile"][data-hidden] *)')).filter({ visible: true }).first().click({ position: { x: 14, y: 6 } })
  await expect(boxOf(scope)).toHaveAttribute('data-resting', '')
  await settled(scope.page())
}

interface Place { readonly name: string; readonly query: string; readonly frame?: string; readonly chats: number; readonly heights?: Partial<Record<number, number>> }
const PLACES: readonly Place[] = [
  { name: 'a chat', query: 'frame-wall=conversation', chats: 1, heights: { 1440: 520 } },
  { name: "a Team's chat", query: 'team-frame=chat&history=1000', chats: 1 },
  { name: 'two chats', query: 'isolate&side-by-side', frame: 'side-by-side-two', chats: 2 },
  { name: 'four chats', query: 'isolate&side-by-side', frame: 'side-by-side-four', chats: 4 },
  { name: 'the Lead', query: 'lead-synthetic=work-proof&lead-view=window', chats: 1, heights: { 1440: 520, 480: 520, 360: 520 } },
]
for (const place of PLACES) for (const width of WIDTHS) {
  test(`${place.name} at ${width}: the box opens upwards and nothing that is read moves`, async ({ page }) => {
    await open(page, place.query, width, place.heights?.[width] ?? 900)
    const scope = place.frame ? page.locator(`[data-frame-id="${place.frame}"]`) : page.locator('body')
    if (place.frame) await scope.scrollIntoViewIfNeeded()
    await expect(boxOf(scope)).toHaveAttribute('data-resting', '')
    // In a narrow room a split shows one of its chats.
    const chats = width === 1440 ? place.chats : 1
    for (const where of ['the end', 'the middle'] as const) {
      const rooms = await scrollChats(scope, where === 'the middle' ? 'middle' : 0)
      expect(rooms.length, 'every chat in sight is watched').toBe(chats)
      // A chat that has nothing to scroll has no middle, and the check of one would prove nothing.
      for (const room of rooms) expect(room, `${where}: the chat is longer than its room`).toBeGreaterThan(20)
      const marks = await mark(scope), rest = await read(marks)
      expect(rest.height, `${where}: at rest`).toBe(REST)
      await fieldOf(scope).click()
      await expect(boxOf(scope)).not.toHaveAttribute('data-resting')
      await settled(page)
      const opened = await read(marks)
      expect(opened.height, `${where}: open`).toBe(OPEN)
      expect(opened.stays, `${where}: what stays as it opens`).toEqual(rest.stays)
      // The end of a chat is clear of the open box too, with what stands over it.
      if (where === 'the end') for (const room of await (await mark(scope)).evaluate(({ clear }) => clear)) expect(room, 'the last words stand clear of the open box').toBeGreaterThanOrEqual(0)
      await leave(scope)
      expect(await read(marks), `${where}: resting again`).toEqual(rest)
    }
  })
}

/** A person's press: the button is down for a moment, and whatever moves in that moment moves under it. */
const press = async (page: Page, target: Locator, at?: { readonly x: number }) => {
  const box = (await target.boundingBox())!
  await page.mouse.move(box.x + (at?.x ?? box.width / 2), box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(90)
  await page.mouse.up()
}
const DOCKED = 'frame-wall=conversation&frame-approval-dock=edit&frame-approval-bars&frame-approval-arrival'
const NOTED = '[data-frame-id="coverage-notice-composer-strip"]'
for (const [what, query, name, scoped] of [
  ['the goal', DOCKED, 'Clear goal', 'body'],
  ['the messages that wait', DOCKED, 'Show messages', 'body'],
  ['a server', 'frame-wall=conversation&frame-servers=1', 'Stop storefront', 'body'],
  ['a note', 'notice-placement', 'Dismiss', NOTED],
] as const) test(`a press on ${name} lands on ${what} while the box is open and empty`, async ({ page }) => {
  await open(page, query, 1440, 800)
  const scope = page.locator(scoped), target = scope.locator('[data-slot="conversation-dock"]').getByRole('button', { name, exact: true })
  await target.scrollIntoViewIfNeeded()
  await fieldOf(scope).click()
  await expect(boxOf(scope)).not.toHaveAttribute('data-resting')
  await expect(fieldOf(scope)).toHaveValue('')
  await page.evaluate(() => {
    const seen: string[] = []
    Object.assign(window, { __pressed: seen })
    for (const type of ['pointerdown', 'click']) document.addEventListener(type, event => {
      const on = (event.target as Element).closest('button')
      seen.push(`${type} ${on?.getAttribute('aria-label') ?? on?.textContent ?? 'beside every button'}`)
    }, true)
  })
  await press(page, target)
  expect(await page.evaluate(() => (window as unknown as { __pressed: string[] }).__pressed)).toEqual([`pointerdown ${name}`, `click ${name}`])
  if (what === 'the messages that wait') await expect(page.getByRole('list', { name: 'Waiting messages' }).getByRole('listitem')).toHaveCount(3)
})

for (const [what, query, name] of [
  ['the messages that wait', DOCKED, /^Show messages$/],
  ['running work', 'frame-wall=conversation&frame-rail=full', /^Show the 2 running /],
] as const) for (const first of ['at rest', 'open'] as const) test(`a press on the words of ${what} opens them, and another closes them, with the box ${first}`, async ({ page }) => {
  await open(page, query, 1440, 800)
  const scope = page.locator('body'), fold = page.locator('[data-slot="conversation-dock"] [data-strip] button[aria-expanded]').filter({ visible: true })
  const strip = page.locator('[data-slot="conversation-dock"] [data-strip]').filter({ has: page.getByRole('button', { name }) })
  await expect(strip).toHaveCount(1)
  if (first === 'open') await fieldOf(scope).click()
  // The line, wherever it stands once its rows are under it; its arrow is at the far end.
  const line = page.locator('[data-slot="conversation-dock"] [data-strip]').filter({ has: page.locator('button[aria-expanded]') }).locator('[data-part="strip-line"]')
  for (const opened of ['true', 'false']) {
    const box = (await line.boundingBox())!
    expect((await fold.boundingBox())!.x - box.x, 'the press is on the words, not on the arrow').toBeGreaterThan(200)
    await press(page, line, { x: 100 })
    await expect(fold).toHaveAttribute('aria-expanded', opened)
  }
})

for (const [where, query, frame] of [
  ['a chat', 'frame-wall=conversation&frame-sidebar-hidden=1&frame-approval-dock=kind-command&frame-no-queue', null],
  ['four chats', 'isolate&side-by-side&approval-dock=4', 'side-by-side-four'],
] as const) test(`a sentence that begins with a number is a message, not an answer, in ${where}`, async ({ page }) => {
  await open(page, query, 1440, 1_000)
  const scope = frame ? page.locator(`[data-frame-id="${frame}"]`) : page.locator('body')
  if (frame) {
    // As tall as a window has it: a short tile folds its request into one line.
    await scope.locator('[data-side-by-side-container]').evaluate(node => { (node as HTMLElement).style.height = '900px' })
    await scope.scrollIntoViewIfNeeded()
  }
  const requests = scope.locator('[data-chat-request]').filter({ visible: true }), field = fieldOf(scope)
  await expect(requests.first()).toBeVisible()
  // Long enough for a digit on the card to be taken as an answer.
  await page.waitForTimeout(1_500)
  const heights = () => requests.evaluateAll(cards => cards.map(card => Math.round(card.getBoundingClientRect().height)))
  const before = await heights()
  // The keyboard alone does not open the box: this is where a chat that opens leaves the person.
  await field.focus()
  await expect(boxOf(scope)).toHaveAttribute('data-resting', '')
  await page.keyboard.type('2. bump the version', { delay: 30 })
  await expect(field).toHaveValue('2. bump the version')
  await expect(field).toBeFocused()
  await expect(boxOf(scope)).not.toHaveAttribute('data-resting')
  await page.waitForTimeout(500)
  expect(await heights(), 'every request is still there, as tall as it was').toEqual(before)
})

test('a send rests the box and keeps the keyboard, and the next letter opens it', async ({ page }) => {
  await open(page, DOCKED, 1440, 800)
  const scope = page.locator('body'), field = fieldOf(scope), box = boxOf(scope)
  await field.click()
  await page.keyboard.type('Check the empty state')
  expect((await box.boundingBox())!.height).toBe(OPEN)
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('')
  await expect(page.locator('[data-queue]').first()).toContainText('4')
  await expect(box).toHaveAttribute('data-resting', '')
  expect((await box.boundingBox())!.height).toBe(REST)
  await expect(field).toBeFocused()
  await page.keyboard.type('n')
  await expect(field).toHaveValue('n')
  await expect(box).not.toHaveAttribute('data-resting')
  expect((await box.boundingBox())!.height).toBe(OPEN)
})

for (const width of WIDTHS) test(`the facts stand on the line of the words at ${width}, and what does not fit is out of sight`, async ({ page }) => {
  await open(page, 'notice-placement', width, 1_000)
  const read = await page.locator('[data-slot="composer"][data-resting]').evaluateAll(boxes => boxes.flatMap(box => {
    const facts = box.querySelector<HTMLElement>('[data-slot="composer-facts"]'), field = box.querySelector('textarea')!
    if (!facts?.offsetWidth) return []
    const style = getComputedStyle(field), words = field.getBoundingClientRect().top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2
    const end = facts.getBoundingClientRect().bottom
    return [[...facts.children].map(fact => {
      const range = document.createRange()
      range.selectNodeContents(fact)
      const line = range.getBoundingClientRect()
      return line.top >= end ? 'out of sight' : Math.abs((line.top + line.bottom) / 2 - words) <= 1 ? 'on the line' : `${((line.top + line.bottom) / 2 - words).toFixed(1)}px off it`
    })]
  }))
  expect(read.length).toBeGreaterThan(3)
  for (const facts of read) {
    expect(facts[0]).toBe('on the line')
    for (const fact of facts) expect(['on the line', 'out of sight']).toContain(fact)
  }
})

test('the facts on the resting line open the box from the keyboard', async ({ page }) => {
  await open(page, 'frame-wall=conversation', 1440, 800)
  const box = boxOf(page.locator('body'))
  await fieldOf(page.locator('body')).focus()
  await page.keyboard.press('Tab')
  await expect(box.locator('[data-slot="composer-facts"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(box).not.toHaveAttribute('data-resting')
  await expect(fieldOf(page.locator('body'))).toBeFocused()
})

/**
 * The preview's host takes no message. Here a chat's takes one as the real host does, and the chat is at work from then
 * on; a split's store, which the preview wraps, hands out and stops by itself. Answers what was asked, in order.
 */
const takesMessages = (scope: Locator) => boxOf(scope).evaluateHandle(node => {
  interface Fiber { readonly return: Fiber | null; readonly memoizedProps: { readonly store?: Store } | null }
  interface Store { readonly transport: { request: (method: string, params?: unknown, options?: unknown) => Promise<unknown>; readonly handlers: { onEvent: (runtime: unknown, event: unknown) => void } }
    teamHandout: (room: string, text: string, to: readonly unknown[]) => Promise<unknown>; interrupt: (key: string) => Promise<boolean>
    getSnapshot(): { readonly activeSessionKey: string; readonly sessions: ReadonlyMap<string, { readonly id: string; readonly runtime: unknown }> } }
  let fiber = (node as unknown as Record<string, Fiber | null>)[Object.keys(node).find(key => key.startsWith('__reactFiber$'))!] ?? null
  while (fiber && !fiber.memoizedProps?.store?.transport) fiber = fiber.return
  const store = fiber!.memoizedProps!.store!, transport = store.transport, answer = transport.request, asked: string[] = []
  if (node.closest('[data-shared-composer]')) {
    store.teamHandout = async (_room, _text, to) => { asked.push('send'); return { batch: 'batch', delivered: to.length, queued: 0, refused: 0 } }
    store.interrupt = async () => { asked.push('stop'); return true }
  } else transport.request = async (method, params, options) => {
    if (method === 'turn/interrupt') { asked.push('stop'); return null }
    if (method !== 'turn/queue') return answer.call(transport, method, params, options)
    asked.push('send')
    const snapshot = store.getSnapshot(), session = snapshot.sessions.get(snapshot.activeSessionKey)!
    transport.handlers.onEvent(session.runtime, { type: 'turn/started', sessionId: session.id, turn: { id: 'sent', status: 'inProgress', startedAt: Date.now(), items: [] } })
    transport.handlers.onEvent(session.runtime, { type: 'session/status', sessionId: session.id, status: { type: 'active' } })
    return { queuedId: null, sent: true }
  }
  return asked
})
for (const [where, query, frame, stopName] of [
  ['a chat', 'frame-wall=conversation', null, 'Stop'],
  ['four chats', 'isolate&side-by-side', 'side-by-side-four', 'Stop addressed agents'],
] as const) test(`a double press on Send stops nothing and keeps the keyboard in ${where}`, async ({ page }) => {
  await open(page, query, 1440, 900)
  const scope = frame ? page.locator(`[data-frame-id="${frame}"]`) : page.locator('body'), field = fieldOf(scope), box = boxOf(scope)
  if (frame) await scope.scrollIntoViewIfNeeded()
  const asked = await takesMessages(scope)
  // A person reaches Send long after the press that opened the box; its tools take none for a moment.
  await openThisBox(box)
  await page.keyboard.type('Check the empty state')
  const send = (await box.getByRole('button', { name: 'Send', exact: true }).boundingBox())!, stop = box.getByRole('button', { name: stopName, exact: true })
  await page.mouse.move(send.x + send.width / 2, send.y + send.height / 2)
  await page.mouse.down({ clickCount: 1 })
  await page.mouse.up({ clickCount: 1 })
  // By the second half of the press Stop stands where Send was, under the pointer.
  await expect(stop).toBeVisible()
  await expect.poll(() => stop.boundingBox()).toEqual(send)
  await page.waitForTimeout(60)
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.up({ clickCount: 2 })
  await page.waitForTimeout(900)
  expect(await asked.evaluate(names => [...names])).toEqual(['send'])
  await expect(stop).toBeEnabled()
  await expect(box).toHaveAttribute('data-resting', '')
  await expect(field).toBeFocused()
  await page.keyboard.type('and then')
  await expect(field).toHaveValue('and then')
  // The same place does stop them, pressed on its own.
  await field.fill('')
  await expect(stop).toBeVisible()
  await page.waitForTimeout(500)
  await stop.click()
  await expect.poll(() => asked.evaluate(names => names[1])).toBe('stop')
})

test('after a message of nine lines the air over the box is what it was, and the next letter moves no line', async ({ page }) => {
  await open(page, DOCKED, 1440, 800)
  const scope = page.locator('body'), field = fieldOf(scope), box = boxOf(scope)
  const air = () => page.locator('[data-box-rests]').filter({ visible: true }).first().evaluate(node => getComputedStyle(node).getPropertyValue('--box-air').trim())
  expect(await air()).toBe('40px')
  await field.focus()
  for (let line = 1; line <= 9; line += 1) {
    await page.keyboard.type(`line ${line}`)
    if (line < 9) await page.keyboard.press('Shift+Enter')
  }
  expect((await box.boundingBox())!.height, 'nine lines are in it').toBeGreaterThan(200)
  await page.keyboard.press('Enter')
  await expect(field).toHaveValue('')
  await expect(box).toHaveAttribute('data-resting', '')
  await settled(page)
  expect(await air()).toBe('40px')
  await scrollChats(scope, 0)
  const marks = await mark(scope), rest = await read(marks)
  expect(rest.height).toBe(REST)
  await page.keyboard.type('n')
  await expect(box).not.toHaveAttribute('data-resting')
  await settled(page)
  const opened = await read(marks)
  expect(opened.height).toBe(OPEN)
  expect(opened.stays).toEqual(rest.stays)
})

for (const theme of ['light', 'dark'] as const) test(`a context that is nearly full is said on the resting line of a narrow window in ${theme}`, async ({ page }) => {
  await open(page, `frame-wall=conversation&frame-rail=full&frame-context=97&theme=${theme}`, 360, 700)
  const facts = boxOf(page.locator('body')).locator('[data-slot="composer-facts"]'), full = facts.getByText('Context 97% full', { exact: true })
  await expect(full).toBeVisible()
  // In sight is on the line and whole: what has no room goes under it, where nobody sees it.
  const seen = await full.evaluate(node => {
    const line = node.closest('[data-slot="composer-facts"]')!.getBoundingClientRect(), own = node.getBoundingClientRect()
    const probe = document.createElement('i')
    probe.style.color = 'var(--hd-destructive-ink)'
    node.append(probe)
    const danger = getComputedStyle(probe).color
    probe.remove()
    return { on: own.top >= line.top - 0.5 && own.bottom <= line.bottom + 0.5 && own.left >= line.left - 0.5 && own.right <= line.right + 0.5, whole: node.scrollWidth <= node.clientWidth, warns: getComputedStyle(node).color === danger }
  })
  expect(seen).toEqual({ on: true, whole: true, warns: true })
})

for (const over of [0, 50] as const) test(`a second line in the box moves no line of a Team's chat read ${over ? `${over}px over` : 'at'} its end`, async ({ page }) => {
  await open(page, 'team-frame=chat&history=1000', 1440, 760)
  const scope = page.locator('body'), field = fieldOf(scope), box = boxOf(scope)
  await expect(box).toHaveAttribute('data-resting', '')
  await scrollChats(scope, over)
  const marks = await mark(scope), rest = await read(marks)
  await field.click()
  await settled(page)
  expect((await read(marks)).stays, 'one line').toEqual(rest.stays)
  await page.keyboard.type('a')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('b')
  await settled(page)
  const two = await read(marks)
  expect(two.height).toBeGreaterThan(OPEN)
  // Who reads the very end keeps the end: there the last line goes up with the box, and stays clear of it.
  if (over) expect(two.stays, 'two lines').toEqual(rest.stays)
  else expect(await (await mark(scope)).evaluate(({ clear }) => clear.every(room => room >= 0)), 'the end stays in sight').toBe(true)
  await field.fill('')
  await leave(scope)
  expect(await read(marks), 'resting again').toEqual(rest)
})

test('four browsers keep the size they are drawn at', async ({ page }) => {
  // From the first frame that has a box: a size that is taken back soon after is the fault.
  await page.addInitScript(() => {
    const drawn: string[] = []
    Object.assign(window, { __drawn: drawn })
    const look = () => {
      const split = document.querySelector('[data-frame-id="side-by-side-four-browsers"]')
      const now = split?.querySelector<HTMLElement>('[data-shared-composer]')?.offsetHeight
        ? [...split.querySelectorAll('[data-slot="side-by-side-tile"]:not([data-hidden]) iframe')].map(node => `${node.clientWidth}×${node.clientHeight}`).join(' ') : ''
      if (now && now !== drawn.at(-1)) drawn.push(now)
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  await open(page, 'isolate&side-by-side', 1440, 1_000)
  const scope = page.locator('[data-frame-id="side-by-side-four-browsers"]')
  await expect(boxOf(scope)).toHaveAttribute('data-resting', '')
  await expect(scope.locator('[data-slot="side-by-side-tile"]:not([data-hidden]) iframe')).toHaveCount(2)
  // Room taken over the box is given back after four seconds: a line that stood there only while the Seats loaded took it from the pages.
  await page.waitForTimeout(4_600)
  expect(await page.evaluate(() => (window as unknown as { __drawn: string[] }).__drawn)).toHaveLength(1)
})

test('opening the box over four browsers resizes none of them', async ({ page }) => {
  await open(page, 'isolate&side-by-side', 1440, 1_000)
  const scope = page.locator('[data-frame-id="side-by-side-four-browsers"]')
  await scope.scrollIntoViewIfNeeded()
  // Two have a page. The other two have their browser open with nothing in it yet, and keep its room all the same.
  for (const name of ['Gamma', 'Delta']) await scope.getByRole('region', { name, exact: true }).getByRole('button', { name: 'Show the browser', exact: true }).click()
  await expect(scope.getByText('Nothing open yet', { exact: true }).filter({ visible: true })).toHaveCount(2)
  await expect(scope.locator('[data-slot="side-by-side-tile"]:not([data-hidden]) iframe')).toHaveCount(2)
  const pages = scope.locator('[data-slot="side-by-side-tile"]:not([data-hidden]), [data-slot="side-by-side-tile"]:not([data-hidden]) iframe')
  const sizes = () => pages.evaluateAll(nodes => nodes.map(node => [node.clientWidth, node.clientHeight]))
  // Every size a page is given while the box opens and rests, not only the last.
  await pages.evaluateAll(nodes => {
    const given: string[] = []
    Object.assign(window, { __given: given })
    const watch = new ResizeObserver(entries => { for (const entry of entries) given.push(`${nodes.indexOf(entry.target as never)} ${Math.round(entry.contentRect.width)}×${Math.round(entry.contentRect.height)}`) })
    for (const node of nodes) watch.observe(node)
  })
  await settled(page)
  const before = await sizes(), first = await page.evaluate(() => (window as unknown as { __given: string[] }).__given.splice(0).length)
  expect(first, 'the watch sees each tile and each page once as it begins').toBe(6)
  for (const [, height] of before) expect(height, 'a page to look at').toBeGreaterThan(0)
  for (let turn = 0; turn < 2; turn += 1) {
    await fieldOf(scope).click()
    await expect(boxOf(scope)).not.toHaveAttribute('data-resting')
    await page.waitForTimeout(300)
    expect(await sizes()).toEqual(before)
    await scope.locator('[data-slot="top-bar"]').first().click({ position: { x: 3, y: 3 } })
    await expect(boxOf(scope)).toHaveAttribute('data-resting', '')
    await page.waitForTimeout(300)
    expect(await sizes()).toEqual(before)
  }
  expect(await page.evaluate(() => (window as unknown as { __given: string[] }).__given), 'no page was given another size on the way').toEqual([])
})

for (const theme of ['light', 'dark'] as const) for (const width of WIDTHS) {
  test(`what stands over the box is one stack with it at ${width} in ${theme}`, async ({ page }) => {
    for (const [query, count] of [[`${DOCKED}&theme=${theme}`, 3], [`frame-wall=conversation&frame-servers=1&theme=${theme}`, 2]] as const) {
      await open(page, query, width, 900)
      const scope = page.locator('body'), box = boxOf(scope)
      const strips = page.locator('[data-slot="conversation-dock"] [data-strip]').filter({ visible: true })
      await expect(strips).toHaveCount(count)
      for (const state of ['at rest', 'open'] as const) {
        if (state === 'open') await fieldOf(scope).click()
        await (state === 'open' ? expect(box).not : expect(box)).toHaveAttribute('data-resting', '')
        await settled(page)
        const stack = await strips.evaluateAll((nodes, own) => {
          const page = getComputedStyle(document.body).getPropertyValue('--hd-background').trim()
          const probe = document.createElement('i')
          probe.style.background = page
          document.body.append(probe)
          const ground = getComputedStyle(probe).backgroundColor
          probe.remove()
          const at = own!.getBoundingClientRect(), boxes = nodes.map(node => node.getBoundingClientRect()).sort((a, b) => a.top - b.top)
          return {
            heights: boxes.map(one => one.height), corners: nodes.map(node => parseFloat(getComputedStyle(node).borderTopLeftRadius)),
            steps: boxes.map((one, index) => Math.round(((boxes[index + 1] ?? at).top - one.bottom) * 10) / 10),
            wide: boxes.every(one => Math.abs(one.left - at.left) <= 0.5 && Math.abs(one.right - at.right) <= 0.5),
            onPage: nodes.every(node => getComputedStyle(node).backgroundColor === ground), hairline: nodes.every(node => /inset/.test(getComputedStyle(node).boxShadow)),
          }
        }, await box.elementHandle())
        expect(stack, `${query} ${state}`).toEqual({ heights: Array(count).fill(STRIP), corners: Array(count).fill(CORNER), steps: Array(count).fill(STEP), wide: true, onPage: true, hairline: true })
      }
    }
  })
}

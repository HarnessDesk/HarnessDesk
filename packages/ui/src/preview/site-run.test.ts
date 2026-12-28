import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { StagedRun, RUN_STAGES, runTimeSegments } from '../../site-demo/fake-run'
import { TeamFramePreview } from './TeamFramePreview'
import { runTimeline } from '../lib/run-timeline'
import { StoreProvider } from '../state/context'
import { flowOverlay } from '../lib/flow-overlay'
import { flowModel } from '../lib/flow-model'
import { SiteRunDemo } from '../../site-demo/run-demo'

beforeEach(() => {
  const rect = HTMLElement.prototype.getBoundingClientRect, computed = getComputedStyle
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.matches('[data-topbar-title], [data-topbar="place"]') ? new DOMRect(0, 0, 300, 40) : rect.call(this)
  })
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((node, pseudo) => node.matches('[data-slot="top-bar"]')
    ? { getPropertyValue: name => name === '--hd-bar-title-min' ? '180px' : '' } as CSSStyleDeclaration : computed(node, pseudo))
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })

describe('the site Run', () => {
  it('signals readiness once after the mounted scene has had a frame to paint', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const frames = new Map<number, FrameRequestCallback>()
    let next = 0
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.set(++next, callback); return next })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => { frames.delete(id) })
    const posted = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => {})
    const paint = () => { const pending = [...frames.values()]; frames.clear(); act(() => pending.forEach(callback => callback(0))) }
    window.history.replaceState(null, '', '/?view=flow&stage=write')
    const box = document.createElement('div')
    const root = createRoot(box)
    try {
      await act(async () => root.render(createElement(StrictMode, { children: createElement(SiteRunDemo) })))
      expect(box.querySelector('[data-slot="site-run-demo"]')).not.toBeNull()
      expect(posted).not.toHaveBeenCalled()
      paint()
      expect(posted).not.toHaveBeenCalled()
      paint()
      expect(posted).toHaveBeenCalledExactlyOnceWith({ type: 'hdDemoReady' }, '*')
      act(() => window.dispatchEvent(new MessageEvent('message', { data: { hdTheme: 'dark' } })))
      act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
      paint()
      expect(posted).toHaveBeenCalledTimes(1)
    } finally { act(() => root.unmount()); box.remove(); vi.restoreAllMocks() }
  })

  it('keeps the mounted stop dialog open with an explicit staged refusal', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const run = new StagedRun('fix')
    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    const button = (name: string) => [...document.querySelectorAll('button')].find(one => one.textContent === name)!
    try {
      await act(async () => root.render(createElement(StoreProvider, { store: run.store,
        children: createElement(TeamFramePreview, { room: 'overlay-team' }) })))
      await act(async () => button('Stop run…').click())
      await act(async () => button('Stop run').click())
      expect(document.querySelector('[role="alertdialog"]')?.textContent ?? '').toContain('Stopping is not available in this staged Run.')
      expect(run.read().execution.state).toBe('running')
      expect(run.stage).toBe('fix')
    } finally { act(() => root.unmount()); box.remove(); run.dispose() }
  })

  for (const mode of ['playing', 'paused', 'frozen', 'reduced'] as const) {
    it(`restores a cached ${mode} page with working playback controls`, async () => {
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
      vi.useFakeTimers()
      let visible = true
      let notify: (() => void) | undefined
      vi.stubGlobal('IntersectionObserver', class {
        constructor(readonly callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          notify = () => this.callback([{ target, isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
          notify()
        }
        disconnect() {}
      })
      if (mode === 'reduced') vi.spyOn(window, 'matchMedia').mockImplementation(media => ({
        media, matches: media === '(prefers-reduced-motion: reduce)', onchange: null,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
      }))
      window.history.replaceState(null, '', `/?view=flow${mode === 'frozen' ? '&stage=write' : ''}`)
      const box = document.createElement('div')
      document.body.append(box)
      const root = createRoot(box)
      const button = (name: string) => [...box.querySelectorAll('button')].find(one => one.textContent === name)!
      const stage = () => box.querySelector('[data-slot="site-run-demo"]')?.getAttribute('data-stage')
      try {
        await act(async () => root.render(createElement(SiteRunDemo)))
        if (mode === 'paused') await act(async () => button('Pause demo').click())
        act(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })))
        // A visibility callback already queued before disconnect must stay paused.
        act(() => notify?.())
        act(() => vi.advanceTimersByTime(7000))
        expect(stage()).toBe('write')
        // A restored page rechecks visibility before resuming its story.
        visible = false
        act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
        act(() => vi.advanceTimersByTime(3500))
        expect(stage()).toBe('write')
        visible = true
        act(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })))
        act(() => vi.advanceTimersByTime(3500))
        expect(stage()).toBe(mode === 'playing' ? 'check' : 'write')
        await act(async () => button('Next step').click())
        expect(stage()).toBe(mode === 'playing' ? 'changes' : 'check')
        if (mode !== 'reduced') {
          await act(async () => button('Play demo').click())
          act(() => vi.advanceTimersByTime(3500))
          expect(stage()).toBe(mode === 'playing' ? 'fix' : 'changes')
        }
      } finally { act(() => root.unmount()); box.remove(); vi.restoreAllMocks() }
    })
  }

  it('plays the recorded review loop once and leaves the person step waiting', () => {
    vi.useFakeTimers()
    const run = new StagedRun('write')
    run.play()
    run.play()
    for (const stage of RUN_STAGES.slice(0, -1)) {
      expect(run.stage).toBe(stage)
      const { execution, cards, attempts } = run.read()
      const model = flowModel(execution.document.flow)
      const overlay = flowOverlay({ execution, cards, attempts, model })
      const role = execution.rounds.at(-1)!.role
      expect(overlay.steps.get(role)?.state).toBe(stage === 'you' ? 'waiting' : 'working')
      if (stage === 'fix') {
        expect(cards.filter(card => execution.rounds[2]!.cards.includes(card.id)).map(card => card.outcome)).toEqual(['request-changes', 'request-changes'])
        expect(run.read().findingRun.rounds.find(round => round.round === 3)?.state).toBe('posted')
      }
      vi.advanceTimersByTime(3500)
    }
    expect(run.stage).toBe('you')
    run.dispose()
  })

  it('answers the Needs-you card through the production store verb and refuses stale answers', async () => {
    const run = new StagedRun('you')
    const card = run.read().execution.rounds.at(-1)!.cards[0]!
    await expect(run.store.teamIntent('overlay-team', card, 'done', undefined, 'invented')).rejects.toThrow('Choose one of')
    await expect(run.store.teamIntent('other-team', card, 'done', undefined, 'merged')).rejects.toThrow('staged Run')
    await run.store.teamIntent('overlay-team', card, 'done', undefined, 'merged', 'Ready to ship')
    expect(run.read().execution.state).toBe('settled')
    expect(run.read().cards.find(one => one.id === card)).toMatchObject({ state: 'done', outcome: 'merged', note: 'Ready to ship' })
    const finished = run.read()
    expect(runTimeSegments(finished.execution, finished.cards, finished.now).at(-1)?.ms).toBe(60_000)
    await expect(run.store.teamIntent('overlay-team', card, 'done', undefined, 'merged')).rejects.toThrow('already answered')
    run.dispose()
  })

  it('does not play automatically under reduced motion and cancels pending moves on disposal', () => {
    vi.useFakeTimers()
    const run = new StagedRun('write')
    run.play(true)
    vi.advanceTimersByTime(60_000)
    expect(run.stage).toBe('write')
    run.next()
    expect(run.stage).toBe('check')
    run.play()
    run.dispose()
    vi.advanceTimersByTime(60_000)
    run.next()
    expect(run.stage).toBe('check')
  })

  it('uses one wall-time segment per round, without doubling two reviewers', () => {
    const run = new StagedRun('fix')
    const data = run.read()
    const segments = runTimeSegments(data.execution, data.cards, data.now)
    expect(segments.map(one => one.role)).toEqual(['write', 'check', 'review', 'fix'])
    expect(segments.map(one => one.ms / 60_000)).toEqual([11, 3, 6, 2])
    expect(segments.reduce((total, one) => total + one.ms, 0)).toBe(22 * 60_000)
    run.dispose()
  })

  it('retains an earlier check attempt while the repeated check is working', () => {
    const run = new StagedRun('check-again')
    expect(run.read().attempts.get(50)?.attempts.map(one => one.id)).toEqual(['earlier-result-50'])
    run.dispose()
  })

  it('pauses and resumes without a second playback timer', () => {
    vi.useFakeTimers()
    const run = new StagedRun('write')
    run.play()
    run.pause()
    vi.advanceTimersByTime(3500)
    expect(run.stage).toBe('write')
    run.play()
    run.play()
    vi.advanceTimersByTime(3500)
    expect(run.stage).toBe('check')
    run.dispose()
  })

  it('opens the staged person task directly from Work, answers it and reads both posted review rounds', async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const run = new StagedRun('you')
    const box = document.createElement('div')
    const root = createRoot(box)
    const button = (name: string) => [...box.querySelectorAll('button')].find(one => one.textContent === name)
    try {
      await act(async () => root.render(createElement(StoreProvider, { store: run.store,
        children: createElement(TeamFramePreview, { room: 'overlay-team' }) })))
      expect(box.querySelector('[data-slot="team-overview"]')).not.toBeNull()
      await act(async () => button('Open task')!.click())
      expect(box.querySelector('[data-slot="team-board"]')).toBeNull()
      expect(button('Approve')).toBeDefined()
      await act(async () => button('Approve')!.click())
      expect(run.stage).toBe('done')
      expect(button('Approve')).toBeUndefined()
      await act(async () => button('Work')!.click())
      await act(async () => button('Full record')!.click())
      for (const round of [3, 6]) {
        const data = run.read(), snapshot = run.store.getSnapshot()
        expect(runTimeline({ ...data, sessions: snapshot.sessions, attempts: new Map([...data.attempts].map(([id, value]) => [id, value.attempts])) }).rows.filter(one => one.kind === 'card' && one.round === round && one.publication?.label === 'Posted to #42')).toHaveLength(2)
        const row = box.querySelector(`[data-kind="card"][data-row^="card-${round}-"]`)!
        expect(row).not.toBeNull()
        expect(row.textContent).toContain('Posted to #42')
        expect(row.textContent).toContain('2 of 2')
      }
    } finally { act(() => root.unmount()); run.dispose() }
  })
})

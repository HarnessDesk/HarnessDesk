import { afterEach, describe, expect, test, vi } from 'vitest'

import { afterPaint } from './after-paint'

const visibility = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
}

describe('afterPaint', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(document, 'visibilityState')
  })

  test('a visible window answers after two frames, once', () => {
    vi.useFakeTimers()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    visibility('visible')
    const fn = vi.fn()
    afterPaint(fn)
    frames.shift()?.(0)
    expect(fn).not.toHaveBeenCalled()
    frames.shift()?.(16)
    expect(fn).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('a hidden window, which paints no frames, still answers', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', () => 0)
    visibility('hidden')
    const fn = vi.fn()
    afterPaint(fn)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('a visible window that is slow to paint keeps waiting for the frame', () => {
    vi.useFakeTimers()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
    visibility('visible')
    const fn = vi.fn()
    afterPaint(fn)
    vi.advanceTimersByTime(2_000)
    expect(fn).not.toHaveBeenCalled()
    frames.shift()?.(0)
    frames.shift()?.(16)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  test('a window hidden while it waits answers then, not never', () => {
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', () => 0)
    visibility('visible')
    const fn = vi.fn()
    afterPaint(fn)
    vi.advanceTimersByTime(500)
    expect(fn).not.toHaveBeenCalled()
    visibility('hidden')
    vi.advanceTimersByTime(100)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

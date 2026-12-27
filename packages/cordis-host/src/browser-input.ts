import { setTimeout as sleep } from 'node:timers/promises'
import type { CdpSender } from './browser.js'

export interface MotionOptions {
  readonly holdMs?: number
  readonly durationMs?: number
  readonly touch?: boolean
  readonly frames?: number
  readonly intervalMs?: number
}

export interface SmallPicture {
  readonly url: string
  readonly factor: number
}

export interface Motion {
  readonly frames: (SmallPicture & { elapsedMs: number })[]
  readonly requested: number
}

export function milliseconds(value: number, limit = 30_000): number {
  if (!Number.isInteger(value) || value < 0 || value > limit) {
    throw new Error(`Use whole milliseconds, up to ${limit / 1000} seconds (${limit} ms).`)
  }
  return value
}

export async function pause(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  if (!ms) return
  try {
    await sleep(ms, undefined, { signal })
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  }
}

/** Also interrupt a command still waiting for its reply. Cleanup uses the pinned
 * sender directly, so it can send releases even after the signal fires. */
export async function interruptible<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([work, stopped])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

type Point = { x: number; y: number }
type Event = Record<string, unknown>
type Release = () => Promise<unknown>

/** One input action, including the intervals when a command is in flight. */
export class HeldInput {
  private readonly releases: Release[] = []
  private readonly signal: AbortSignal
  private readonly interval: number
  private readonly motion: Motion
  private stopFrames?: () => void

  constructor(private readonly cdp: CdpSender, options: MotionOptions, private readonly capture: () => Promise<SmallPicture>) {
    this.signal = AbortSignal.any([cdp.tabSignal, cdp.documentSignal?.(), cdp.actionSignal].filter((s): s is AbortSignal => !!s))
    this.interval = options.intervalMs ?? 100
    const requested = options.frames ?? 0
    if (!Number.isInteger(requested) || requested < 0 || requested > 12) throw new Error('Ask for at most 12 frames.')
    if (!Number.isInteger(this.interval) || this.interval < 1 || this.interval > 30_000) throw new Error('Use a frame interval from 1 to 30000 ms.')
    this.motion = { requested, frames: [] }
  }

  /** One capture at a time. Missed slots expire, and an unfinished picture
   * cannot keep input down or become a picture of the next action. */
  record(): void {
    const { requested, frames } = this.motion
    if (!requested || this.stopFrames) return
    const start = performance.now()
    let stopped = false
    let busy = false
    let slot = 0
    let timer: ReturnType<typeof setTimeout>
    this.stopFrames = () => { stopped = true; clearTimeout(timer) }
    const tick = () => {
      if (stopped || this.signal.aborted) return
      slot = Math.max(slot, Math.floor((performance.now() - start) / this.interval))
      if (slot >= requested) return
      if (!busy) {
        busy = true
        void this.capture().then(picture => {
          if (!stopped && !this.signal.aborted) frames.push({ ...picture, elapsedMs: Math.round(performance.now() - start) })
        }, () => {}).finally(() => { busy = false })
      }
      if (++slot < requested) timer = setTimeout(tick, start + slot * this.interval - performance.now())
    }
    tick()
  }

  async send(method: string, params: Event, up?: () => Event): Promise<void> {
    this.signal.throwIfAborted()
    // A lost acknowledgement does not mean the page missed the down.
    const input = up ? { dispatched: true } : undefined
    if (up && input) this.releases.push(async () => {
      if (input.dispatched) await (this.cdp.release?.(method, up()) ?? this.cdp.send(method, up()))
    })
    await interruptible(this.cdp.send(method, params, { signal: this.signal, input }), this.signal)
  }

  async run(body: () => Promise<void>): Promise<Motion> {
    let completed = false
    try {
      await body()
      this.signal.throwIfAborted()
      completed = true
      return this.motion
    } finally {
      this.stopFrames?.()
      // Dispatch all releases in reverse order before waiting on any reply.
      const pending = this.releases.reverse().map(async release => release())
      const results = await interruptible(Promise.allSettled(pending), this.signal)
      const failed = results.find(result => result.status === 'rejected')
      if (completed && failed) throw failed.reason
    }
  }

  wait(ms: number): Promise<void> {
    return pause(ms, this.signal)
  }

  async gesture(start: Point, end: Point, options: MotionOptions, duration: number, scale?: number): Promise<Motion> {
    const hold = milliseconds(options.holdMs ?? 0)
    milliseconds(duration)
    milliseconds(duration + hold)
    const touch = options.touch || scale !== undefined
    const method = touch ? 'Input.dispatchTouchEvent' : 'Input.dispatchMouseEvent'
    let point = start
    const points = (progress: number) => {
      if (scale === undefined) return [{ ...point, id: 0 }]
      const radius = 32 * (1 + (scale - 1) * progress)
      return [{ id: 0, x: point.x - radius, y: point.y }, { id: 1, x: point.x + radius, y: point.y }]
    }
    return this.run(async () => {
      if (touch) {
        await this.send(method, { type: 'touchStart', touchPoints: points(0) }, () => ({ type: 'touchEnd', touchPoints: [] }))
      } else {
        await this.send(method, { type: 'mouseMoved', ...point, button: 'none' })
        await this.send(method, { type: 'mousePressed', ...point, button: 'left', clickCount: 1 },
          () => ({ type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }))
      }
      const began = performance.now()
      this.record()
      const moves = Math.max(1, Math.ceil(duration / 16))
      if (start !== end || scale !== undefined) {
        for (let step = 1; step <= moves; step++) {
          const progress = step / moves
          await this.wait(Math.max(0, Math.round(began + duration * progress - performance.now())))
          point = { x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress }
          await this.send(method, touch
            ? { type: 'touchMove', touchPoints: points(progress) }
            : { type: 'mouseMoved', ...point, button: 'left', buttons: 1 })
        }
      }
      await this.wait(hold)
    })
  }
}

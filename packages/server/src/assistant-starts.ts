import { localDay, type McpStarts } from './mcp-starts.js'
import type { FlowDoorStarts } from './phone-flow-door.js'
import { PhoneStarts, type PhoneKeyRecord, type PhoneStartClaim } from './phone-starts.js'

/**
 * What starts a Flow for an assistant connected through the account: three things that exist already, put together.
 *
 * Whether it may is its own permission, on its own row (`may`): there is no switch for all of them. How many starts
 * are left is the one number of every assistant, on this computer or away (`McpStarts`), so a second way in is not a
 * second allowance. What became of each request is kept as a phone's is (`PhoneStarts`), in a file of its own.
 */
export class AssistantStarts implements FlowDoorStarts {
  readonly #keys: PhoneStarts
  readonly #count: McpStarts
  readonly #may: (device: string) => boolean
  /** Claims and their answers take turns: one request sent twice at once is answered as a repeat, also when it took the day's last start. */
  #turn: Promise<unknown> = Promise.resolve()

  constructor(path: string, count: McpStarts, may: (device: string) => boolean) {
    this.#keys = PhoneStarts.keysOnly(path)
    this.#count = count
    this.#may = may
  }

  async enabled(device: string): Promise<boolean> { return this.#may(device) }

  async view(): Promise<{ readonly remaining: number }> { return { remaining: (await this.#count.view()).remaining } }

  record(device: string, key: string): Promise<PhoneKeyRecord | null> { return this.#keys.record(device, key) }

  /** The start is counted first and given back when the key turns out to be used: a repeat costs nothing, and no start goes uncounted. */
  claim(device: string, key: string, flow: string): Promise<PhoneStartClaim> {
    return this.#inTurn(() => this.#claim(device, key, flow))
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.#turn.then(work)
    this.#turn = done.catch(() => {})
    return done
  }

  async #claim(device: string, key: string, flow: string): Promise<PhoneStartClaim> {
    const used = await this.#keys.record(device, key)
    if (used) return { state: 'used', record: used }
    if (!this.#may(device)) return { state: 'refused', code: 'off', problem: 'This assistant may not start work.' }
    const admission = await this.#count.admit()
    if (!admission.ok) return { state: 'refused', code: 'limitReached', problem: admission.detail }
    let claim: PhoneStartClaim
    try { claim = await this.#keys.claim(device, key, flow, admission.ticket) }
    catch (error) { await this.#count.refund(admission.ticket); throw error }
    if (claim.state !== 'claimed') { await this.#count.refund(admission.ticket); return claim }
    return { state: 'claimed', ticket: admission.ticket, at: claim.at }
  }

  /**
   * A start that failed gives its place back, by the call that writes the failure down and by no later one. When the
   * claim's own ticket is gone with the desk that held it (`'claimed'`), the day is the one kept with the key: that of
   * the count it came out of, which may be the day before the key was written.
   */
  settle(...[device, key, outcome, refund]: Parameters<FlowDoorStarts['settle']>): Promise<PhoneKeyRecord | null> {
    return this.#inTurn(async () => {
      const held = await this.#keys.record(device, key), settled = await this.#keys.settle(device, key, outcome)
      if (refund && held?.kind === 'start' && held.state === 'starting' && settled?.kind === 'start' && settled.state === 'failed') {
        await this.#count.refund(refund === 'claimed' ? { day: held.day ?? localDay(held.at) } : refund)
      }
      return settled
    })
  }

  claimStop(...stop: Parameters<FlowDoorStarts['claimStop']>): ReturnType<FlowDoorStarts['claimStop']> { return this.#keys.claimStop(...stop) }

  stopped(...stop: Parameters<FlowDoorStarts['stopped']>): ReturnType<FlowDoorStarts['stopped']> { return this.#keys.stopped(...stop) }
}

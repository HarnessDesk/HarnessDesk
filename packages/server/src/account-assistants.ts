import { assistantName, type Assistant, type AssistantAsk, type AssistantMay, type AssistantPermission, type PhoneTier } from '@harnessdesk/protocol'

import type { AssistantAnswer, AssistantEvent } from './assistants.js'
import type { PhoneLinkControl } from './phone-link.js'

/**
 * The assistants connected through the person's account, as the list of
 * assistants shows them.
 *
 * Nothing is stored here. Such an assistant is a paired device, and the
 * device's own record is the one place that says it may do anything: this
 * reads that record in the grant's words and passes the person's answers on to
 * it. With Mobile off there is no link, so none can reach the desk and none is
 * listed; each is there again, as it was, when Mobile is back on.
 */

export type AccountLink = Pick<PhoneLinkControl, 'state' | 'allow' | 'deny' | 'revoke' | 'setTiers'>
export interface AccountAssistantsView { readonly assistants: readonly Assistant[]; readonly asking: readonly AssistantAsk[] }

const NONE: AccountAssistantsView = { assistants: [], asking: [] }
const refusal = (wireCode: string, message: string): Error => Object.assign(new Error(message), { wireCode })
const mayOf = (tiers: readonly PhoneTier[]): AssistantMay => ({ look: tiers.includes('read'), start: tiers.includes('read') && tiers.includes('run'), settings: false })
const tiersOf = (may: Pick<AssistantMay, 'look' | 'start'>): readonly PhoneTier[] => may.look ? ['read', ...(may.start ? ['run' as const] : [])] : []

const read = (link: AccountLink): AccountAssistantsView => {
  const { devices, pending } = link.state()
  return {
    assistants: devices.filter(one => one.kind === 'assistant').map(one => ({
      id: one.id, name: assistantName(one.name), where: 'account', account: null, ...mayOf(one.tiers),
      asked: ['look', 'start'], decidedAt: one.createdAt, lastUsedAt: one.lastSeenAt,
    })),
    asking: pending.filter(one => one.kind === 'assistant').map(one => ({
      id: one.id, name: assistantName(one.name), where: 'account', needs: ['look'], may: null, askedAt: one.requestedAt,
    })),
  }
}

export class AccountAssistants {
  readonly #record: (event: AssistantEvent, name: string, may: AssistantMay | null) => void
  #link: AccountLink | null = null
  #view = NONE

  constructor(record: (event: AssistantEvent, name: string, may: AssistantMay | null) => void) { this.#record = record }

  get view(): AccountAssistantsView { return this.#view }

  /**
   * The link came up, something it holds moved, or it went (`null`). Says whether anything shown did. One that asked,
   * one that is let in, and one that is gone however it went (removed here, unlinked by the account, a sign-out), is
   * put on the record; a link that comes up or goes says nothing of any. The person's Allow is not yet a device: one
   * that left before it was answered, or that the desk could not write, is never recorded as allowed.
   */
  follow(link: AccountLink | null): boolean {
    const before = this.#view, same = link !== null && link === this.#link
    this.#link = link
    this.#view = link ? read(link) : NONE
    if (same) {
      for (const ask of this.#view.asking) if (!before.asking.some(one => one.id === ask.id)) this.#record('asked', ask.name, null)
      for (const held of before.assistants) if (!this.#view.assistants.some(one => one.id === held.id)) this.#record('removed', held.name, null)
      for (const { id, name, look, start, settings, decidedAt } of this.#view.assistants) {
        if (!before.assistants.some(one => one.id === id && one.decidedAt === decidedAt)) this.#record('allowed', name, { look, start, settings })
      }
    }
    return JSON.stringify(before) !== JSON.stringify(this.#view)
  }

  asks(id: string): boolean { return this.#view.asking.some(one => one.id === id) }
  holds(id: string): boolean { return this.#view.assistants.some(one => one.id === id) }

  answer(id: string, answer: AssistantAnswer): void {
    const link = this.#link, ask = this.#view.asking.find(one => one.id === id)
    // The link lets one that waited too long go by itself, and would take an answer to it in silence.
    if (!link || !ask || !link.state().pending.some(one => one.id === id)) throw refusal('assistantAskGone', 'This request is no longer waiting. Connect the assistant again.')
    if (!answer.allow) {
      link.deny(id)
      this.#record('refused', ask.name, { look: false, start: false, settings: false })
      return
    }
    if (answer.settings) throw this.#noSettings(ask.name)
    link.allow(id, tiersOf({ look: true, start: answer.start }))
  }

  /** As for one on this computer: without Read it may do nothing, and anything else needs Read allowed first. */
  async update(id: string, permission: AssistantPermission, allowed: boolean): Promise<void> {
    const { link, held } = this.#held(id)
    if (allowed && permission === 'settings') throw this.#noSettings(held.name)
    if (allowed && permission !== 'look' && !held.look) throw refusal('refused', `“${held.name}” may no longer read. Allow Read first.`)
    const may: AssistantMay = permission === 'look' && !allowed ? { look: false, start: false, settings: false }
      : { look: held.look, start: held.start, settings: false, [permission]: allowed }
    await link.setTiers(id, tiersOf(may))
    this.#record('changed', held.name, may)
  }

  /** Forgets it, ends its connection and its link to the account. `follow` hears that it went, and records it. */
  async remove(id: string): Promise<void> {
    await this.#held(id).link.revoke(id)
  }

  #held(id: string): { readonly link: AccountLink; readonly held: Assistant } {
    const link = this.#link, held = link && read(link).assistants.find(one => one.id === id)
    if (!link || !held) throw refusal('assistantGone', 'This assistant is no longer in the list.')
    return { link, held }
  }

  #noSettings(name: string): Error {
    return refusal('refused', `“${name}” is not on this computer, so it can’t change settings.`)
  }
}

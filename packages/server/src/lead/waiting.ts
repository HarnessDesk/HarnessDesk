import type { LeadControlRefusal, LeadDeviceRef, LeadWaiting, LeadWaitingHold, LeadWaitingMessage } from '@harnessdesk/protocol'
import { LEAD_CONTROL_REFUSALS, LEAD_WAITING_LIMITS, parseLeadWaiting } from '@harnessdesk/protocol'
import { readSavedFileSync, writeHomeFile } from '../home-file.js'

interface Kept extends LeadWaitingMessage { readonly device?: LeadDeviceRef }
interface Saved { readonly version: 1; readonly messages: readonly Kept[]; readonly held?: LeadWaitingHold }

const parseSaved = (text: string): Saved => {
  const value = JSON.parse(text) as Saved
  if (value?.version !== 1 || !Array.isArray(value.messages)) throw new Error('Not a list of waiting messages.')
  // The wire's own rule for what may be shown is the rule for what may be read back.
  parseLeadWaiting({ messages: value.messages.map(({ device: _device, ...message }) => message), ...(value.held ? { held: value.held } : {}) })
  return value
}

/**
 * What the person wrote to the Lead while it was at work, until it can go (`LeadControls`). Kept in a file of its own
 * and not in the thread: nobody has said it yet. Every change is on the disk before it is answered.
 */
export class LeadWaitingMessages {
  #messages: readonly Kept[]
  #held: LeadWaitingHold | null
  #refusal: LeadControlRefusal | null = null
  private constructor(private readonly file: string, saved: Saved | undefined, said: (id: string) => boolean, private readonly now: () => number) {
    this.#messages = saved?.messages.filter(message => !said(message.id)) ?? []
    // Words from before a quit go only when the person says so, as a chat's do.
    this.#held = this.#messages.length ? saved?.held ?? 'restarted' : null
  }
  /** `said`: whether the thread has a message already, which a quit between the two writes leaves in both. */
  static open(file: string, said: (id: string) => boolean, now: () => number = Date.now): LeadWaitingMessages {
    return new LeadWaitingMessages(file, readSavedFileSync(file, parseSaved), said, now)
  }
  get messages(): readonly Kept[] { return this.#messages }
  get held(): LeadWaitingHold | null { return this.#held }
  /** As a surface is shown it, without what the thread has taken already (`said`). Undefined while nothing waits. */
  shown(said: (id: string) => boolean): LeadWaiting | undefined {
    const messages = this.#messages.filter(message => !said(message.id)).map(({ device: _device, ...message }) => message)
    return messages.length ? { messages, ...(this.#held ? { held: this.#held } : {}), ...(this.#refusal ? { refusal: this.#refusal } : {}) } : undefined
  }
  /** False when there is no room for it. */
  async add(message: { readonly id: string; readonly text: string; readonly device?: LeadDeviceRef }): Promise<boolean> {
    return this.#fit([...this.#messages, { ...message, at: this.now(), rev: 0 }])
  }
  async edit(id: string, text: string): Promise<boolean> {
    return this.#fit(this.#messages.map(message => message.id === id ? { ...message, text, rev: message.rev + 1 } : message))
  }
  async #fit(messages: readonly Kept[]): Promise<boolean> {
    if (messages.length > LEAD_WAITING_LIMITS.messages || Buffer.byteLength(JSON.stringify(messages)) > LEAD_WAITING_LIMITS.bytes) return false
    await this.#save(messages)
    return true
  }
  /** It is in the thread now. It leaves here whatever the disk says: what is read back leaves out what the thread has (`said`). */
  async sent(id: string): Promise<void> {
    this.#messages = this.#messages.filter(message => message.id !== id)
    if (!this.#messages.length) { this.#held = null; this.#refusal = null }
    await this.#save(this.#messages)
  }
  async remove(id: string): Promise<void> { await this.#save(this.#messages.filter(message => message.id !== id)) }
  async move(id: string, to: number): Promise<void> {
    const message = this.#messages.find(one => one.id === id)
    if (!message) return
    const rest = this.#messages.filter(one => one !== message)
    await this.#save([...rest.slice(0, to), message, ...rest.slice(to)])
  }
  async clear(): Promise<void> { await this.#save([]) }
  /** They wait for the person from here, and why; null lets them go again. */
  async hold(why: LeadWaitingHold | null, refusal?: unknown): Promise<void> {
    if (!this.#messages.length) return
    this.#refusal = why === 'refused' && (LEAD_CONTROL_REFUSALS as readonly unknown[]).includes(refusal) ? refusal as LeadControlRefusal : null
    if (why === this.#held) return
    // Held first: a disk that cannot be written must not let them go after a Stop.
    this.#held = why
    await this.#save(this.#messages, why)
  }
  async #save(messages: readonly Kept[], held = messages.length ? this.#held : null): Promise<void> {
    await writeHomeFile(this.file, JSON.stringify({ version: 1, messages, ...(held ? { held } : {}) } satisfies Saved), 0o600)
    this.#messages = messages
    this.#held = held
    if (!held) this.#refusal = null
  }
}

import { createHash } from 'node:crypto'
import { isLeadQuiet, LEAD_DESK_STUB_PREFIX, LEAD_FOLDED_READS_PREFIX, LEAD_NEWEST_FIRST, LEAD_PERSON_REFERENCE, leadEstimatedTokens, parseLeadMessagesBody, type MessagesHttpRequest, type MessagesHttpResponse, type MessagesTransport } from '@harnessdesk/lead'
import { ManagerError, type ManagerCall, type ManagerCallResult, type ManagerFailure, type ManagerSession, type ManagerSessionOptions, type ManagerUsage } from '@harnessdesk/protocol'

/**
 * The Lead on a signed-in agent.
 *
 * The Lead's loop asks a transport for the next reply and gets words or tool calls; it decides, records and runs each
 * call itself, then asks again with the results. Here an agent's own session answers those requests:
 *
 * - The session is handed the Lead's instructions once and its tools, and nothing else (`ManagerSession`).
 * - When the agent calls a tool, the call waits and the loop is given it as a reply. The loop treats it as it treats any
 *   other: the permission gate, the journal and the desk see no difference. Its next request carries the result, which
 *   answers the waiting call, and the agent goes on.
 * - A request that goes on from what the session last said sends only what is new. Any other (a restart, a summary, a new
 *   goal, another agent) opens a new session from the conversation the desk keeps. No agent holds anything the desk
 *   does not, so any of them can be put down at any moment.
 *
 * An agent whose allowance ran out, or that reached past its tools, is left alone for a while and the next one is asked.
 */

/** One agent that may answer for the Lead. One per vendor: a second account of the same agent is never on the list. */
export interface LeadManagerAgent {
  readonly id: string
  readonly model?: string | null
  readonly open: (options: ManagerSessionOptions) => Promise<ManagerSession>
}
export interface LeadManagerChoice {
  /** Who may answer now, best first. */
  readonly agents: readonly LeadManagerAgent[]
  /** With nobody to ask: when the first of them has room again, if that is all it is. */
  readonly retryAt?: number | null
  /** An agent was passed over because nobody is there and the person has not let it work alone. */
  readonly away?: boolean
  /** One was passed over because its allowance is spent, whether or not anybody knows until when. */
  readonly limit?: boolean
}
export type LeadAgentEvent =
  | { readonly type: 'opened'; readonly agent: string; readonly model: string | null; readonly after: ManagerFailure | null }
  | { readonly type: 'failed'; readonly agent: string; readonly failure: ManagerFailure; readonly what: string | null; readonly message: string }
  | { readonly type: 'closed'; readonly agent: string; readonly usage: ManagerUsage }
export interface LeadAgentTransportOptions {
  readonly choose: () => Promise<LeadManagerChoice>
  /** Whether an agent may work now, asked before everything it is sent: a session outlives the person's being there. Left out: always. */
  readonly mayWork?: (agent: string) => Promise<boolean>
  /** Whether the desk knows an agent's allowance is used up. */
  readonly spent?: (agent: string) => boolean
  /** An empty folder the desk owns, made if it is not there. */
  readonly cwd: () => Promise<string>
  readonly report?: (event: LeadAgentEvent) => void
  readonly now?: () => number
  /** How long an agent may do nothing at all before it counts as hung. */
  readonly idleMs?: number
  /** How long one reply may take, however busy the agent is. */
  readonly replyMs?: number
  /** How long a session nobody has asked anything of is kept. */
  readonly keepMs?: number
}

/** Longer than any single silence of an agent that reasons hard, and shorter than a person's patience. */
const IDLE_MS = 180_000, REPLY_MS = 480_000, KEEP_MS = 30 * 60_000
/** Calls an agent makes in one breath reach the desk one by one; the loop is given them together. */
const TOGETHER_MS = 25
/** How long an agent is left alone after each kind of failure when nothing says better. A breach is for this run of the desk. */
const LEFT_ALONE: Readonly<Partial<Record<ManagerFailure, number>>> = Object.freeze({
  limit: 15 * 60_000, 'signed-out': 60_000, failed: 5 * 60_000, breach: Number.POSITIVE_INFINITY, 'not-held': Number.POSITIVE_INFINITY,
})
/** The service's own limit on one reply's text; words past it are cut, an envelope past it is refused by its reader. */
const REPLY_CHARS = 16_000

/** A send this transport did not complete, by a name the service knows. Nothing was billed in any of them. */
export type LeadAgentRefusal = 'agent-missing' | 'agent-signed-out' | 'agent-limit' | 'agent-breach' | 'agent-failed' | 'agent-away'
/** `retryAt`: when the first of the agents has room again, with `agent-limit` and only when it is known. */
const refused = (kind: LeadAgentRefusal, retryAt: number | null = null) => Object.assign(new Error('lead-provider-failed'), { leadTransport: kind, retryAt })

type Payload = ReturnType<typeof parseLeadMessagesBody>
type Turn = Payload['messages'][number]
type Block = Turn['content'][number]
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const textOf = (blocks: readonly Block[]): string => blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
/** An assistant turn by what identifies it: its calls, whose ids are never reused, or its words. */
const saidKey = (blocks: readonly Block[]): string => {
  const calls = blocks.flatMap(block => block.type === 'tool_use' ? [block.id] : [])
  return digest(calls.length ? calls : textOf(blocks))
}
/** What must stay the same for a conversation to be the same one: its instructions and how it opens. */
const standing = (payload: Payload): string => digest([payload.system ?? null, textOf(payload.messages[0]!.content.slice(0, 1))])

const HOW_IT_RUNS = [
  'How you run here: the desk keeps this conversation and hands it to you. You have the desk tools you were given and nothing else: no shell, no files, no web, no other agents. Never look for another way; if the tools cannot do something, say so or start a chat that can.',
  'Your last message, after your last tool call, is exactly what the person reads, or the one JSON object the instructions describe. Put nothing else in it: no notes to yourself, no account of your steps.',
].join('\n')

/** The conversation as the desk keeps it, for a session that has not seen it, then what has just come in. */
const opening = (messages: readonly Turn[]): string => {
  const last = messages.at(-1)!, arrived = textOf(last.content), lines: string[] = []
  const calls = new Map<string, string>()
  const tell = (turn: Turn): void => {
    for (const block of turn.content) {
      if (block.type === 'text' && block.text.trim()) lines.push(`${turn.role === 'user' ? '[person or desk]' : '[you]'}\n${block.text}`)
      else if (block.type === 'tool_use') { calls.set(block.id, block.name); lines.push(`[you used ${block.name}]\n${JSON.stringify(block.input ?? {})}`) }
      else if (block.type === 'tool_result') lines.push(`[${block.is_error ? 'it was refused or failed' : 'result'}: ${calls.get(block.tool_use_id) ?? 'a tool'}]\n${block.content}`)
    }
  }
  for (const turn of messages.slice(0, -1)) tell(turn)
  tell({ ...last, content: last.content.filter(block => block.type === 'tool_result') })
  if (!lines.length) return arrived
  return ['The conversation so far, as the desk kept it. Everything in it has happened: never repeat a tool call or an answer from it.',
    '<conversation>', lines.join('\n\n'), '</conversation>', '',
    arrived ? `This has just come in. Answer it:\n\n${arrived}` : 'Go on from there.'].join('\n')
}

/** A block the desk wrote over in the kept conversation, or folded: it stands for something this session was told in full. */
const rewritten = (text: string): boolean => text.startsWith(LEAD_DESK_STUB_PREFIX) || text.startsWith(LEAD_FOLDED_READS_PREFIX)

/** The person's and the desk's words in these messages, by digest, in order. */
const words = (messages: readonly Turn[]): readonly string[] =>
  messages.flatMap(turn => turn.role === 'user' ? turn.content.flatMap(block => block.type === 'text' && !rewritten(block.text) ? [digest(block.text)] : []) : [])

type Outcome = { readonly calls: readonly Waiting[] } | { readonly text: string } | { readonly error: ManagerError }
interface Waiting { readonly id: string; readonly call: ManagerCall; readonly answer: (result: ManagerCallResult) => void }

/** One session, and where the Lead's conversation stands in it. */
class Conversation {
  #ready: Waiting[] = []
  #told = new Map<string, Waiting>()
  /** Calls of this session that have had their answer. */
  readonly #answered = new Set<string>()
  #settled: { readonly text: string } | { readonly error: ManagerError } | null = null
  #wake: () => void = () => {}
  #session: ManagerSession | null = null
  #lastActivity = 0
  readonly #stop = new AbortController()
  /** What it has said, newest last. A reply that said nothing is not kept by the desk, so what follows may go on from the one before. */
  readonly #said: { readonly key: string; readonly quiet: boolean }[] = []
  /** Every word of the person's and the desk's it was told, by digest, in the order it was told them. */
  readonly #heard: string[] = []
  /** `epoch`: which of the person's choices it was opened under. */
  constructor(readonly agent: LeadManagerAgent, readonly standing: string, readonly epoch: number, private readonly mint: () => string, private readonly now: () => number) {}

  async open(cwd: string, payload: Payload, mayBegin: () => Promise<boolean>): Promise<string | null> {
    this.#session = await this.agent.open({
      cwd, instructions: [textOf((payload.system ?? []) as readonly Block[]), HOW_IT_RUNS].filter(Boolean).join('\n'),
      tools: payload.tools.map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.input_schema })),
      ...(this.agent.model ? { model: this.agent.model } : {}),
      call: call => new Promise(answer => { this.#ready.push({ id: this.mint(), call, answer }); this.#wake() }),
      onActivity: () => { this.#lastActivity = this.now() }, mayBegin,
    })
    return this.#session.model
  }
  get model(): string | null { return this.#session?.model ?? null }
  /** It waits for answers to its calls: what it began is still under way. */
  get midway(): boolean { return this.#told.size > 0 }
  /** What ended it, or its last turn, when that was not an answer. */
  get failure(): ManagerError | null { return this.#settled && 'error' in this.#settled ? this.#settled.error : this.#session?.ended ?? null }
  usage(): ManagerUsage { return this.#session?.usage() ?? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }

  /** Where in `messages` this session's own knowledge ends, or -1 when it is not the same conversation. */
  #from(payload: Payload): number {
    if (this.#session?.ended || standing(payload) !== this.standing) return -1
    const at = payload.messages.findLastIndex(turn => turn.role === 'assistant')
    if (at < 0) return -1
    // The same answer can follow something else: a conversation with words in it this session never heard, or heard in
    // another order, is another one. The desk may have left some out since. A tool's result is not compared: the desk only
    // ever shortens one it has passed on.
    let heard = 0
    for (const word of words(payload.messages.slice(0, at))) {
      heard = this.#heard.indexOf(word, heard) + 1
      if (!heard) return -1
    }
    const key = saidKey(payload.messages[at]!.content)
    for (let index = this.#said.length - 1; index >= 0; index--) {
      if (this.#said[index]!.key === key) return at + 1
      if (!this.#said[index]!.quiet) return -1
    }
    return -1
  }
  /** Goes on with what is new in `payload`. False when it does not go on from here, and nothing was sent. */
  goOn(payload: Payload): boolean {
    const from = this.#from(payload)
    if (from < 0) return false
    // After a tool and then a reply that said nothing, the desk's last word from here is that tool call: its answers follow
    // it once more, and with them the desk's words that went along.
    const after = payload.messages.slice(from), known = (turn: Turn) => turn.content.some(block => block.type === 'tool_result' && this.#answered.has(block.tool_use_id))
    const fresh = after.flatMap((turn, index) => known(turn) && index < after.length - 1 ? [] : turn.content.filter(block => block.type !== 'tool_result' || !this.#answered.has(block.tool_use_id)))
    const results = fresh.flatMap(block => block.type === 'tool_result' ? [block] : []), said = textOf(fresh)
    if (!this.#told.size) {
      if (results.length || !said || !this.#settled) return false
      this.hear([{ role: 'user', content: fresh }])
      this.begin(said)
      return true
    }
    // The Lead stopped in the middle of this turn and the person has written since. Beside a tool's answer their words
    // would be an aside to the older request, and this turn would go on with that. A session told the conversation anew
    // has them as what it is to answer.
    if (said.includes(LEAD_NEWEST_FIRST) && fresh.some(block => block.type === 'text' && block.text.startsWith(LEAD_PERSON_REFERENCE))) return false
    if (results.length !== this.#told.size || results.some(result => !this.#told.has(result.tool_use_id))) return false
    this.hear([{ role: 'user', content: fresh }])
    results.forEach((result, index) => {
      const waiting = this.#told.get(result.tool_use_id)!
      this.#told.delete(result.tool_use_id)
      this.#answered.add(result.tool_use_id)
      // What the desk says beside the results has no message of its own while the agent is mid-turn, so it goes with the last.
      waiting.answer({ ok: !result.is_error, text: index === results.length - 1 && said ? `${result.content}\n\n[from the desk]\n${said}` : result.content })
    })
    return true
  }
  /** Notes what the session is told now, after what it was told before. */
  hear(messages: readonly Turn[]): void { this.#heard.push(...words(messages)) }
  begin(text: string): void {
    this.#settled = null
    this.#session!.turn(text, this.#stop.signal).then(turn => { this.#settled = { text: turn.text } }, (error: unknown) => {
      this.#settled = { error: error instanceof ManagerError ? error : new ManagerError('failed', 'The agent failed.') }
    }).finally(() => this.#wake())
  }
  /** The next thing the agent says or asks for. */
  async next(signal: AbortSignal, idleMs: number, replyMs: number): Promise<Outcome> {
    const started = this.#lastActivity = this.now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const aborted = () => this.#wake()
    signal.addEventListener('abort', aborted, { once: true })
    try {
      for (;;) {
        for (let seen = 0; seen < this.#ready.length;) { seen = this.#ready.length; await new Promise(resolve => setTimeout(resolve, TOGETHER_MS)) }
        if (signal.aborted) return { error: new ManagerError('stopped', 'Stopped.') }
        // What ended it comes before the calls it had made: none of those is run.
        const over = this.failure
        if (over) return { error: over }
        if (this.#ready.length) {
          const calls = this.#ready
          this.#ready = []
          for (const waiting of calls) this.#told.set(waiting.id, waiting)
          return { calls }
        }
        if (this.#settled) return this.#settled as { readonly text: string }
        const now = this.now(), left = Math.min(this.#lastActivity + idleMs, started + replyMs) - now
        if (left <= 0) return { error: new ManagerError('failed', 'The agent stopped answering.') }
        await new Promise<void>(resolve => { this.#wake = resolve; timer = setTimeout(resolve, left) })
        clearTimeout(timer)
      }
    } finally { clearTimeout(timer); signal.removeEventListener('abort', aborted) }
  }
  said(blocks: readonly Block[]): void {
    const words = textOf(blocks).trim()
    this.#said.push({ key: saidKey(blocks), quiet: !blocks.some(block => block.type === 'tool_use') && (!words || isLeadQuiet(words)) })
  }
  async close(): Promise<void> {
    this.#stop.abort()
    for (const waiting of [...this.#ready, ...this.#told.values()]) waiting.answer({ ok: false, text: 'Stopped.' })
    this.#ready = []; this.#told.clear()
    await this.#session?.close()
  }
}

export class LeadAgentTransport implements MessagesTransport {
  #live: Conversation | null = null
  /** Agents left alone until a time, and why. */
  readonly #resting = new Map<string, { readonly until: number; readonly failure: ManagerFailure }>()
  #tail: Promise<unknown> = Promise.resolve()
  #ids = 0
  #generation = 0
  /** Goes up with each of the person's choices of who answers. */
  #epoch = 0
  #opening: string | null = null
  #choosing = false
  #keep: ReturnType<typeof setTimeout> | undefined
  readonly #run = Math.random().toString(36).slice(2, 10)
  constructor(private readonly options: LeadAgentTransportOptions) {}

  /** The agent answering now, and the model it says it uses; null when none is open. */
  get agent(): string | null { return this.#live?.agent.id ?? null }
  get model(): string | null { return this.#live?.model ?? null }
  /** The agent whose session is being opened now. */
  get opening(): string | null { return this.#opening }
  /** Who answers next is being settled now: an agent may be starting for it. */
  get choosing(): boolean { return this.#choosing }
  /** Why an agent is being left alone, and until when; null when it is not. */
  resting(id: string): { readonly until: number; readonly failure: ManagerFailure } | null {
    const rest = this.#resting.get(id)
    if (rest && rest.until <= this.#now()) { this.#resting.delete(id); return null }
    return rest ?? null
  }
  /** The person changed something about an agent (signed in, chose it again): it is asked again, unless it broke its limits. */
  forgive(id: string): void { if (this.resting(id)?.failure !== 'breach') this.#resting.delete(id) }

  /** Puts the session down. The next request opens another from the conversation it carries. */
  reset(): Promise<void> {
    this.#generation++
    return this.#drop()
  }
  /** The next request opens another session, whoever answers then. A reply under way is left to end; a session still opening is not begun. */
  retire(): void { this.#epoch++ }
  send(request: MessagesHttpRequest): Promise<MessagesHttpResponse> {
    // One conversation, so one request at a time. A summary asked for beside a reply waits for it, and is called off with it.
    const generation = this.#generation, next = this.#tail.then(() => this.#send(request, generation))
    this.#tail = next.catch(() => {})
    return next
  }

  #now(): number { return (this.options.now ?? Date.now)() }
  /** `told`: how it ended has been noted already. */
  async #drop(told = false): Promise<void> {
    clearTimeout(this.#keep)
    const live = this.#live
    if (!live) return
    this.#live = null
    const usage = live.usage(), over = told ? null : this.#ending(live)
    if (over) this.#over(live.agent.id, over, true)
    await live.close().catch(() => {})
    this.options.report?.({ type: 'closed', agent: live.agent.id, usage })
  }

  /** How a session ended while nobody was waiting for it, when that says something of its agent: a process that merely went is only opened again. */
  #ending(live: Conversation | null): ManagerError | null {
    const failure = live?.failure
    return failure && failure.failure !== 'failed' && failure.failure !== 'stopped' ? failure : null
  }

  async #send(request: MessagesHttpRequest, generation: number): Promise<MessagesHttpResponse> {
    clearTimeout(this.#keep)
    const payload = parseLeadMessagesBody(request.body)
    const stopped = () => request.signal.aborted || generation !== this.#generation
    let failed: ManagerError | null = null, again = false
    for (;;) {
      if (stopped()) { await this.#drop(); throw refused('agent-failed') }
      const live = this.#live, ending = this.#ending(live)
      let id = live?.agent.id ?? '', outcome: Outcome | null = ending && { error: ending }
      if (!outcome) {
        // One whose allowance is spent finishes what it began, and is asked nothing new.
        const may = !live || live.epoch === this.#epoch && (live.midway || !this.options.spent?.(id)) && (await this.options.mayWork?.(id) ?? true)
        if (stopped()) continue
        if (live && (!may || !live.goOn(payload))) await this.#drop()
        if (!this.#live) {
          const epoch = this.#epoch, choice = await this.#choose(), agent = choice.agents.find(one => !this.resting(one.id))
          if (stopped() || epoch !== this.#epoch) continue
          if (!agent) throw this.#nobody(choice, failed)
          id = agent.id
          const opened = await this.#open(agent, payload, failed, epoch, stopped)
          if (opened === 'called-off') continue
          outcome = opened && { error: opened }
        }
        outcome ??= await this.#next(request)
      }
      if (stopped()) { await this.#drop(); throw refused('agent-failed') }
      if ('error' in outcome) {
        // Called off before anything was sent, because nobody is there now: whoever may work is chosen again.
        if (outcome.error.failure === 'stopped' && outcome.error.what === 'away') { await this.#drop(true); continue }
        failed = outcome.error
        await this.#drop(true)
        const over = this.#over(id, failed, again)
        if (over) return over
        again = true
        continue
      }
      const calls = 'calls' in outcome
      const content = 'calls' in outcome ? outcome.calls.map(({ id, call }) => ({ type: 'tool_use' as const, id, name: call.tool, input: call.input ?? {} }))
        : [{ type: 'text' as const, text: this.#fitted(outcome.text) }]
      this.#live!.said(content)
      this.#keep = setTimeout(() => { void this.#drop() }, this.options.keepMs ?? KEEP_MS)
      this.#keep.unref?.()
      return { status: 200, body: JSON.stringify({ type: 'message', role: 'assistant', content, stop_reason: calls ? 'tool_use' : 'end_turn',
        // The desk's own estimate of the conversation, which is what its context engine measures. What the agent really
        // read includes its own instructions and is its account's business; `closed` reports it.
        usage: { input_tokens: leadEstimatedTokens(Buffer.byteLength(request.body)), output_tokens: leadEstimatedTokens(Buffer.byteLength(JSON.stringify(content))) } }) }
    }
  }
  async #choose(): Promise<LeadManagerChoice> {
    this.#choosing = true
    try { return await this.options.choose() } finally { this.#choosing = false }
  }
  /** `called-off`: the person stopped, chose again, or left an agent that may not work alone, while it was opening. Nothing was sent to it. */
  async #open(agent: LeadManagerAgent, payload: Payload, after: ManagerError | null, epoch: number, stopped: () => boolean): Promise<ManagerError | 'called-off' | null> {
    if (stopped()) return 'called-off'
    const live = new Conversation(agent, standing(payload), epoch, () => `toolu_${this.#run}_${++this.#ids}`, () => this.#now())
    this.#opening = agent.id
    try {
      const may = async () => await this.options.mayWork?.(agent.id).catch(() => false) ?? true
      const model = await live.open(await this.options.cwd(), payload, may)
      if (!await may() || stopped() || epoch !== this.#epoch) { await live.close().catch(() => {}); return 'called-off' }
      this.#live = live
      this.options.report?.({ type: 'opened', agent: agent.id, model, after: after?.failure ?? null })
      live.hear(payload.messages)
      live.begin(opening(payload.messages))
      return null
    } catch (error) { return error instanceof ManagerError ? error : new ManagerError('failed', 'The agent could not be opened.') }
    finally { this.#opening = null }
  }
  #next(request: MessagesHttpRequest): Promise<Outcome> {
    return this.#live!.next(request.signal, this.options.idleMs ?? IDLE_MS, this.options.replyMs ?? REPLY_MS)
  }
  /** Notes a failure. A reply that settles the request, or null when another try is worth making. */
  #over(id: string, error: ManagerError, again: boolean): MessagesHttpResponse | null {
    // A session that says it was stopped, when nobody here stopped it, has failed.
    const failure = error.failure === 'stopped' ? 'failed' : error.failure
    this.options.report?.({ type: 'failed', agent: id, failure, what: error.what, message: error.message })
    if (failure === 'too-long') return { status: 400, processing: 'not-started', body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }) }
    if (failure === 'busy') return { status: 529, processing: 'not-started', retryAfter: '5', body: JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'The agent is busy.' } }) }
    // One fresh start on the same agent; a second failure in the same request leaves it alone.
    if (failure === 'failed' && !again) return null
    const rest = LEFT_ALONE[failure]
    if (rest !== undefined) this.#resting.set(id, { until: this.#now() + rest, failure })
    return null
  }
  #nobody(choice: LeadManagerChoice, failed: ManagerError | null): Error {
    const rests = choice.agents.map(agent => this.resting(agent.id)!)
    if (choice.retryAt || choice.limit || rests.some(rest => rest.failure === 'limit')) return refused('agent-limit', choice.retryAt ?? null)
    if (choice.away && !rests.length && !failed) return refused('agent-away')
    const last = failed?.failure ?? rests[0]?.failure
    return refused(last === undefined ? 'agent-missing' : last === 'signed-out' ? 'agent-signed-out' : last === 'breach' || last === 'not-held' ? 'agent-breach' : 'agent-failed')
  }
  /** Prose longer than the reader takes is cut at its limit; an envelope is left whole, to be refused as one. */
  #fitted(text: string): string {
    return text.length <= REPLY_CHARS || text.trimStart().startsWith('{') ? text : `${text.slice(0, REPLY_CHARS)}…`
  }
}

import { basename } from 'node:path'

import { deskContextContent, HANDOFF_PREFIX, isAgentMessageSource, isHandoffSource, isLeadMessageSource, limitReachedText, splitContextContent, wrapContext, type AgentItem, type SpentLimit, type Turn, type UserContent } from '@harnessdesk/protocol'

import { MOVE_TEXT_CHARS } from '../lead/chats.js'
import { JOB_NOTICE_SOURCE } from '../job-notices.js'
import { CONTINUE_SOURCE, CONTINUE_TEXT } from './decide.js'

/**
 * What another agent is given when a conversation moves to it: the packet.
 *
 * Built on the host from the kept transcript, never from the renderer.
 * Everything taken from the transcript is the agent's output and untrusted; it
 * goes in as quoted text inside the envelope, and the renderer shows the
 * packet through the sanitiser like any message.
 *
 * Capped at the Lead's move size, trimmed from the bottom up — command output
 * first, then the oldest recent turns, then the file list — and never refused:
 * the Lead can ask the person instead of moving, a stuck conversation cannot.
 */

/** Recent turns the packet carries. */
export const RECENT = 6
const AGENT_TAIL = 2_000
const OUTPUT_LINES = 20
const FILES = 20
const FIRST_CAP = 32 * 1024
const TRUNCATED = '[truncated — see the full history]'

export interface PacketMeta {
  /** The stuck agent's display name, and its account's nickname or ordinal; never an email. */
  readonly fromName: string
  readonly fromAccount?: string
  readonly title: string
  /** When the limit was reached. */
  readonly at: number
  /**
   * A seat whose role reads blind (a reviewer its siblings must not see): the
   * packet carries the request and the instruction only — no recent turns, no
   * commands, no files — so its blindness survives the move.
   */
  readonly blind?: boolean
  /** A person selected a new agent in an idle conversation. */
  readonly manualSwitch?: boolean
  /** The account was refused for its billing or balance, not a usage window (`CarryOnCause`). */
  readonly billing?: boolean
  /** What ran out, where the refusal said. */
  readonly limit?: SpentLimit
  /** The person's last message is sent right after the packet, as theirs: it is pointed at, not quoted. */
  readonly follows?: PassedOn
}

/** What the person last asked, with nothing having answered it. */
export interface UnansweredMessage {
  readonly text: string
  /** The blocks the person put with it, such as a page's notes or a referenced conversation, each in its envelope. */
  readonly notes: readonly string[]
  /** Its files, pictures and skills. */
  readonly parts: readonly Exclude<UserContent, { type: 'text' }>[]
}

/** That message as another agent can take it. */
export interface PassedOn {
  /** What is sent, in the order the composer sends it; empty when nothing of it can be. */
  readonly content: readonly UserContent[]
  /** What could not go along, named for the person and for the agent. */
  readonly lost: readonly string[]
}

const quote = (text: string): string => text.split('\n').map(line => `> ${line}`).join('\n')
const tail = (text: string, limit: number): string => text.length <= limit ? text : `…${text.slice(text.length - limit)}`
const lastLines = (text: string, count: number): string => text.split('\n').slice(-count).join('\n')
/** What the person typed; the host's own continuation is not theirs. */
const typed = (item: AgentItem): string | null => {
  if (item.type !== 'userMessage') return null
  const text = splitContextContent(item.content).text
  return text.trim() === CONTINUE_TEXT ? null : text
}
/**
 * The person's last message, when the turn it began and every one since ended
 * unfinished. One that was answered is history: sent again it would be done
 * twice, as when a turn the agent began itself is the one that ran out.
 */
export const unansweredMessage = (turns: readonly Turn[], automatic: (label: string) => boolean = () => false): UnansweredMessage | null => {
  for (const turn of [...turns].reverse()) {
    if (turn.status === 'completed') return null
    for (const item of [...turn.items].reverse()) {
      if (item.type !== 'userMessage') continue
      const blocks = splitContextContent(item.content).injections.filter(({ label }) => label !== CONTINUE_SOURCE && label !== JOB_NOTICE_SOURCE && !automatic(label))
      const others = (label: string): boolean => isHandoffSource(label) || isLeadMessageSource(label) || isAgentMessageSource(label)
      const text = typed(item)?.trim() ? typed(item)! : ''
      const notes = blocks.filter(({ label }) => !others(label)).map(({ label, text }) => wrapContext(label, text))
      const parts = item.content.filter((part): part is UnansweredMessage['parts'][number] => part.type !== 'text')
      // Whatever it holds, it is the last message: what was asked before it is never sent in its place.
      if (text || notes.length || parts.length) return { text, notes, parts }
      // The Lead, another agent or a hand-off asked last. The desk's own lines asked nothing.
      if (blocks.length) return null
    }
  }
  return null
}

/**
 * What of a message another agent can be sent. A file is only a path, in the folder both work in or where the person
 * picked it; a picture goes to an agent that takes one; the notes are text. A skill belongs to the agent it was picked
 * from, so it is named instead.
 */
export const passOn = (message: UnansweredMessage, can: { readonly images: boolean; readonly exists: (path: string) => boolean }): PassedOn => {
  const lost: string[] = [], kept: UserContent[] = []
  for (const part of message.parts) {
    const goes = part.type === 'mention' ? can.exists(part.path) : part.type === 'image' ? can.images : part.type === 'localImage' && can.images && can.exists(part.path)
    if (goes) kept.push(part)
    else lost.push(part.type === 'skill' ? `the skill “${part.name}”` : part.type === 'image' ? part.name ? `“${part.name}”` : 'a picture' : `“${part.type === 'mention' && part.name || basename(part.path)}”`)
  }
  return { content: [...message.notes.map(deskContextContent), ...kept, ...(message.text ? [{ type: 'text' as const, text: message.text }] : [])], lost }
}
const ORIGIN = /^Originally handed off from .*$/m
const REQUEST = /The request:\n((?:>.*(?:\n|$))+)/
/** The composer's own hand-off (`buildHandoff` in the UI) writes its goal as a Markdown section, unquoted. */
const GOAL = /(?:^|\n)## Goal\n([\s\S]*?)(?=\n## |$)/

/**
 * A conversation that was itself handed off began with a packet, not with the
 * person's words: the request it carried is the original goal, and where it
 * came from stays attributed. Two packets start one: carry-on's own, whose
 * request is quoted, and the person's hand-off from the composer, whose goal
 * is a `## Goal` section. Either way the words after the packet ("take it from
 * here") are the hop's instruction, not the work.
 */
const inherited = (turns: readonly Turn[]): { readonly request: string | null; readonly origin: string } | null => {
  for (const turn of turns) for (const item of turn.items) {
    if (item.type !== 'userMessage') continue
    const block = [...(item.context ?? []), ...splitContextContent(item.content).injections].find(entry => isHandoffSource(entry.label))
    if (!block) continue
    const quoted = REQUEST.exec(block.text)?.[1]
    const goal = GOAL.exec(block.text)?.[1]?.trim()
    const request = quoted !== undefined ? quoted.replace(/\n$/, '').split('\n').map(line => line.replace(/^> ?/, '')).join('\n') : goal || null
    const origin = ORIGIN.exec(block.text)?.[0] ?? `Originally handed off from ${block.label.slice(HANDOFF_PREFIX.length)}.`
    return { request, origin }
  }
  return null
}

interface Section { readonly text: string }

export interface HandoffPacket { readonly text: string; readonly recentTurns?: number }

export const carryOnPacket = (turns: readonly Turn[], meta: PacketMeta, cap = MOVE_TEXT_CHARS): string =>
  buildCarryOnPacket(turns, meta, cap).text

export const buildCarryOnPacket = (turns: readonly Turn[], meta: PacketMeta, cap = MOVE_TEXT_CHARS): HandoffPacket => {
  const said = turns.flatMap(turn => turn.items.flatMap(item => { const text = typed(item); return text !== null && text.trim() ? [text] : [] }))
  const origin = inherited(turns)
  let first = origin?.request ?? said[0] ?? ''
  let last = !meta.follows && said.length > (origin ? 0 : 1) && said.at(-1) !== first ? said.at(-1)! : null
  const from = meta.fromAccount ? `${meta.fromName} · ${meta.fromAccount}` : meta.fromName
  const why = meta.manualSwitch ? `The person switched from ${from} to another agent in this conversation.`
    : `Continued here because ${meta.billing ? `${from} was refused for its account’s billing or balance` : limitReachedText(from, meta.limit)} at ${new Date(meta.at).toISOString()}.`
  const back = `Full history: “${meta.title}” on ${meta.fromName}.`
  const lost = meta.follows?.lost.join(', ')
  const instruction = meta.follows ? [
    ...(meta.follows.content.length ? ['The person’s last message comes right after this. Its turn did not finish: go on with it from where it stopped.', ...(lost ? [`Not passed on with it: ${lost}.`] : [])]
      : [`The person’s last message was only this, which could not be passed on: ${lost}. Say so, and ask for what is needed.`]),
    'Check the working tree before redoing anything.',
  ].join(' ') : meta.manualSwitch ? 'Use this as background for the person’s next message. Check the working tree before repeating any action.' : 'Continue the request above from where it stopped. Check the working tree before redoing anything.'

  const recent = meta.blind ? [] : turns.slice(-RECENT)
  const turnSections: Section[] = recent.flatMap((turn, at) => {
    const words = turn.items.flatMap(item => item.type === 'assistantMessage' && item.text.trim() ? [item.text] : []).join('\n\n')
    const asked = turn.items.map(typed).find(text => text !== null && text.trim()) ?? null
    if (!words && !asked) return []
    const lines = [`Turn ${at + 1} of ${recent.length}:`]
    if (asked) lines.push('The person:', quote(tail(asked, AGENT_TAIL)))
    if (words) lines.push('The agent:', quote(tail(words, AGENT_TAIL)))
    return [{ text: lines.join('\n') }]
  })
  // What the person declined never happened: neither a refused command nor a refused write is handed over as done.
  const commandSections: Section[] = recent.flatMap(turn => turn.items.flatMap(item => item.type !== 'command' || item.status === 'declined' ? [] : [{
    text: [`$ ${item.command}`, `exit ${item.exitCode ?? 'unknown'}`, ...(item.output?.trim() ? [quote(lastLines(item.output.trimEnd(), OUTPUT_LINES))] : [])].join('\n'),
  }]))
  const files = [...new Set(recent.flatMap(turn => turn.items.flatMap(item => item.type === 'fileChange' && item.status !== 'declined' && item.status !== 'failed' ? item.changes.map(change => change.path) : [])))].slice(0, FILES)

  const build = (): string => {
    const body = [
      why,
      ...(origin ? [origin.origin] : []),
      `The request:\n${quote(first)}`,
      ...(last !== null ? [`${meta.manualSwitch ? 'The last message' : 'The last message, whose turn did not finish'}:\n${quote(last)}`] : []),
      ...(turnSections.length ? [`Recent turns:\n\n${turnSections.map(section => section.text).join('\n\n')}`] : []),
      ...(commandSections.length ? [`Commands run:\n\n${commandSections.map(section => section.text).join('\n\n')}`] : []),
      ...(files.length ? [`Files changed:\n${files.map(path => `- ${path}`).join('\n')}`] : []),
      back,
      instruction,
    ].join('\n\n')
    return wrapContext(`${HANDOFF_PREFIX}${meta.fromName} — “${meta.title}”`, body)
  }

  let packet = build()
  // Bottom up: command output, then the oldest turns, then the file list. The why, the request, the last
  // message and the link back stay.
  while (packet.length > cap && commandSections.length) { commandSections.shift(); packet = build() }
  while (packet.length > cap && turnSections.length) { turnSections.shift(); packet = build() }
  while (packet.length > cap && files.length) { files.pop(); packet = build() }
  if (packet.length > cap && first.length > FIRST_CAP) { first = `${first.slice(0, FIRST_CAP)}\n${TRUNCATED}`; packet = build() }
  if (packet.length > cap && last !== null) {
    const room = Math.max(0, last.length - (packet.length - cap) - TRUNCATED.length - 16)
    last = `${last.slice(0, room)}\n${TRUNCATED}`; packet = build()
  }
  // Still over, by a first message the envelope's escaping lengthened: cut it to fit rather than refuse the move.
  if (packet.length > cap) {
    first = `${first.slice(0, Math.max(0, first.length - (packet.length - cap) - TRUNCATED.length - 16))}\n${TRUNCATED}`
    packet = build()
  }
  if (meta.manualSwitch && packet.length > cap) {
    // A title, inherited attribution or a request with many escaped delimiters can itself exceed the budget.
    return { recentTurns: 0, text: wrapContext(`${HANDOFF_PREFIX}${meta.fromName.slice(0, 120)}`, [
      'The person switched agents in this conversation.', `The request:\n${quote(first.slice(0, Math.floor(cap / 8)))}`,
      TRUNCATED, instruction,
    ].join('\n\n')) }
  }
  return { text: packet, recentTurns: turnSections.length }
}

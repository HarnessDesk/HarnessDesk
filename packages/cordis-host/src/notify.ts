import { PHONE_CARD_NAME, PHONE_NOTE_TITLE_CHARS } from '@harnessdesk/protocol'

import { defineProposal, type ProposalScope } from './proposals.js'
import type { HostRuntime } from './runtime.js'

/**
 * `ctx.notify`: a note on the person's phone, sent by the desk under the
 * plugin's name. The plugin never reaches a phone itself. The desk sends at
 * most three of a plugin's notes an hour and folds the rest into one summary
 * when the hour is up; a phone can mute the plugin. A tap on the note opens
 * the card it names. See `docs/phone-cards.md`.
 */
export interface PluginNote {
  /** One line, at most 120 characters, shown under the plugin's name. */
  readonly title: string
  /** One of the plugin's own phone cards, which a tap on the note opens. */
  readonly card?: string
}

/** `sent`: the desk sends it now. `folded`: the hour's three are spent, and it is counted in the summary. */
export interface PluginNoteResult {
  readonly status: 'sent' | 'folded'
}

export type NotifyApi = (note: PluginNote) => Promise<PluginNoteResult>

/** The host's side: what a note from the plugin `owner` (its instance id) becomes. */
export type PluginNotes = (owner: string, note: PluginNote) => Promise<PluginNoteResult>

declare module './proposals.js' {
  interface ProposedApis {
    /**
     * A note on the person's phone, under the plugin's name: `{ title, card? }`.
     * Needs the `ui.phone` permission. At most three an hour reach the phone;
     * the rest are folded into one summary. A phone can mute the plugin.
     */
    readonly notify: NotifyApi
  }
}

/** Where the host's notes are set, for each runtime: the kernel's own, and each plugin process's. */
const holders = new WeakMap<HostRuntime, { notes: PluginNotes | null }>()

export const attachNotes = (runtime: HostRuntime, holder: { notes: PluginNotes | null }): void => {
  holders.set(runtime, holder)
}

/** A note as the host is sent it, or the sentence that refuses it. */
export const cleanNote = (note: unknown): PluginNote | { readonly refused: string } => {
  if (typeof note !== 'object' || note === null || Array.isArray(note)) return { refused: 'A note is { title, card? }.' }
  const { title, card } = note as { title?: unknown; card?: unknown }
  if (typeof title !== 'string' || !title.trim()) return { refused: 'A note needs a title.' }
  const line = title.replace(/\s+/g, ' ').trim()
  if (line.length > PHONE_NOTE_TITLE_CHARS) return { refused: `A note's title is at most ${PHONE_NOTE_TITLE_CHARS} characters.` }
  if (card !== undefined && (typeof card !== 'string' || !PHONE_CARD_NAME.test(card))) {
    return { refused: `${JSON.stringify(card)} is not a card name; name one of the plugin's phone cards.` }
  }
  return card === undefined ? { title: line } : { title: line, card }
}

const notifyFor = (scope: ProposalScope): NotifyApi => {
  const owner = String(scope.instanceId)
  const holder = holders.get(scope.runtime)
  let stopped = false
  scope.onDispose(() => { stopped = true })
  return async (note: PluginNote): Promise<PluginNoteResult> => {
    if (stopped) throw new Error('The plugin has stopped; its notes stopped with it.')
    scope.gate.assertUiPhone()
    const clean = cleanNote(note)
    if ('refused' in clean) throw new Error(clean.refused)
    const notes = holder?.notes
    if (!notes) throw new Error('This desk sends no notes to a phone.')
    return notes(owner, clean)
  }
}

defineProposal('notify', 'Notes on the person’s phone, sent by the desk under the plugin’s name: ctx.notify.', notifyFor)

import { mkdirSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'

import { LibraryManifest } from '@harnessdesk/agent-inventory'
import { runtimeId, sessionId } from '@harnessdesk/protocol'

import { AccountSlots } from '../../src/accounts.js'
import { SessionArchive } from '../../src/archive.js'
import { AttachmentTrust } from '../../src/attachments/trust.js'
import { ChatNames } from '../../src/chat-names.js'
import { CredentialBroker } from '../../src/credentials.js'
import { CommandsSeen } from '../../src/evidence/seen.js'
import { Logger, StateStore } from '../../src/index.js'
import { LeadAutonomyStore } from '../../src/lead/autonomy.js'
import { LeadChatWatches } from '../../src/lead/chat-watches.js'
import { LeadMemoryStore } from '../../src/lead/memory.js'
import { LoadoutStore } from '../../src/loadouts.js'
import { SessionNames } from '../../src/names.js'
import { UnlinkOutbox } from '../../src/phone-link.js'
import { PhoneNotes } from '../../src/phone-notes.js'
import { SeatHeldCards } from '../../src/seat-held-cards.js'
import { SessionPicks } from '../../src/session-picks.js'
import { rig as triggers } from './intake-consent.js'

/** Each store that keeps something of the person's, opened afresh for every use, the way a start of the desk does. */
export interface Store {
  readonly name: string
  readonly file: string
  /** Saves one more thing under `name`, `one` or `two`. */
  save(dir: string, name: string): Promise<unknown>
  /** What a fresh start reads back, by the names it was saved under. */
  read(dir: string): Promise<readonly string[]>
}

const agent = runtimeId('fake')
const id = sessionId

export const FIRST: readonly Store[] = [
  {
    name: 'credentials.json', file: 'credentials.json',
    save: (dir, name) => new CredentialBroker(join(dir, 'credentials.json')).store(name, `value of ${name}`, { kind: 'endpoint' }),
    read: async dir => (await new CredentialBroker(join(dir, 'credentials.json')).describe()).map(one => one.name),
  },
  {
    name: 'names.json', file: 'names.json',
    save: (dir, name) => new SessionNames(join(dir, 'names.json')).set(agent, id(name), name),
    read: async dir => (await new SessionNames(join(dir, 'names.json')).entries()).map(one => one.name),
  },
  {
    name: 'chat-names.json', file: 'chat-names.json',
    save: (dir, name) => new ChatNames(join(dir, 'chat-names.json')).keep(agent, id(name), name),
    read: async dir => {
      const names = new ChatNames(join(dir, 'chat-names.json'))
      await names.load()
      return ['one', 'two'].filter(name => names.nameOf(agent, id(name)) === name)
    },
  },
  {
    name: 'session-picks.json', file: 'session-picks.json',
    save: (dir, name) => new SessionPicks(join(dir, 'session-picks.json')).set(agent, id(name), { picks: { model: name }, labels: {} }),
    read: async dir => {
      const picks = new SessionPicks(join(dir, 'session-picks.json'))
      await picks.load()
      return ['one', 'two'].filter(name => picks.of(agent, id(name))?.picks['model'] === name)
    },
  },
  {
    name: 'archive.json', file: 'archive.json',
    save: (dir, name) => new SessionArchive(join(dir, 'archive.json')).set(agent, id(name), true),
    read: async dir => {
      const archive = new SessionArchive(join(dir, 'archive.json'))
      await archive.load()
      return ['one', 'two'].filter(name => archive.has(agent, id(name)))
    },
  },
  {
    // An account's id is made for it, so each is known here by the gateway it was added with.
    name: 'accounts.json', file: 'accounts.json',
    save: async (dir, name) => {
      mkdirSync(join(dir, 'agent'), { recursive: true })
      new AccountSlots(join(dir, 'accounts.json')).add(agent, join(dir, 'agent'), dir, { name, endpoint: 'http://127.0.0.1:1', credentialRef: name } as never)
    },
    read: async dir => new AccountSlots(join(dir, 'accounts.json')).list().map(slot => slot.gateway?.name ?? ''),
  },
  {
    name: 'state.json', file: 'state.json',
    save: async (dir, name) => {
      const state = new StateStore(join(dir, 'state.json'))
      await state.load()
      await state.setPreferences({ [name]: true })
    },
    read: async dir => Object.keys((await new StateStore(join(dir, 'state.json')).load()).preferences).filter(name => name === 'one' || name === 'two'),
  },
]

const project = '/work/project'
const plugin = (name: string) => ({ plugin: name, name, owner: `${name}#1`, cards: [] })
const notes = (dir: string) => new PhoneNotes({
  plugins: () => [plugin('one'), plugin('two')], paired: () => null, deliver: () => {}, file: join(dir, 'phone-cards', 'mutes.json'),
})
const skill = (name: string) => ({ kind: 'skill' as const, name, path: `/skills/${name}`, digest: 'a', at: 1 })
const subject = { project, incarnation: 'repo-1', agent: 'scout', origin: 'project' as const, agentDigest: 'digest', runtime: 'claude', build: '1.0.0', ceiling: 'edit' as const }
const attachment = (name: string) => ({ kind: 'skill' as const, name, digest: name, source: 'agent' as const, pathLabel: name })
const scope = { project, incarnation: 'repo-1', digest: 'd1' }
const unlinks = (dir: string) => UnlinkOutbox.open(join(dir, 'relay-unlinks.json'), {} as never, new Logger('test', { level: 'error', console: false }))
const armed = async (dir: string, trigger: string) => {
  const r = triggers({ home: dir }), review = await r.consent.preview(r.world.project, trigger)
  await r.consent.arm(r.world.project, trigger, review.token!)
}
const TRIGGER: Readonly<Record<string, string>> = { one: 'review', two: 'nightly' }

export const MORE: readonly Store[] = [
  { name: 'muted plugins on a phone', file: 'phone-cards/mutes.json',
    save: (dir, name) => notes(dir).mute({ plugin: name, muted: true, phone: 'phone-a' }),
    read: async dir => (await notes(dir).notes({ phone: 'phone-a' })).plugins.filter(one => one.muted).map(one => one.plugin) },
  { name: 'phones waiting to be unlinked', file: 'relay-unlinks.json',
    save: async (dir, name) => (await unlinks(dir)).record(name),
    read: async dir => JSON.parse(await readFile(join(dir, 'relay-unlinks.json'), 'utf8')) as string[] },
  { name: 'approved attachments', file: 'attachment-trust.json',
    save: async (dir, name) => {
      const trust = new AttachmentTrust(join(dir, 'attachment-trust.json'))
      await trust.approve((await trust.preview(subject, [{ identity: attachment(name), files: [], server: null }])).token)
    },
    read: async dir => {
      const trust = new AttachmentTrust(join(dir, 'attachment-trust.json')), out: string[] = []
      for (const name of ['one', 'two']) if (await trust.permits(subject, attachment(name))) out.push(name)
      return out
    } },
  { name: 'approved commands', file: 'commands-seen.json',
    save: (dir, name) => new CommandsSeen(join(dir, 'commands-seen.json')).approve(scope, { name, run: name }),
    read: async dir => {
      const seen = new CommandsSeen(join(dir, 'commands-seen.json')), out: string[] = []
      for (const name of ['one', 'two']) if (await seen.approved(scope, { name, run: name })) out.push(name)
      return out
    } },
  { name: 'triggers turned on here', file: 'triggers-machine.json',
    save: (dir, name) => armed(dir, TRIGGER[name]!),
    read: async dir => {
      const r = triggers({ home: dir }), listed = (await r.consent.list(r.world.project)).triggers
      return ['one', 'two'].filter(name => listed.find(one => one.id === TRIGGER[name])?.state === 'armed')
    } },
  { name: 'chats the Lead follows', file: 'chats.json',
    save: async (dir, name) => new LeadChatWatches(join(dir, 'chats.json')).watch(await realpath(dir), `fake:${name}`),
    read: async dir => (await new LeadChatWatches(join(dir, 'chats.json')).read(await realpath(dir))).map(one => one.slice(5)) },
  { name: 'what the Library installed', file: 'manifest.json',
    save: async (dir, name) => { const manifest = await LibraryManifest.load(dir); manifest.record(skill(name)); await manifest.save() },
    read: async dir => { const manifest = await LibraryManifest.load(dir); return ['one', 'two'].filter(name => manifest.find('skill', `/skills/${name}`, name)) } },
]

const memory = (dir: string) => LeadMemoryStore.open({ dir })
const unknown = { reported: false as const, reason: 'no' }

/** Stores that answer a refused save in their own words, or go on without it. */
export const QUIET: readonly Store[] = [
  { name: 'the cards each Seat held', file: 'seat-held-cards.json',
    save: async (dir, name) => {
      const held = new SeatHeldCards(join(dir, 'seat-held-cards.json')), card = name === 'one' ? 1 : 2
      await held.observe([{ id: `seat-${name}`, board: 'board', session: { runtime: 'fake', sessionId: name }, openedAt: 1 }] as never,
        { id: 'board', channel: [], intents: [{ id: card, state: 'open', updatedAt: 6, claim: { runtime: 'fake', sessionId: name } }] } as never, () => null)
    },
    read: async dir => (JSON.parse(await readFile(join(dir, 'seat-held-cards.json'), 'utf8')) as { seats: { seat: string }[] }).seats.map(one => one.seat.slice(5)) },
  { name: 'what the Lead remembers', file: 'memory-store.json',
    save: async (dir, name) => {
      const store = await memory(dir)
      return store.change({ action: 'add', text: `remember the word ${name}`, kind: 'preference', tier: 'core', expectedRevision: store.view().revision } as never)
    },
    read: async dir => (await memory(dir)).entries().map(one => one.text.split(' ').at(-1)!) },
  { name: 'the Lead’s rules', file: 'autonomy.json',
    save: (dir, name) => new LeadAutonomyStore({ file: join(dir, 'autonomy.json'), now: () => 1, seq: () => 1, personSeq: () => 1, journal: { setAutonomy: async () => {}, state: {} } } as never)
      .updateRules({ section: name === 'one' ? 'talk' : 'delegate', action: 'edit', text: name, expectedVersion: 0 } as never),
    read: async dir => Object.values((JSON.parse(await readFile(join(dir, 'autonomy.json'), 'utf8')) as { sections: Record<string, { versions: { text: string }[] }> }).sections).map(one => one.versions.at(-1)!.text) },
]

/** A history of lines rather than one record: a newer line in it is kept in a copy, with the rest. */
export const LINES: Store = { name: 'what a conversation was started with', file: 'fake/s1.ndjson',
  save: (dir, name) => new LoadoutStore(dir).append({ version: 1, runtime: agent, session: id('s1'), seat: null, build: '1', source: 'fake', approximate: false, observedAt: 1,
    skills: { reported: true, more: 0, items: [{ name, group: null, origin: null, pathLabel: null, digest: null, tokens: null, count: null, enabled: null }] }, mcp: unknown, memory: unknown, agents: unknown } as never),
  read: async dir => (await new LoadoutStore(dir).history(agent, id('s1'))).map(one => (one.skills as unknown as { items: { name: string }[] }).items[0]!.name) }

import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { LEAD_PULL_REQUEST_REF, leadTeamKey, leadWorkNamedIn, runtimeId, sessionId, sessionKey, sessionLabel, type LeadDigestRef, type LeadMessageRef, type LeadNamedWork, type LeadWorkBoard, type LeadWorkCard, type RuntimeId, type SessionId } from '@harnessdesk/protocol'
import { Button, InlineParts } from '../design'
import { useSnapshot, useStore } from '../state/context'
import type { AppSnapshot } from '../state/snapshot'
import type { AppStore } from '../state/store'
import { openExternal } from '../lib/desktop'
import { sanitizeText } from '../lib/sanitize'

/** Where one link a reply carries goes, once the desk has confirmed it. */
export type LeadRefTarget =
  | { readonly kind: 'chat'; readonly runtime: RuntimeId; readonly session: SessionId }
  | { readonly kind: 'team'; readonly id: string }
  | { readonly kind: 'goal'; readonly id: string }
  | { readonly kind: 'pr'; readonly repository: string; readonly number: string }
  /** A decision card in the Lead conversation. */
  | { readonly kind: 'card'; readonly id: string }
  /** A reminder on the Lead's Work list. */
  | { readonly kind: 'reminder'; readonly id: string }
  /** One row of Settings › Lead: a kept note (`memory:m4`), an autonomy kind or a rule section. */
  | { readonly kind: 'settings'; readonly focus: string }

export interface LeadRefLink { readonly key: string; readonly label: string; readonly title: string; readonly target: LeadRefTarget }

/** What the desk knows, read to confirm a ref. Only what is here can become a link. */
export interface LeadRefDesk {
  readonly runtimes: AppSnapshot['runtimes']
  readonly sessions: AppSnapshot['sessions']
  readonly teams: AppSnapshot['teams']
  readonly goals: AppSnapshot['goals']
  /** The `runtime:session` ids the Lead holds or has held: its chats and the work board's. */
  readonly chats: ReadonlySet<string>
  readonly work: LeadWorkBoard | null
}

const FALLBACK: Record<LeadMessageRef['kind'], string> = { team: 'Team', goal: 'Team', session: 'Chat', chat: 'Chat', work: 'Work item' }

/** The model's own title, as plain text. It names a ref only when the desk has no name of its own for it. */
const modelTitle = (ref: LeadMessageRef) => {
  const title = ref.title ? sanitizeText(ref.title).replace(/\s+/g, ' ').trim() : ''
  return title || FALLBACK[ref.kind]
}

const chatTarget = (id: string, desk: LeadRefDesk): { target: LeadRefTarget; title: string | null } | null => {
  const at = id.indexOf(':')
  if (at <= 0) return null
  const runtime = runtimeId(id.slice(0, at)), session = sessionId(id.slice(at + 1))
  if (!desk.runtimes.some(one => one.id === runtime)) return null
  const known = desk.sessions.get(sessionKey(runtime, session))
  if (!known && !desk.chats.has(id)) return null
  return { target: { kind: 'chat', runtime, session }, title: (known && sessionLabel(known.title, known.preview, '')) || null }
}

/**
 * The Teams and chats this desk lists, by the titles a reply would name them with: a Team by its goal's sentence (what
 * the Lead's desk summary and the phone call it) and by its own name, a chat by its title.
 */
const namedWork = (desk: LeadRefDesk): readonly LeadNamedWork[] => {
  const items: LeadNamedWork[] = []
  for (const view of desk.goals.values()) {
    const name = (desk.teams.get(view.goal.id) ?? view.board)?.name?.trim()
    for (const title of new Set([view.goal.sentence?.trim(), name].filter((one): one is string => Boolean(one))))
      items.push({ kind: 'team', id: view.goal.id, title })
  }
  for (const [id, team] of desk.teams) if (!desk.goals.has(id) && team.name?.trim()) items.push({ kind: 'team', id, title: team.name.trim() })
  for (const session of desk.sessions.values()) if (session.title?.trim())
    items.push({ kind: 'session', id: `${session.runtime}:${session.id}`, title: session.title.trim(), ...(session.archived ? { archived: true } : {}) })
  return items
}

/**
 * The links a reply's refs become. A ref is only a pointer the model wrote: it turns into a link only when the desk
 * itself has what it names, and it is labelled with the desk's own name for it before the model's. Anything the desk
 * cannot find is left out, never drawn as a link that goes nowhere.
 *
 * A reply that carries no refs is read for the titles of the Teams and chats this desk lists, by the rule the phone
 * reads it with (`leadWorkNamedIn`), so the same reply has the same links under it on both (#2149).
 */
export const leadRefLinks = (refs: readonly LeadMessageRef[], desk: LeadRefDesk, text?: string): readonly LeadRefLink[] => {
  if (refs.length === 0 && text) {
    return leadRefLinks(leadWorkNamedIn(text, namedWork(desk)).map(item => ({ kind: item.kind, id: item.id, title: item.title })), desk)
  }
  const links: LeadRefLink[] = [], seen = new Set<string>()
  const add = (ref: LeadMessageRef, target: LeadRefTarget, label: string, title: string) => {
    const key = target.kind === 'chat' ? `chat:${target.runtime}:${target.session}` : target.kind === 'pr' ? `pr:${target.repository}#${target.number}` : target.kind === 'settings' ? `settings:${target.focus}` : `${target.kind}:${target.id}`
    if (seen.has(key)) return
    seen.add(key)
    links.push({ key, label, title, target })
  }
  for (const ref of refs) {
    if (ref.kind === 'chat' || ref.kind === 'session') {
      const found = chatTarget(ref.id, desk)
      if (found) add(ref, found.target, found.title ?? modelTitle(ref), 'Open the chat')
    } else if (ref.kind === 'team' || ref.kind === 'goal') {
      const found = teamTarget(ref.id, desk)
      if (found) add(ref, found.target, found.name || modelTitle(ref), 'Open the Team')
    } else {
      const item = desk.work?.items.find(one => one.id === ref.id), found = item ? workTarget(ref.id, desk) : null
      if (item && found) add(ref, found.target, item.title, found.title)
    }
  }
  return links
}

/**
 * The Team a ref names, by any id the desk knows it by: a goal's own id, the room its board is (what the Lead's tools
 * call a Team, and what the phone also matches), or a room the desk holds with no goal. A goal opens by its goal id,
 * so a reply naming one Team both ways is one link. The Team's own name comes before the goal's sentence.
 */
const teamTarget = (id: string, desk: LeadRefDesk): { target: LeadRefTarget; name: string | null } | null => {
  const goal = desk.goals.get(leadTeamKey([...desk.goals.values()].map(view => ({ goal: view.goal.id, room: view.board?.id ?? null })))(id))
  if (goal) {
    const board = desk.teams.get(goal.goal.id) ?? goal.board
    return { target: { kind: 'goal', id: goal.goal.id }, name: board?.name?.trim() || goal.goal.sentence?.trim() || null }
  }
  const team = desk.teams.get(id)
  return team ? { target: { kind: 'team', id }, name: team.name?.trim() || null } : null
}

/** Where a work item opens: its newest chat, else its Team, else its pull request; null when the desk has none of them. */
const workTarget = (id: string, desk: LeadRefDesk): { target: LeadRefTarget; title: string } | null => {
  const item = desk.work?.items.find(one => one.id === id)
  if (!item) return null
  const chat = item.links.chats.at(-1), team = item.links.teams.at(-1), pr = item.links.prs.at(-1)?.match(LEAD_PULL_REQUEST_REF)
  const found = chat ? chatTarget(chat, { ...desk, chats: new Set([...desk.chats, chat]) }) : null
  if (found) return { target: found.target, title: 'Open its chat' }
  const room = team ? teamTarget(team, desk) : null
  if (room) return { target: room.target, title: 'Open its Team' }
  if (pr) return { target: { kind: 'pr', repository: `${pr[1]}/${pr[2]}`, number: pr[3]! }, title: `Open pull request ${pr[1]}/${pr[2]}#${pr[3]}` }
  return null
}

/**
 * Where a digest item opens, with the tooltip that says so. The host chose the ref from the work ledger, so a chat it
 * names is one the Lead's work holds; it still becomes a link only when this desk has the agent, the Team or the work
 * item it names. A decision card is in the Lead conversation itself. Null: the row stays a plain reading.
 */
export const leadDigestTarget = (ref: LeadDigestRef | undefined, desk: LeadRefDesk): { readonly target: LeadRefTarget; readonly title: string } | null => {
  if (!ref) return null
  if (ref.kind === 'chat') { const found = chatTarget(ref.id, { ...desk, chats: new Set([...desk.chats, ref.id]) }); return found ? { target: found.target, title: 'Open the chat' } : null }
  if (ref.kind === 'team') { const room = teamTarget(ref.id, desk); return room ? { target: room.target, title: 'Open the Team' } : null }
  if (ref.kind === 'pr') { const pr = ref.id.match(LEAD_PULL_REQUEST_REF); return pr ? { target: { kind: 'pr', repository: `${pr[1]}/${pr[2]}`, number: pr[3]! }, title: `Open pull request ${pr[1]}/${pr[2]}#${pr[3]}` } : null }
  if (ref.kind === 'card') return { target: { kind: 'card', id: ref.id }, title: 'Show the decision' }
  if (ref.kind === 'reminder') return { target: { kind: 'reminder', id: ref.id }, title: 'Show the reminder' }
  if (ref.kind === 'memory') return { target: { kind: 'settings', focus: `memory:${ref.id}` }, title: 'Show the note in Settings' }
  if (ref.kind === 'setting') return { target: { kind: 'settings', focus: ref.id }, title: 'Show the setting' }
  return workTarget(ref.id, desk)
}

/** Each click on a door into the Lead page is its own request, so a second click shows the row again. */
let doorClicks = 0
/** Opens what a link names: a chat, a Team, a pull request in the browser, or a decision card in the Lead conversation. */
export const openLeadRefTarget = (store: Pick<AppStore, 'openSession' | 'openTeamRoom' | 'openGoal' | 'openDestination'>, target: LeadRefTarget): void => {
  if (target.kind === 'chat') void store.openSession(target.session, { runtime: target.runtime })
  else if (target.kind === 'team') store.openTeamRoom(target.id)
  else if (target.kind === 'goal') store.openGoal(target.id)
  else if (target.kind === 'card' || target.kind === 'reminder') store.openDestination({ kind: 'lead', focus: target.id, nonce: ++doorClicks })
  else if (target.kind === 'settings') store.openDestination({ kind: 'settings', route: { kind: 'section', section: 'lead', focus: target.focus, nonce: ++doorClicks } })
  else openExternal(`https://github.com/${target.repository}/pull/${target.number}`)
}

/** The chats, Teams and work a reply names, as links under it that open them. */
export const LeadRefs = ({ refs, text, shown }: {
  readonly refs: readonly LeadMessageRef[]; readonly text?: string
  /** Work the reply already shows as a card of its own: a link to it as well would say the same thing twice. */
  readonly shown?: readonly LeadWorkCard[]
}) => {
  const store = useStore(), snapshot = useSnapshot()
  const state = useSyncExternalStore(store.lead.subscribe, () => store.lead.state)
  const wantsWork = refs.some(ref => ref.kind === 'work')
  useEffect(() => { if (wantsWork && !state.work) void store.lead.readWork().catch(() => {}) }, [store, wantsWork, state.work])
  const { runtimes, sessions, teams, goals } = snapshot, held = state.chats, work = state.work ?? null
  // A reply with no refs folds, sorts and scans every title on the desk; do it when the desk or the reply changes, not on
  // every render of a long thread.
  const links = useMemo(() => {
    const chats = new Set([...(held ?? []).map(chat => chat.id), ...(work?.items ?? []).flatMap(item => item.links.chats)])
    const drawn = new Set(shown?.flatMap(card => card.links.chats))
    return leadRefLinks(refs, { runtimes, sessions, teams, goals, chats, work }, text)
      .filter(link => link.target.kind !== 'chat' || !drawn.has(`${link.target.runtime}:${link.target.session}`))
  }, [refs, text, shown, runtimes, sessions, teams, goals, held, work])
  if (!links.length) return null
  const open = (target: LeadRefTarget) => openLeadRefTarget(store, target)
  return <div data-slot="lead-refs"><InlineParts>
    {links.map(link => <Button key={link.key} variant="link" size="inline-link" title={link.title} onClick={() => open(link.target)}>{link.label}</Button>)}
  </InlineParts></div>
}

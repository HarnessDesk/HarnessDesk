/**
 * How long a message the app has to make outside the conversation stays gone.
 *
 * Every banner used to remember its own dismissal its own way — one kept a
 * bounded set of window-stamped keys, another wrote a flag per agent — and
 * both kept it in `localStorage`, where nobody could see it or undo it.
 *
 * And where none of it survived a launch. The host binds its HTTP server on
 * port 0, so the renderer's origin is `http://127.0.0.1:<a new port>` every
 * time the app starts, and `localStorage` is per origin: every dismissal the
 * app had ever written was thrown away by the next start. That is why the
 * same banners greeted the user at every launch, and it is why nothing here
 * was worth migrating — there was never anything on the other side to carry
 * over. Anything a dismissal has to outlive a run goes to host preferences,
 * which is where the rest of this file's state lives.
 *
 * (`hd.sidebarWidth`, `hd.detailsWidth` and `hd.otherProjects` are still on
 * `localStorage` and still reset at every launch, for the same reason.)
 *
 * The fix is not a third mechanism. It is one field on the message:
 *
 * - `event` — a toast. It leaves on its own and is never remembered.
 * - `session` — something that is happening now. Dismissing it puts away this
 *   occurrence and nothing more: a dropped connection is news every time it
 *   drops, so it is never written down and never silenceable.
 * - `occurrence` — a condition. Dismissing it puts *this* instance away; it
 *   comes back when the fact is genuinely new, which for a metered lane means
 *   the next reset window.
 * - `once` — an offer. Dismissing it answers the question for good.
 *
 * And one escalation on top, which is what makes this scale past the banners
 * that exist today: a message put away twice has proved it is not news, so the
 * third time its dismiss control also offers to stop showing it. Nothing is
 * added to a card the user has not already ignored twice.
 *
 * Muting is per *kind*, not per instance. "Codex will run out before it
 * refills" and "Cursor will run out before it refills" are one sentence about
 * two agents, and someone tired of the sentence is tired of it. That also
 * keeps the Notifications page a fixed, readable list instead of one that
 * grows a row every time an agent is registered.
 */

export type NoticeLifetime = 'event' | 'session' | 'occurrence' | 'once'

/**
 * What a message is, for the purposes of remembering that it was put away.
 *
 * `key` is this instance — it carries the window, so a dismissal survives the
 * countdown in the sentence moving every minute. `kind` is the same message
 * with the instance stripped, and it is what a mute is about.
 */
export interface NoticeIdentity {
  readonly key: string
  readonly kind: string
  readonly lifetime: NoticeLifetime
}

/** What the user has told the app about one kind of message. */
export interface NoticeRecord {
  /** Times this kind has been put away. Drives the escalation, nothing else. */
  readonly count: number
  /** When that last happened, so the settings page can say how long ago. */
  readonly at: number
}

export interface NoticePolicy {
  /** Kinds the user has told the app to stop showing. */
  readonly muted: readonly string[]
  /** Per kind, how often and how recently it has been put away. */
  readonly records: Readonly<Record<string, NoticeRecord>>
  /**
   * Instances already put away, newest last.
   *
   * Bounded: these are per-window facts and the oldest stopped being true long
   * ago. A few dozen is more than enough to stop a banner nagging without
   * letting the list grow for the life of a machine.
   */
  readonly seen: readonly string[]
  /** Where a kind is shown, when a person has moved it from its default. */
  readonly surfaces: Readonly<Record<string, NoticeSurface>>
  /**
   * Standing notices already copied into the inbox, by their own `key`.
   *
   * A message kept there is not re-added the moment its window redraws it —
   * that would undo a "Clear" or a read the instant the condition it names is
   * still true, which is every render. Keyed separately from the inbox itself
   * so clearing or reading the inbox copy never re-opens the door: the key
   * only leaves this list when the underlying occurrence does, which shows up
   * here as a new key.
   */
  readonly kept: readonly string[]
}

const SEEN_LIMIT = 40
const KEPT_LIMIT = 40

// Content memory is permanent; window-scoped standing keys keep their existing bound.
const boundedKept = (keys: readonly string[]): readonly string[] => [...keys.filter(key => key.startsWith('content:')), ...keys.filter(key => !key.startsWith('content:')).slice(-KEPT_LIMIT)]

/**
 * How many times a kind has to be put away before its dismiss control offers
 * to silence it. Two, so the offer only ever appears on the third sighting of
 * something the user has already twice declined to act on.
 */
export const MUTE_AFTER = 2

export const emptyNoticePolicy = (): NoticePolicy => ({ muted: [], records: {}, seen: [], surfaces: {}, kept: [] })

const strings = (raw: unknown): readonly string[] =>
  Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === 'string') : []

/** Preferences are a file someone can edit; read them the way a parser would. */
export const readNoticePolicy = (raw: unknown): NoticePolicy => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return emptyNoticePolicy()
  const source = raw as Partial<Record<keyof NoticePolicy, unknown>>
  const records: Record<string, NoticeRecord> = {}
  if (typeof source.records === 'object' && source.records !== null && !Array.isArray(source.records)) {
    for (const [kind, value] of Object.entries(source.records as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) continue
      const record = value as Partial<NoticeRecord>
      const count = typeof record.count === 'number' && record.count > 0 ? Math.floor(record.count) : 0
      if (count === 0) continue
      records[kind] = { count, at: typeof record.at === 'number' ? record.at : 0 }
    }
  }
  const surfaces: Record<string, NoticeSurface> = {}
  if (typeof source.surfaces === 'object' && source.surfaces !== null && !Array.isArray(source.surfaces)) {
    for (const [kind, value] of Object.entries(source.surfaces as Record<string, unknown>)) {
      const entry = noticeKind(kind)
      // Only a surface this kind may take survives a read: a stored choice
      // the list has since narrowed falls back to the default, not to nowhere.
      if (entry && typeof value === 'string' && (entry.surfaces as readonly string[]).includes(value)) {
        surfaces[kind] = value as NoticeSurface
      }
    }
  }
  return {
    muted: strings(source.muted),
    records,
    seen: strings(source.seen).slice(-SEEN_LIMIT),
    surfaces,
    kept: boundedKept(strings(source.kept)),
  }
}

/**
 * Whether this message should stay off the screen.
 *
 * Only asked of the two lifetimes that outlive the app run. A toast and a
 * dropped connection are put away where they are shown, because there is
 * nothing about either that a later launch should still be honouring.
 */
export const isSilenced = (policy: NoticePolicy, identity: NoticeIdentity): boolean => {
  if (identity.lifetime === 'event' || identity.lifetime === 'session') return false
  if (policy.muted.includes(identity.kind)) return true
  return policy.seen.includes(identity.key)
}

/**
 * The policy after the user puts a message away.
 *
 * An offer answers its question outright — "not now" on a first-run import is
 * not a request to be asked again next launch — so `once` mutes its kind and
 * gets an entry on the Notifications page for free, which is the only honest
 * way to offer a way back. A condition only puts this instance away.
 */
export const afterDismiss = (policy: NoticePolicy, identity: NoticeIdentity, now: number): NoticePolicy => {
  if (identity.lifetime === 'event' || identity.lifetime === 'session') return policy
  const previous = policy.records[identity.kind]
  const records = {
    ...policy.records,
    [identity.kind]: { count: (previous?.count ?? 0) + 1, at: now },
  }
  if (identity.lifetime === 'once') {
    return { ...policy, records, muted: mutedWith(policy.muted, identity.kind) }
  }
  const seen = policy.seen.includes(identity.key)
    ? policy.seen
    : [...policy.seen, identity.key].slice(-SEEN_LIMIT)
  return { ...policy, records, seen }
}

const mutedWith = (muted: readonly string[], kind: string): readonly string[] =>
  muted.includes(kind) ? muted : [...muted, kind]

export const withMuted = (policy: NoticePolicy, kind: string, muted: boolean): NoticePolicy => ({
  ...policy,
  muted: muted ? mutedWith(policy.muted, kind) : policy.muted.filter((entry) => entry !== kind),
})

/** Whether this standing notice's own key has already been copied into the inbox. */
export const wasKept = (policy: NoticePolicy, key: string): boolean => policy.kept.includes(key)

/** Records that a standing notice's key has been copied into the inbox, so it is not copied again while it holds. */
export const withKept = (policy: NoticePolicy, key: string): NoticePolicy =>
  policy.kept.includes(key) ? policy : { ...policy, kept: boundedKept([...policy.kept, key]) }

/**
 * Forgets that a key was copied into the inbox — called the moment a
 * standing notice moves on to a different key (or none), which for a kind
 * whose key carries no window of its own (`signin:<runtime>`,
 * `health:<id>:<message>`) is the only way "the occurrence ended" ever shows
 * up. Without this, signing out a second time would find its own key still
 * marked kept from the first, and never be copied into the inbox again.
 */
export const withoutKept = (policy: NoticePolicy, key: string): NoticePolicy =>
  policy.kept.includes(key) ? { ...policy, kept: policy.kept.filter((entry) => entry !== key) } : policy

/**
 * Whether this message's dismiss control should also offer to silence it.
 *
 * Only for conditions: an offer is already answered for good by its own
 * dismissal, and putting a second door on it would ask the same question
 * twice. And never for something already silent.
 */
export const offersMute = (policy: NoticePolicy, identity: NoticeIdentity): boolean => {
  if (identity.lifetime !== 'occurrence') return false
  if (policy.muted.includes(identity.kind)) return false
  if (!NOTICE_KINDS.some((entry) => entry.kind === identity.kind)) return false
  return (policy.records[identity.kind]?.count ?? 0) >= MUTE_AFTER
}

/**
 * One kind of message, in the words the Notifications page shows.
 *
 * This list *is* the set of messages that can be silenced. Anything a banner
 * raises under a kind that is not here can still be dismissed, but never muted
 * — which is how the reconnection notice stays un-silenceable without needing
 * a flag of its own. A dropped link is the one thing that must always speak.
 */
export interface NoticeKind {
  readonly kind: string
  readonly lifetime: NoticeLifetime
  readonly title: string
  /** What is lost by silencing it — never a restatement of the title. */
  readonly detail: string
  /** What the message is for, which is how the Notifications page groups it. */
  readonly use: NoticeUse
  /** Where it may be shown, the first being where it goes unless moved. */
  readonly surfaces: readonly [NoticeSurface, ...NoticeSurface[]]
  /** A kind's own words for a surface, where the shared label would mislead. */
  readonly labels?: Partial<Readonly<Record<NoticeSurface, string>>>
}

/**
 * The surfaces a kind can be placed on — the design system's own names
 * (`design/patterns/Notices.tsx`). A toast is not among them: it is for the
 * result of something just done, which no setting moves.
 */
export type NoticeSurface = 'card' | 'composer' | 'strip' | 'inbox' | 'conversation'

/**
 * Why a message exists, which decides where it can sensibly go.
 *
 *   blocks       something that stops a turn from starting: it belongs on the
 *                composer of the conversation it blocks, or at most the strip.
 *   convenient   something to do when there is a moment: the sidebar's card,
 *                the strip, or kept in the inbox.
 *   agents       an Agent writing to the person (`notify_person`): kept in the
 *                inbox, or, when it is waiting on a decision, on its own
 *                conversation's composer. Never a card, a strip or a toast.
 */
export type NoticeUse = 'blocks' | 'convenient' | 'agents' | 'info' | 'conversation'

export { classifyNotice, contentKeyFor } from '@harnessdesk/protocol'

export const NOTICE_USES: readonly { readonly use: NoticeUse; readonly title: string; readonly detail: string }[] = [
  { use: 'info', title: 'Runtime information', detail: 'Quietly kept in the Inbox. Unchanged content never becomes news again.' },
  { use: 'conversation', title: 'In a conversation', detail: 'Quiet lines in the conversation they are about.' },
  {
    use: 'blocks',
    title: 'When something stops a turn',
    detail: 'Shown on the composer of the conversation it would stop, so nothing else is covered.',
  },
  {
    use: 'convenient',
    title: 'When there is something to do later',
    detail: 'Updates and offers wait at the foot of the sidebar, one at a time, or in the inbox.',
  },
  {
    use: 'agents',
    title: 'When an Agent writes to you',
    detail: 'News goes to the inbox; a decision it is waiting on shows on its own conversation.',
  },
]

/** The words each surface goes by on the Notifications page. */
export const SURFACE_LABEL: Readonly<Record<NoticeSurface, string>> = {
  card: 'Sidebar card',
  composer: 'Above the composer',
  strip: 'Strip above the pane',
  inbox: 'Inbox only',
  conversation: 'In the conversation',
}

/** Where a kind is shown now — or null when it has been turned off. */
export const surfaceFor = (policy: NoticePolicy, kind: string): NoticeSurface | null => {
  const entry = noticeKind(kind)
  if (!entry) return null
  if (policy.muted.includes(kind)) return null
  return policy.surfaces[kind] ?? entry.surfaces[0]
}

/**
 * Moves a kind to a surface, or turns it off (`null`). Moving it also turns it
 * back on: choosing a place for a message is asking to see it there.
 */
export const withSurface = (policy: NoticePolicy, kind: string, surface: NoticeSurface | null): NoticePolicy => {
  const entry = noticeKind(kind)
  if (!entry) return policy
  if (surface === null) return withMuted(policy, kind, true)
  if (!entry.surfaces.includes(surface)) return policy
  const { [kind]: _previous, ...rest } = policy.surfaces
  return {
    ...withMuted(policy, kind, false),
    // The default is not stored, so a later change of default reaches
    // everybody who never moved the kind themselves.
    surfaces: surface === entry.surfaces[0] ? rest : { ...rest, [kind]: surface },
  }
}

export const NOTICE_KINDS: readonly NoticeKind[] = [
  ...([
    ['runtime:config', 'Configuration warnings', 'Settings the runtime ignored, with the configuration file and what it runs without.'],
    ['runtime:deprecation', 'Retiring settings', 'Settings or features the runtime is retiring, with its guidance.'],
    ['runtime:warning', 'Runtime warnings', 'Information from a runtime that is not about one conversation.'],
    ['app:background', 'Background reads', 'A background read or extension reported a problem.'],
    ['app:drafts', 'Draft storage', 'A draft could not be saved for a later window.'],
    ['usage:crossing', 'Usage changes', 'A runtime crossed a usage threshold. Its standing condition stays beside the composer.'],
    ['usage:switched', 'Account switches', 'New sessions moved to the next account because one reached its limit.'],
    ['usage:carry-on', 'Usage limits in a conversation', 'A kept copy of each one. The card over the conversation and the mark in it always show.'],
  ] as const).map(([kind, title, detail]): NoticeKind => ({ kind, title, detail, lifetime: 'occurrence', use: 'info', surfaces: ['inbox'] })),
  ...([
    ['git:outside', 'Outside git writes', 'A native write bypassed the gateway; no requester is named for it.'],
    ['git:steering', 'Git write decisions', 'The host steered or refused a native git or forge write.'],
    ['conversation:warning', 'Conversation warnings', 'Information the runtime reports about this conversation.'],
    ['conversation:compacted', 'Context compacted', 'The runtime made room for more of the conversation.'],
    ['conversation:rerouted', 'Model changed', 'The runtime changed the model for this conversation.'],
    ['conversation:model-unavailable', 'Model no longer offered', 'A reopened conversation moved to another model or to the agent’s own choice because its previous model is unavailable.'],
    ['conversation:fork', 'Branch history', 'The new branch needs its history read again.'],
    ['conversation:verification', 'Verification cancelled', 'A verification request could not be completed.'],
    ['job:ended', 'Background job ends', 'A job the agent started ended while it could not be told, with why no turn started.'],
    ['plugin:next-conversation', 'Plugins added during a conversation', 'An agent that takes its tools as a conversation opens gets a new plugin’s tools in the next one.'],
  ] as const).map(([kind, title, detail]): NoticeKind => ({ kind, title, detail, lifetime: 'occurrence', use: 'conversation', surfaces: ['conversation'] })),
  {
    kind: 'usage:pace',
    lifetime: 'occurrence',
    title: 'On course to run out',
    detail: 'A runtime is spending faster than its plan will last until the next reset.',
    use: 'blocks',
    surfaces: ['composer', 'strip', 'inbox'],
  },
  {
    kind: 'usage:spent',
    lifetime: 'occurrence',
    title: 'Out of quota',
    detail: 'A runtime has nothing left until its window resets. Silencing this does not hide the runtime.',
    use: 'blocks',
    surfaces: ['composer', 'strip', 'inbox'],
  },
  {
    kind: 'usage:limits',
    lifetime: 'occurrence',
    title: 'Rate limit reached',
    detail: 'A runtime reports a limit of its own.',
    use: 'blocks',
    surfaces: ['composer', 'strip', 'inbox'],
  },
  {
    kind: 'agent:signin',
    lifetime: 'occurrence',
    title: 'Runtime not signed in',
    detail: 'A runtime has no account connected, so its sessions cannot start. The Runtimes page says the same.',
    use: 'blocks',
    surfaces: ['composer', 'strip', 'inbox'],
  },
  {
    kind: 'agent:health',
    lifetime: 'occurrence',
    title: 'Runtime unavailable',
    detail: 'A runtime cannot start, with what to do about it.',
    use: 'blocks',
    surfaces: ['composer', 'strip', 'inbox'],
  },
  {
    kind: 'agent:message',
    lifetime: 'occurrence',
    title: 'Messages from Agents',
    detail: 'What an Agent chose to tell you outside its conversation: work it finished, a task it suggests, a decision it is waiting on.',
    use: 'agents',
    surfaces: ['composer', 'inbox'],
    labels: { composer: 'Where the Agent asks' },
  },
  {
    kind: 'import:offer',
    lifetime: 'once',
    title: 'Import from your other runtimes',
    detail: 'The offer to bring over skills and servers another runtime already has. Customize can import them at any time.',
    use: 'convenient',
    surfaces: ['card', 'strip', 'inbox'],
  },
  {
    // The diff's one-line tip (`DiffView`). It reads only whether its kind is
    // muted, so Off puts it away and choosing its place brings it back.
    kind: 'tip:diff-line-note',
    lifetime: 'once',
    title: 'How to add a note on a diff line',
    detail: 'The line over the first diff that takes notes, saying a click on a line number adds one and a shift-click picks a range.',
    use: 'conversation',
    surfaces: ['conversation'],
    labels: { conversation: 'Over the diff' },
  },
]

export const noticeKind = (kind: string): NoticeKind | null =>
  NOTICE_KINDS.find((entry) => entry.kind === kind) ?? null

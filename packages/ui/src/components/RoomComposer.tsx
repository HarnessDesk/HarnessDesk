import { isRecord, RECORD_REASON } from '../lib/team-record'
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type Dispatch,
  type SetStateAction,
} from 'react'

import {
  TEAM_MESSAGE_CHARS,
  sessionKey,
  teamDeliveryStatus,
  type SessionId,
  type SessionKey,
  type TeamPeerInfo,
  type TeamMessage,
} from '@harnessdesk/protocol'

import type { Tint } from '../design'
import type { Brand } from '../lib/brands'
import { closeMentionGap, cycle, detectMention, stripMention } from '../lib/triggers'
import { useSnapshot, useStore } from '../state/context'
import { useComposerPrompt, useComposerRest, useStopPress } from '../lib/use-composer-rest'
import { useMount } from '../panels/mount'
import {
  ComposerChip,
  ComposerChips,
  ComposerFacts,
  ComposerGap,
  ComposerSend,
  ComposerShell,
  ComposerStrip,
  ComposerText,
  ComposerTools,
  Button,
  Dot,
  IssueMark,
  Text,
  TurnWorkLive,
} from '../design'
import { BrandMark } from './BrandIcons'
import { AgentIcon, SendIcon, StopIcon, TeamIcon } from './Icons'
import { ComposerNoticeStack, ComposerTail, MemberName, Menu, MenuItem, MenuLabel, MenuNote, MenuSeparator, MenuToggle, Popover } from '../design'
import { ComposerNotices, NoticeStripOutlet } from './Notices'
import { mainNoticeHost } from '../state/workbench'
import { TriggerMenu, type TriggerItem } from './TriggerMenu'
import { RoomComposerOptions } from './RoomComposerOptions'
import { HoldingMessagesChip } from './RoomMessaging'

/**
 * What the composer needs to know about one member.
 *
 * A projection of the row the rail draws, handed down rather than fetched
 * again — the roster and the recipient menu answering "who is here" from two
 * different reads is how a composer offers a member the rail has crossed out.
 * `busy` in particular is live for a conversation this renderer has open and
 * the host's snapshot otherwise, and that resolution belongs in one place.
 *
 * Structural, so the pane's own `Member` is one of these without a mapping.
 */
export interface RoomMember {
  readonly key: SessionKey
  readonly peer: TeamPeerInfo
  readonly displayName?: string
  readonly brand: Brand | null
  readonly busy: boolean
  readonly canUseBoard: boolean
  readonly title: string | null
  /** The account's ring, the colour the rail draws this member's face in. */
  readonly tint?: Tint
  /** A host-observed reason this member cannot receive right now. */
  readonly unavailable?: string
}

export interface RoomComposerDraft {
  readonly text: string
  readonly to: readonly SessionKey[]
  /** What each member in `to` was called when chosen: one who has left is in no roster any more. */
  readonly names?: Readonly<Record<string, string>>
  readonly selection?: { readonly start: number; readonly end: number; readonly direction: 'forward' | 'backward' | 'none' }
}
const clampSelection = (selection: RoomComposerDraft['selection'], length: number): RoomComposerDraft['selection'] => selection
  ? { start: Math.max(0, Math.min(selection.start, length)), end: Math.max(0, Math.min(selection.end, length)), direction: selection.direction }
  : undefined
export interface RoomComposerDraftState {
  readonly value: RoomComposerDraft
  readonly onChange: Dispatch<SetStateAction<RoomComposerDraft>>
}
export const EMPTY_ROOM_DRAFT: RoomComposerDraft = { text: '', to: [] }
const LOADING_SEATS = 'Loading the visible Seats…'
const NOBODY: readonly { readonly key: SessionKey; readonly name: string }[] = []

/**
 * What the room can ask of its composer from outside.
 *
 * One verb, because there is one thing another surface in a room legitimately
 * wants: *put this member in the audience*. A name card hanging off a message
 * in the chat offers **Message** and has to land somewhere; before the
 * audience existed that was `setTo` on the pane's own state, and moving the
 * state into this component took the destination away with it.
 *
 * The room keeps words and audience together when this box moves between
 * Chat and the grid; the handle lets a name card address that same draft.
 */
export interface RoomComposerHandle {
  /** Adds a member to the audience, as picking them from `@` would. */
  readonly address: (key: SessionKey) => void
  /**
   * Puts the caret in the text well — what the composer returning after an
   * approval is answered, or "tell it what to do instead" from a denial,
   * both mean in practice: the words go here next.
   */
  readonly focus: () => void
}

/**
 * A run of members, named. Three and then a count, because the sentence this
 * lands in is read at a glance and a room can hold a hundred.
 */
const nameList = (members: readonly RoomMember[]): ReactNode => {
  const named = (one: RoomMember): ReactNode => (
    <MemberName
      key={one.key}
      name={one.displayName ?? one.peer.nickname}
      tint={one.tint}
      mark={one.brand ? <BrandMark brand={one.brand} size={10} /> : <AgentIcon size={10} />}
    />
  )
  const shown = members.slice(0, 3)
  const parts = shown.flatMap((one, index) => (index === 0 ? [named(one)] : [', ', named(one)]))
  if (members.length <= 3) return <>{parts}</>
  return <>{parts} and {members.length - 3} more</>
}

/** The audience, named the way a person would say it. */
const audienceLabel = (names: readonly string[]): string => {
  if (names.length === 0) return 'Everyone'
  if (names.length <= 2) return names.join(', ')
  return `${names.slice(0, 2).join(', ')} +${names.length - 2}`
}


/** How long a receipt that all have it stays over the box. */
const RECEIPT_MS = 6_000

/**
 * The room's composer.
 *
 * The conversation's box asks *which agent answers*; this one asks **who this
 * reaches**, and that is the only difference in the design. Everything else —
 * the shell, the 14px text well, the ghost anchor on the left, the round
 * accent coin on the right, the weight that coin takes when the message will
 * be held — is the conversation's, because the two boxes sit one click apart
 * inside this pane and two things that nearly match read worse than two that
 * plainly differ.
 *
 * ---------------------------------------------------------------------------
 * The audience is one piece of state with three ways in
 *
 * A `<select>` held it before, which could say *one* or *all* and nothing
 * between — so "Opus and GPT, compare your findings" was two posts or a trip
 * to the board, in a surface whose whole reason for existing is that work
 * splits. It also could not carry what the reader needs to choose: a member
 * has a brand, a model, a light saying it is mid-turn, and sometimes a
 * refusal — *cannot take jobs, tools not reachable* — and an `<option>` is a
 * string.
 *
 *   The anchor   leftmost in the tool row, where the conversation puts the
 *                agent. Reads `Everyone`, or `Opus`, or `Opus, GPT +1`.
 *   The chips    above the text, when the audience is narrowed. Removable.
 *   `@`          for hands already typing.
 *
 * `@` **builds the audience; it does not notify.** Slack's meaning cannot be
 * imported, because here delivery *is* notification: a post is pushed into
 * each member's context as an ordinary user prompt — it wakes them, it costs
 * a turn, it spends the user's money. A mention that did not change who
 * receives the message would be decoration with a bill attached. Naming
 * somebody in prose already works and needs no mechanism: the words go out
 * raw and every agent reads them.
 *
 * ---------------------------------------------------------------------------
 * What it says before you press send
 *
 * Three facts the host knows and the box used to keep to itself until after
 * the fact: a recipient mid-turn means the message is *queued*, so the coin
 * takes the tinted weight the conversation's coin takes for the same reason; a
 * recipient whose tools are unreachable will not hear it, so the line under
 * the text says so; and the host's character limit is counted here, from a
 * thousand short, because a person who learns the limit from a refused row
 * has already lost the paste.
 *
 * Board-only is the fourth, and it was a defect rather than a gap. The switch
 * stops *agents* messaging each other — `Team.setMessaging` says so in its own
 * comment, and `Team.post` has no messaging check at all — and yet this box
 * disabled itself and told the one participant who can always talk that
 * messages were off.
 */
export const RoomComposer = ({
  ref,
  room,
  members,
  messaging,
  onMessaging,
  messagingReason,
  card,
  statusLine,
  suspended = false,
  onTrouble,
  onPosted,
  defaultAudience,
  draftState,
  tileLabels,
  stopped = false,
}: {
  /** See `RoomComposerHandle`. React 19 passes this as an ordinary prop. */
  readonly ref?: Ref<RoomComposerHandle>
  readonly room: string
  /** The roster, or null while the host has not answered yet. */
  readonly members: readonly RoomMember[] | null
  readonly messaging: boolean
  readonly onMessaging: () => Promise<void>
  readonly messagingReason?: string
  /**
   * A member's name card, hung off the chip that carries them.
   *
   * A render prop rather than a card built here, which is the pattern the chat
   * stream already uses for the same reason: the pane owns the one reader that
   * turns a `Member` into card facts, and a second copy in here would be the
   * two surfaces disagreeing about the same agent that reader exists to
   * prevent. The composer stays ignorant of what a card is.
   *
   * The chips only. The `@` list and the audience menu are transient
   * keyboard-driven lists, and a hover card over a row being arrowed through
   * paints over the list and races the pick.
   */
  readonly card?: (key: SessionKey, node: ReactNode) => ReactNode
  /** The Team's live activity line, joined with this composer's state notice. */
  readonly statusLine?: ReactNode | ((suppressWorking: boolean) => ReactNode)
  /** Keep the composer state mounted while an approval occupies its slot. */
  readonly suspended?: boolean
  readonly onTrouble: (message: string | null) => void
  /** A post of your own always brings the reader back to the floor. */
  readonly onPosted: () => void
  /** Omitted in Chat; a grid supplies the visible tiles instead of broadcasting. */
  readonly defaultAudience?: readonly SessionKey[]
  /** Grid letters are aliases for the same addressed audience, never separate routing. */
  readonly tileLabels?: ReadonlyMap<SessionKey, string>
  /** The room owns this when the box can move between Chat and the grid. */
  readonly draftState?: RoomComposerDraftState
  /**
   * The Team has had Seats and every one of them has stopped. An empty roster
   * then is not an empty Team: Details still lists those Seats, and "no agents
   * yet" beside them is two surfaces disagreeing about one Team (#2322).
   */
  readonly stopped?: boolean
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const record = isRecord(snapshot.goals.get(room))
  const mount = useMount()
  const isNoticeHost = mount?.area === 'main' && mainNoticeHost(snapshot.workbench, snapshot.windowWidth) === mount.id
  // Whether this room's own strip is the one the layout has chosen to carry
  // the desk-wide messages — never a second, competing answer of its own.
  const textarea = useRef<HTMLTextAreaElement>(null)
  const shell = useRef<HTMLDivElement>(null)
  const [localDraft, setLocalDraft] = useState<RoomComposerDraft>(EMPTY_ROOM_DRAFT)
  const { text: draft, to, names, selection } = draftState?.value ?? localDraft
  const wrappedWithDraft = record && draft.length > 0
  const wrapReasonId = useId()
  const keptSelection = useRef(selection)
  keptSelection.current = selection
  const updateDraft = draftState?.onChange ?? setLocalDraft
  const setDraft = useCallback((next: SetStateAction<string>) => updateDraft((was) => {
    const text = typeof next === 'function' ? next(was.text) : next
    return text === was.text ? was : { ...was, text, ...(was.selection ? { selection: clampSelection(was.selection, text.length) } : {}) }
  }), [updateDraft])
  // The room keeps the insertion point with its words through Chat, Split and
  // source-session visits. Restoring a new textarea must not take focus back.
  useLayoutEffect(() => {
    const node = textarea.current, kept = clampSelection(keptSelection.current, node?.value.length ?? 0)
    if (node && kept) node.setSelectionRange(kept.start, kept.end, kept.direction)
  }, [room])
  const keepSelection = (node: HTMLTextAreaElement): void => {
    const next = { start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection }
    updateDraft(was => {
      const selection = clampSelection(next, was.text.length)!
      return was.selection?.start === selection.start && was.selection.end === selection.end && was.selection.direction === selection.direction
        ? was : { ...was, selection }
    })
  }
  /** The members as last drawn, for the setters below, which outlive a roster. */
  const present = useRef<readonly RoomMember[] | null>(members)
  present.current = members
  const setTo = useCallback((next: SetStateAction<readonly SessionKey[]>) => updateDraft((was) => {
    const to = typeof next === 'function' ? next(was.to) : next
    if (to === was.to) return was
    const names = Object.fromEntries(to.flatMap((key) => {
      const one = present.current?.find((member) => member.key === key)
      const name = one ? one.displayName ?? one.peer.nickname : was.names?.[key]
      return name === undefined ? [] : [[key, name]]
    }))
    return { ...was, to, names }
  }), [updateDraft])
  /** Adding somebody is choosing again, so it takes the place of whoever has left. */
  const include = useCallback((key: SessionKey) => setTo((current) => current.includes(key) ? current
    : [...current.filter((one) => !present.current || present.current.some((member) => member.key === one)), key]), [setTo])
  const [mention, setMention] = useState(() => detectMention(draft))
  const [active, setActive] = useState(0)
  const [stopping, setStopping] = useState(false)
  /** The draft a pick just left, until the next keystroke — see `closeMentionGap`. */
  const gap = useRef<string | null>(null)

  const roster = useMemo(() => members ?? [], [members])
  const known = members !== null

  /* The host is the referee on the limit, but the count has to happen here to
     be of any use — and the install may have moved it, so the room's own
     setting is preferred to the default it was born with. */
  const limit = useMemo(() => {
    const team = snapshot.plugins.find((one) => one.identity.id === 'team')
    const configured = team?.config?.['messageChars']
    /* The host's own bounds, to the number: it ignores a setting outside
       [200, 200000] and keeps its default. Reading the raw setting here would
       let the box refuse at 50 characters what the host would have taken. */
    return typeof configured === 'number' && configured >= 200 && configured <= 200_000
      ? Math.floor(configured)
      : TEAM_MESSAGE_CHARS
  }, [snapshot.plugins])

  /* A member can leave while a message to it is being written, or while its
     words wait in a box nobody has open. It stays in the audience, by name:
     dropping it left the message addressed to nobody, which means everybody.
     The words wait until the person has chosen again, or that member is back. */
  const chosen = useMemo(
    () => to.flatMap((key) => roster.find((one) => one.key === key) ?? []),
    [to, roster],
  )
  const missing = useMemo(
    () => to.filter((key) => !roster.some((one) => one.key === key)).map((key) => ({ key, name: names?.[key] ?? 'One member' })),
    [to, roster, names],
  )
  const gone = known ? missing : NOBODY
  const broadcast = to.length === 0
  /** Who the message actually reaches: the chosen, or everybody. */
  const defaults = defaultAudience === undefined ? roster : defaultAudience.flatMap((key) => {
    const member = roster.find((one) => one.key === key)
    return member ? [member] : []
  })
  const recipients = broadcast ? defaults : chosen
  const allTiles = defaults.length === 2 && recipients.length === 2 && defaults.every(one => recipients.some(recipient => recipient.key === one.key))
  const tileAudience = broadcast || (allTiles && missing.length === 0) ? defaults.length === 2 ? 'Both' : 'All'
    : [...missing.map(one => one.name), ...chosen.map(one => tileLabels?.get(one.key) ?? one.displayName ?? one.peer.nickname)].join(', ')
  const tilePrompt = tileLabels && defaults.length >= 2 ? `Message ${defaults.length === 2 ? 'both' : 'all'}, or ${defaults.slice(0, 2).map(one => `@${tileLabels.get(one.key) ?? one.displayName ?? one.peer.nickname}`).join(' / ')}` : null
  const queued = recipients.filter((one) => one.busy)
  /* Members that cannot reach the plugin tools. They still *receive* this —
     the user's post is an ordinary turn, and `Team.post` consults no
     capability — so the warning is about what they cannot do with it, not
     about delivery. Saying "cannot take messages" here was wrong, and wrong
     in the direction that stops a person sending something that would have
     worked. */
  const boardless = recipients.filter((one) => !one.canUseBoard)
  /* Members of the room whose conversation the desk does not have open. The
     message reaches them — sending reopens the conversation, which costs
     nothing and replays what the agent already stored — but that is a thing
     worth saying before the press rather than discovering afterwards, because
     it is the difference between "this goes to two agents already reading"
     and "this wakes two agents up". */
  const away = recipients.filter((one) => !one.peer.here)
  /** Whether the whole message is held, rather than one copy of it. */
  const waits = queued.length > 0 && queued.length === recipients.length
  const over = draft.length > limit
  const empty = known && defaults.length === 0 && chosen.length === 0
  /** Said in the resting line's own words: a line over the box would push the pages over it for a second. */
  const loading = !known && defaultAudience !== undefined
  // Words for somebody the roster has not answered for yet, or who has left, wait: they are not for everybody.
  const canSend = !record && draft.trim().length > 0 && !over && !empty && gone.length === 0 && (known || (defaultAudience === undefined && broadcast))

  const channel = snapshot.teams.get(room)?.channel ?? []
  const lastPost = [...channel].reverse().find((one): one is TeamMessage => one.kind === 'message' && one.from.kind === 'user')
  const outcomes = defaultAudience && lastPost ? channel.filter((one): one is TeamMessage =>
    one.kind === 'message' && one.from.kind === 'user' &&
    (lastPost.batch ? one.batch?.id === lastPost.batch.id : one.at === lastPost.at && one.text === lastPost.text),
  ) : []

  /* Who has it, said once it is sent. It goes by itself a few seconds after all have it; what waits stays while it
     waits, and a refusal stays. */
  const delivered = outcomes.length > 0 && outcomes.every(one => teamDeliveryStatus(one) === 'delivered'), receiptOf = lastPost?.id ?? null
  const [read, setRead] = useState<string | null>(null)
  /** One that was seen to wait. */
  const waited = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!receiptOf || read === receiptOf) return
    if (!delivered) { waited.current = receiptOf; return }
    // The board's messages came after the box: this one was delivered long before anybody looked.
    if (waited.current !== receiptOf && Date.now() - lastPost!.at > RECEIPT_MS) { setRead(receiptOf); return }
    const timer = setTimeout(() => setRead(receiptOf), RECEIPT_MS)
    return () => clearTimeout(timer)
  }, [delivered, receiptOf, read])
  const receipt = outcomes.length > 0 && !(delivered && read === receiptOf) ? (() => {
    const who = (one: TeamMessage): string => {
      const member = one.to ? roster.find((member) => member.key === sessionKey(one.to!.runtime, one.to!.sessionId as SessionId)) : null
      return member?.displayName ?? member?.peer.nickname ?? one.to?.nickname ?? one.to?.title ?? 'everyone'
    }
    const with_ = (state: ReturnType<typeof teamDeliveryStatus>) => outcomes.filter(one => !one.reason && teamDeliveryStatus(one) === state).map(who)
    const has = with_('delivered'), waits = with_('queued'), refused = outcomes.filter(one => one.reason || !['delivered', 'queued'].includes(teamDeliveryStatus(one)))
    return {
      refused: refused.length > 0,
      words: [has.length && `Delivered to ${has.join(', ')}`, waits.length && `waits for ${waits.join(', ')}`,
        ...refused.map(one => `${who(one)}: ${teamDeliveryStatus(one)}${one.reason ? ` — ${one.reason}` : ''}`)].filter(Boolean).join(' · ').replace(/^w/, 'W'),
    }
  })() : null

  const stop = (): void => {
    setStopping(true)
    void Promise.allSettled(queued.map((one) => store.interrupt(one.key))).then((results) => {
      const failed = queued.filter((_one, index) => {
        const result = results[index]
        return result?.status === 'rejected' || (result?.status === 'fulfilled' && result.value === false)
      })
      onTrouble(failed.length ? `Could not stop ${failed.map((one) => one.displayName ?? one.peer.nickname).join(', ')}. Try again.` : null)
      setStopping(false)
    })
  }

  /* Nothing written and somebody at work: the coin stops them, as in a chat of its own. */
  const stops = defaultAudience !== undefined && queued.length > 0, stopsHere = stops && draft.length === 0
  const stopPress = useStopPress(stopsHere, stop)
  const { resting, sent, shell: rest } = useComposerRest({
    may: !record && !empty, chat: room, shell,
    holds: draft.length > 0 || mention !== null || gone.length > 0,
  })
  const prompt = useComposerPrompt(textarea, record ? (wrappedWithDraft ? '' : RECORD_REASON) : loading && resting ? LOADING_SEATS : tilePrompt ?? (defaultAudience ? 'Describe a task — @ to address someone' : 'Message the Team — @ to address someone'), resting)

  const items: TriggerItem[] = useMemo(() => {
    if (!mention) return []
    const needle = mention.query.toLowerCase()
    return roster
      .filter(one => !tileLabels || tileLabels.has(one.key))
      .filter((one) =>
        tileLabels && [...tileLabels.values()].some(label => label.toLowerCase() === needle)
          ? tileLabels.get(one.key)?.toLowerCase() === needle
          : [tileLabels?.get(one.key), one.displayName, one.peer.nickname, one.peer.agent, one.peer.model, one.title]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .includes(needle),
      )
      .slice(0, 8)
      .map((one) => ({
        id: one.key,
        name: one.displayName ?? one.peer.nickname,
        ...(one.unavailable ? { hint: one.unavailable, disabled: one.unavailable } : one.displayName && one.displayName !== one.peer.nickname ? { hint: one.peer.nickname } : one.title ?? one.peer.model ? { hint: one.title ?? one.peer.model ?? '' } : {}),
        ...(one.brand ? { mark: <BrandMark brand={one.brand} size={13} /> } : { mark: <AgentIcon size={13} /> }),
        ...(!one.canUseBoard
          ? { badge: 'no tools', badgeTone: 'warn' as const }
          : one.busy
            ? { badge: 'working', badgeTone: 'live' as const }
            : one.peer.here
              ? {}
              : { badge: 'not open', badgeTone: 'muted' as const }),
        ...(to.includes(one.key) ? { selected: true } : {}),
      }))
  }, [mention, roster, to, tileLabels])

  useEffect(() => {
    setActive(0)
  }, [mention?.query, items.length])

  const address = useCallback((key: SessionKey): void => {
    include(key)
    setDraft((current) => {
      const left = stripMention(current)
      /* The space this pick just left, so the next keystroke can close it if
         it turns out to be punctuation — `Hey @Claude` then `,` is `Hey,`
         rather than `Hey ,`. Held for exactly one change. */
      gap.current = left
      return left
    })
    setMention(null)
    textarea.current?.focus()
    // Only draft setters and the textarea ref are captured, never a roster.
  }, [include, setDraft])

  /* Published after `address` is defined, so the handle is the same act the
     menu performs rather than a second implementation of it. */
  useImperativeHandle(ref, () => ({ address, focus: () => textarea.current?.focus() }), [address])

  const change = (value: string): void => {
    const closed = gap.current === null ? value : closeMentionGap(gap.current, value)
    gap.current = null
    setDraft(closed)
    setMention(detectMention(closed))
  }

  /**
   * The three routes a message can take out of this box, as one function.
   *
   * Nobody addressed is a broadcast the *host* resolves — its roster at send
   * time is one fewer thing this renderer can be wrong about between a fetch
   * and a keystroke. One member is a post. Two or more is a hand-out with no
   * variables: one action, one board write, one row in the channel naming
   * everyone it reached, where a loop of posts would be N of each.
   */
  const deliver = (text: string): Promise<{ readonly refused: number } | void> => {
    if (broadcast && defaultAudience === undefined) return store.teamPost(room, text)
    if (recipients.length === 1) {
      return store.teamPost(room, text, {
        runtime: recipients[0]!.peer.runtime,
        sessionId: recipients[0]!.peer.sessionId as SessionId,
      })
    }
    return store
      .teamHandout(
        room,
        text,
        recipients.map((one) => ({
          runtime: one.peer.runtime,
          sessionId: one.peer.sessionId as SessionId,
        })),
      )
      .then((tally) => {
        if (tally.refused > 0) {
          onTrouble(`${tally.refused} of ${recipients.length} did not take it. The row in the channel says why.`)
        }
        return tally
      })
  }

  const post = (): void => {
    const text = draft.trim()
    if (!canSend || !text) return
    /* What goes back in the box if the host will not take it — the words as
       they were typed, not the trimmed copy that was sent. */
    const words = draft
    const going = deliver(text)
    /* Cleared before the wait rather than after it, which is the
       conversation's own pattern and is what makes a second press harmless: a
       box that empties only on success takes the same words twice while the
       first send is in the air, and for a hand-out that is N more messages.
       The audience is deliberately *not* cleared — a room conversation is a
       run of lines to the same people far more often than it is one line to
       one of them, and re-picking for every line is the tax that made the
       `<select>` feel like a form. */
    setDraft('')
    setMention(null)
    sent()
    textarea.current?.focus({ preventScroll: true })
    void going
      .then((result) => {
        // Never clear the sentence this very send just wrote.
        if (!(result && result.refused > 0)) onTrouble(null)
        onPosted()
      })
      /* The words go back in the box. A post that failed and left the field
         empty is a message the person has to write twice, and they will not
         know it failed until they look. */
      .catch(() => {
        setDraft((current) => (current.trim().length > 0 ? current : words))
        onTrouble('The host did not take that. Your words are still here.')
      })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    /* While the menu is open the keyboard belongs to it — including the Enter
       that matches nothing.
       
       That last part was a defect. `items.length > 0` guarded this whole
       block, so typing `@nobdy`, seeing "Nobody here by that name" and
       pressing Enter fell through to `post()` and broadcast a half-written
       line, `@nobdy` and all, to every member of the room. A menu on screen
       has to be what Enter answers; here it answers by going away. */
    if (mention) {
      if (event.key === 'ArrowDown' && items.length > 0) {
        event.preventDefault()
        setActive((value) => cycle(value, 1, items.length))
        return
      }
      if (event.key === 'ArrowUp' && items.length > 0) {
        event.preventDefault()
        setActive((value) => cycle(value, -1, items.length))
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMention(null)
        return
      }
      /* `isComposing` on the pick as well as on the send. Enter ends an IME
         composition — it is how a person typing Japanese or Chinese commits
         the candidate they are looking at — and taking that keystroke as a
         pick addressed whichever member happened to be highlighted and ate
         the half-typed word with it. */
      if ((event.key === 'Enter' && !event.nativeEvent.isComposing) || event.key === 'Tab') {
        event.preventDefault()
        const item = items[active]
        if (item && !item.disabled) address(item.id as SessionKey)
        else setMention(null)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      post()
    }
  }

  /* One line under the text, and only when there is news. The order is the
     order a person would want it: what will not arrive at all, then what will
     arrive late. */
  /**
   * The one line under the text, and only when there is news.
   *
   * A list read in order rather than a ladder of ternaries, because the order
   * *is* the design and a reader should be able to see it: what will not be
   * taken at all, then who is not here, then what will arrive but cannot act
   * on it, then what will arrive late. The first true one wins; everything
   * else that is also true is a second sentence nobody asked for. Board-only
   * has no line here: the chip in the box and the switch in Send to say it.
   */
  const notices: readonly (false | { readonly tone: 'warn' | 'muted'; readonly text: ReactNode; readonly queue?: boolean })[] = [
    loading && !resting && {
      tone: 'muted',
      text: LOADING_SEATS,
    },
    over && {
      tone: 'warn',
      text: `${draft.length.toLocaleString()} characters — the Team's limit is ${limit.toLocaleString()}. Put long material on the board as a context package.`,
    },
    empty && {
      tone: 'muted',
      text: stopped ? 'Every Seat in this Team has stopped. Add one from Seats in Details.' : 'No agents in this Team yet. Add one from Seats in Details.',
    },
    gone.length > 0 && {
      tone: 'warn',
      text: `${gone.map((one) => one.name).join(', ')} ${gone.length === 1 ? 'has' : 'have'} left this Team. Choose who this message is for.`,
    },
    recipients.some((one) => one.unavailable) && {
      tone: 'warn',
      text: recipients.filter((one) => one.unavailable).map((one) => `${one.displayName ?? one.peer.nickname}: ${one.unavailable}`).join(' '),
    },
    boardless.length > 0 && {
      tone: 'warn',
      text: <>{nameList(boardless)} will read this, but cannot claim work — the board's tools are not reachable from {boardless.length === 1 ? 'it' : 'them'}.</>,
    },
    /* Below the two above, which are about the message not landing as
       written, and above the queueing note, which is about *when* it
       lands. This one is about what sending does besides send. */
    away.length > 0 && {
      tone: 'muted',
      text:
        away.length === recipients.length
          ? <>{nameList(away)} {away.length === 1 ? 'is' : 'are'} not open — sending opens {away.length === 1 ? 'that conversation' : 'those conversations'} and delivers.</>
          : <>{nameList(away)} {away.length === 1 ? 'is' : 'are'} not open; sending opens {away.length === 1 ? 'it' : 'them'} too.</>,
    },
    /* Whether the *message* waits or only one copy of it does. A broadcast
       to five where one is mid-turn goes to four of them now, and "this
       waits for the turn to end" over that is a sentence the channel
       contradicts a second later. */
    !tileLabels && queued.length > 0 && {
      tone: 'muted', queue: true,
      text: queued.length === recipients.length
        ? `${queued.length} ${queued.length === 1 ? 'agent' : 'agents'} working · Sends after their ${queued.length === 1 ? 'turn' : 'turns'}`
        : `${queued.length} ${queued.length === 1 ? 'agent' : 'agents'} working · Their ${queued.length === 1 ? 'copy sends' : 'copies send'} after the ${queued.length === 1 ? 'turn' : 'turns'}. The rest send now.`,
    },
  ]
  const notice = notices.find((one) => one !== false && !(resting && one.queue)) || null
  const facts = (to.length > 0 || !messaging) && <ComposerFacts title="Who it goes to">
    {to.length > 0 && <Text role="muted" ink="muted">{`To ${audienceLabel(chosen.map(one => tileLabels?.get(one.key) ?? one.displayName ?? one.peer.nickname))}`}</Text>}
    {!messaging && <Text role="muted" ink="muted">Board-only</Text>}
  </ComposerFacts>

  return (
    <>
    {/* Over tiles the line crosses whatever a browser shows, so it brings its
        own ground; over the transcript it reads as one more line of it. */}
    {/* In the air over the resting box, so it comes and goes and no line moves for it. */}
    {!record && tileLabels && resting && receipt && !receipt.refused && <ComposerStrip data-slot="room-composer-outcomes" role="status" floating name={receipt.words} />}
    {!record && tileLabels && <ComposerNoticeStack>
      {receipt?.refused && <ComposerStrip data-slot="room-composer-outcomes" role="status" whole name={receipt.words} />}
      {notice && !suspended && <ComposerStrip data-slot="room-composer-notice" whole mark={notice.tone === 'warn' ? <Dot tone="warning" aria-hidden /> : undefined} name={notice.text} />}
    </ComposerNoticeStack>}
    {!record && !tileLabels && <ComposerTail variant="plain">
    {typeof statusLine === 'function' ? statusLine(notice?.queue === true) : statusLine}
    {/* What sending will do, said over the box rather than inside it, as one
        more line of the room's tail: the transcript's live line, settled —
        the same box, size and ink as who is working above it — so the tail
        speaks in one voice and the box holds only the words and the ways to
        send them. It changes only when the audience does. */}
    {/* Hidden with the box while an approval holds the slot: what sending
        would do is moot until there is a box to send from. */}
    {notice && !suspended && (notice.queue ? <div data-slot="room-composer-notice" aria-live="polite" aria-atomic="true"><TurnWorkLive settled><Text role="prose" ink="secondary" truncate title={typeof notice.text === 'string' ? notice.text : undefined}>{notice.text}</Text></TurnWorkLive></div> :
      <TurnWorkLive settled data-slot="room-composer-notice">
        {/* One paragraph either way: names and sentence as one run of text.
            Loose, the sentence was its own flex item beside the name chips and
            shrank to one word per line (#1561). */}
        {notice.tone === 'warn' ? <Text role="prose" tone="warning">{notice.text}</Text> : <span>{notice.text}</span>}
      </TurnWorkLive>
    )}
    </ComposerTail>}
    {wrappedWithDraft && !suspended && (
      <ComposerTail variant="plain">
        <TurnWorkLive id={wrapReasonId} settled>{RECORD_REASON}</TurnWorkLive>
      </ComposerTail>
    )}
    {/* The box and what is stacked over it are hidden under an approval's card,
        on a plain wrapper: `ComposerShell` is `display: flex`, which beats the
        `hidden` attribute, so hiding the shell itself left the textarea on
        screen. */}
    <div hidden={suspended}>
    {/* A dropped link, whatever the person moved to the strip, and — same as
        a conversation's own composer — what stops a turn here and what an
        Agent in this room is waiting on someone to decide, over the room's
        box as over a conversation's. */}
    <ComposerNoticeStack>
      <NoticeStripOutlet host={isNoticeHost} area="main" hostId={`room-composer:${mount?.id ?? 'unmounted'}`} />
      <ComposerNotices />
    </ComposerNoticeStack>
    <ComposerShell {...rest} facts={facts} carries={`${to.length} ${messaging}`} className="relative">
      {mention && (
        <TriggerMenu
          anchor={defaultAudience ? shell : undefined}
          onDismiss={() => setMention(null)}
          title="Address"
          items={items}
          activeIndex={active}
          onHover={setActive}
          onPick={(item) => { if (!item.disabled) address(item.id as SessionKey) }}
          emptyLabel="Nobody here by that name"
        />
      )}

      {(to.length > 0 || !messaging) && (
        <ComposerChips>
          {/* The only one it was for has no cross: without that name it would be for everybody. */}
          {missing.map((one) => (
            <ComposerChip key={one.key} removeLabel={`Remove ${one.name}`}
              onRemove={known && to.length > 1 ? () => setTo((current) => current.filter((key) => key !== one.key)) : undefined}>
              {known ? `${one.name} · left` : one.name}
            </ComposerChip>
          ))}
          {chosen.map((one) => (
            <ComposerChip
              key={one.key}
              tone="brand"
              /* No tooltip of its own. The card is on the mark and the name
                 inside this chip, so a `title` here stacked a second box on
                 the same rest — and what it said is already said elsewhere,
                 twice over. A recipient mid-turn, and one whose harness cannot
                 reach the board's tools, are both sentences the line under the
                 text carries for the audience as a whole; both facts are bands
                 on the card itself, the Running band's state and the refusal
                 caution. And "goes to this one alone" is what a chip *is* —
                 the anchor beside them names the audience, and the menu that
                 builds it says nobody else is woken. */
              onRemove={() => setTo((current) => current.filter((key) => key !== one.key))}
            >
              {/* The mark and the name together, as one trigger — the rule
                  every agent the room draws keeps, the rail's rows included:
                  the card answers to the whole of who this is. The ✕ stays
                  outside it, because a card that opened over the button that
                  removes the chip would be a card in the way of the one verb
                  the chip already has. */}
              {(card ?? ((_key, node) => node))(
                one.key,
                <span className="inline-flex items-center gap-1" title={one.peer.nickname}>
                  {one.brand ? <BrandMark brand={one.brand} size={11} /> : <AgentIcon size={11} />}
                  {one.displayName ?? one.peer.nickname}
                </span>,
              )}
            </ComposerChip>
          ))}
          {!messaging && <HoldingMessagesChip />}
        </ComposerChips>
      )}

      <ComposerText
        ref={textarea}
        value={draft}
        disabled={record}
        aria-label={wrappedWithDraft ? 'Team message' : undefined}
        aria-describedby={wrappedWithDraft ? wrapReasonId : undefined}
        placeholder={prompt || undefined}
        onChange={(event) => change(event.target.value)}
        onSelect={event => keepSelection(event.currentTarget)}
        onBlur={event => keepSelection(event.currentTarget)}
        onKeyDown={onKeyDown}
      />

      <ComposerTools>
        <Popover
          drop="up"
          align="left"
          aria-label="Send to"
          /* The stable control name keeps the audience visible; the title
             describes exactly who receives the message. */
          title={
            gone.length > 0 ? 'Choose who this message is for'
              : broadcast
              ? defaultAudience ? 'This message reaches everyone on the grid' : 'This message reaches everyone in the Team'
              : `This message reaches ${chosen.map(one => one.peer.nickname).join(', ')}`
          }
          label={
            <>
              {to.length === 1 && chosen[0]?.brand ? (
                <BrandMark brand={chosen[0].brand} size={13} />
              ) : (
                <TeamIcon size={13} />
              )}
              <span>{tileLabels ? `To: ${tileAudience}` : audienceLabel([...missing.map(one => one.name), ...chosen.map(one => one.displayName ?? one.peer.nickname)])}</span>
            </>
          }
         icons="none">
          {(close) => (
            <Menu close={close}>
              {tileLabels ? <>
                <MenuItem label={defaults.length === 2 ? 'Both' : 'All'} selected={broadcast || (allTiles && missing.length === 0)} onSelect={() => setTo([])} />
                {defaults.map(one => <MenuItem key={one.key} label={tileLabels.get(one.key) ?? one.displayName ?? one.peer.nickname}
                  title={one.peer.nickname} disabled={one.unavailable} selected={to.length === 1 && to[0] === one.key}
                  onSelect={() => { setTo([one.key]); setMention(null) }} />)}
              </> : <>
              <MenuItem
                icon={<TeamIcon />}
                label={defaultAudience ? 'Everyone on the grid' : 'Everyone in the Team'}
                selected={broadcast}
                onSelect={() => setTo([])}
              />
              <MenuSeparator />
              <MenuLabel><span title="Each one gets the message; nobody else is woken.">Address only</span></MenuLabel>
              {roster.map((one) => (
                <MenuToggle
                  key={one.key}
                  icon={one.brand ? <BrandMark brand={one.brand} size={14} /> : <AgentIcon size={14} />}
                  label={one.displayName ?? one.peer.nickname}
                  /* Who this is on the line under the name; what is true of it
                     right now at the end of the row. Two facts, two places —
                     joined by a middle dot they truncate each other, and the
                     half that survives is whichever happened to be shorter. */
                  disabled={Boolean(one.unavailable)}
                  title={one.unavailable ?? one.peer.nickname}
                  value={
                    one.unavailable ? <IssueMark message={one.unavailable} /> : !one.canUseBoard ? (
                      <Text role="meta" tone="warning">no tools</Text>
                    ) : one.busy ? (
                      'working'
                    ) : undefined
                  }
                  checked={to.includes(one.key)}
                  onChange={(next) => next ? include(one.key) : setTo((current) => current.filter((key) => key !== one.key))}
                />
              ))}
              {roster.length === 0 && (
                /* Not yet answered is not the same fact as nobody here, and
                   only one of the two is a claim this surface may make. */
                <MenuNote>
                  {!known ? 'Loading the Team’s members…' : stopped ? 'Every Seat in this Team has stopped.' : 'No agents in this Team yet.'}
                </MenuNote>
              )}
              </>}
              <MenuSeparator />
              <MenuToggle icon={tileLabels ? undefined : null} label="Board-only" title="Agents cannot message each other; claims and signals continue." checked={!messaging} disabled={record ? RECORD_REASON : messagingReason}
                onChange={() => { void onMessaging(); close() }} />
            </Menu>
          )}
        </Popover>

        {defaultAudience && <RoomComposerOptions members={recipients} place="start" />}
        <ComposerGap />
        {defaultAudience && <RoomComposerOptions members={recipients} place="end" />}

        {tileLabels && stops && <Text role="meta" truncate>Waits for their turns</Text>}
        {stops && !stopsHere && <Button
          type="button" variant="ghost" size="icon-sm"
          aria-label="Stop addressed agents" title="Stop the addressed agents that are working"
          disabled={stopping} onClick={stop}
        ><StopIcon /></Button>}

        {/* The count appears a thousand short of the ceiling and not before:
            a number on every message is a number nobody reads. */}
        {draft.length > limit - 1000 && (
          <Text role="meta" numeric {...(over ? { tone: 'warning' as const } : {})}>
            {draft.length.toLocaleString()} / {limit.toLocaleString()}
          </Text>
        )}

        {/* `later` is a claim about the whole message, so it is spent only when
            the whole message waits. A broadcast that reaches four of five now
            is a send, and the line above says which copy is held. */}
        {stopsHere ? <ComposerSend
          aria-label="Stop addressed agents" title="Stop the addressed agents that are working" disabled={stopping}
          {...stopPress}
        ><StopIcon size={12} /></ComposerSend> : <ComposerSend
          aria-label={waits && canSend ? 'Send when the turn ends' : 'Send'}
          data-when={!canSend ? 'nothing' : waits ? 'later' : 'now'}
          {...(canSend && waits
            ? { title: 'Held by the host until the turn it is waiting on ends.' }
            : {})}
          disabled={!canSend}
          onClick={post}
        >
          <SendIcon />
        </ComposerSend>}
      </ComposerTools>
    </ComposerShell>
    </div>
    </>
  )
}

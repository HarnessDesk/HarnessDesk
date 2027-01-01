import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import { isDueQueued, QUEUE_DELIVERING, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { wrapContext } from '../lib/context-envelope'
import { describeQueued, queuedLabel, sendAtLabel, type QueueEdit } from '../lib/queue'
import { fullWhen } from '../lib/when'
import {
  Button,
  ComposerChip,
  ComposerStrip,
  RefusedAction,
  SortableAnnouncer,
  SortableHandle,
  Spinner,
  Text,
  Textarea,
  sortableItemClass,
  useSortable,
} from '../design'
import { AlertIcon, CrossIcon, PencilIcon, QueueIcon } from './Icons'
import styles from './WaitingMessages.module.css'

/**
 * Draws again once a minute while a row is timed: "Sends at 2:00 AM",
 * "tomorrow" and the header's "scheduled" are read from the clock, and no
 * queue event arrives as midnight or a message's time passes.
 */
const useMinuteTick = (timed: boolean): void => {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!timed) return
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [timed])
}

/** Every edit begun in this window has a number of its own. */
let attempts = 0

interface WaitingMessagesProps<Owner extends string> {
  readonly queue: SessionQueue | null
  /** Whose messages these are: an edit begun for one conversation is never saved to the next. */
  readonly owner: Owner | null
  /** The edits begun and not saved, one for each owner. */
  readonly edits: Map<string, QueueEdit>
  /** What they wait for, closing "sent when …". */
  readonly until: string
  readonly sendNow: { readonly title: string; readonly disabled: boolean }
  onEdit(id: string, input: readonly UserContent[], owner: Owner | null): Promise<unknown>
  onMove(id: string, to: number): void
  /** `dismiss`: nothing due is waiting, only a warning about one that went. */
  onDiscard(dismiss: boolean): void
  onSendNow(id: string, rev: number): void
  onRemove(id: string, rev: number): void
  /** An edit that could not be saved: the words, and why. */
  onUnsaved(owner: Owner, edit: { readonly id: string; readonly text: string; readonly input: readonly UserContent[]; readonly detail: string }): void
  /** Lets held messages go, where nothing else on the page does. */
  readonly onContinue?: () => void
}

/** The list itself, for whoever keeps one: a conversation here, the Lead on its page. */
export const WaitingMessages = <Owner extends string>({ queue, owner: key, edits, until, sendNow, onEdit, onMove, onDiscard, onSendNow, onRemove, onUnsaved, onContinue }: WaitingMessagesProps<Owner>) => {
  const messages = queue?.messages ?? []
  useMinuteTick(messages.some((message) => message.sendAt !== undefined))
  /** What is being changed here, kept by whoever keeps the messages: it is there again after another chat or another page. */
  const editing = key === null ? null : edits.get(key) ?? null
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const keep = useCallback((owner: Owner, edit: QueueEdit | null) => {
    if (edit) edits.set(owner, edit)
    else edits.delete(owner)
    redraw()
  }, [edits])
  const saving = editing?.saving === true
  /** The edit begun by a press here: only that one takes the keyboard. */
  const begun = useRef(0)
  /** Whose list the person opened: another conversation's rests. */
  const [openedFor, setOpenedFor] = useState<Owner | null>(null)
  const opened = openedFor !== null && openedFor === key
  const previouslyEditing = useRef<{ readonly id: string; readonly owner: Owner } | null>(null)

  const unsaved = useRef(onUnsaved)
  unsaved.current = onUnsaved
  const recoverEdit = useCallback((owner: Owner, { id, text, input, attempt }: QueueEdit, detail: string) => {
    // Handed back once, whoever finds first that it cannot be saved.
    if (edits.get(owner)?.attempt !== attempt) return
    keep(owner, null)
    const editedInput = withEditedText(input, text)
    unsaved.current(owner, { id, text: describeQueued(editedInput).text, input: editedInput, detail })
  }, [edits, keep])

  useLayoutEffect(() => {
    if (!editing || key === null) return
    const current = messages.find((message) => message.id === editing.id)
    if (current && JSON.stringify(current.input) !== JSON.stringify(editing.input) && !saving) {
      recoverEdit(key, editing, 'The queued message changed in another window. Your edit was not saved.')
      return
    }
    // A queue update does not say why a row left. Preserve its unsaved
    // revision on delivery, Discard all, or removal.
    if (!current) recoverEdit(key, editing, 'Your edit wasn’t saved because its message is no longer waiting.')
  }, [editing, key, messages, recoverEdit, saving])

  useLayoutEffect(() => {
    const previous = previouslyEditing.current
    previouslyEditing.current = editing && key !== null ? { id: editing.id, owner: key } : null
    // It was begun in an open list, and the list is open again after it.
    if (editing) setOpenedFor(key)
    if (previous && !editing && previous.owner === key) {
      const row = [...document.querySelectorAll<HTMLElement>('[data-queue-id]')]
        .find((element) => element.dataset.queueId === previous.id)
      row?.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')?.focus()
    }
  }, [editing, key])

  const saveEdit = async (): Promise<void> => {
    if (!editing || key === null || saving) return
    keep(key, { ...editing, saving: true })
    try {
      await onEdit(editing.id, withEditedText(editing.input, editing.text), key)
      if (edits.get(key)?.attempt === editing.attempt) keep(key, null)
    } catch (error) {
      recoverEdit(key, editing, `Could not save the queued edit: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Arranging the line: a drag from the handle, or ⌥↑ / ⌥↓ from anywhere in
   * the row (`useSortable`).
   *
   * The order still belongs to the host — every move is `moveQueued` — so two
   * windows on one conversation cannot disagree about what happens next.
   * Nothing is reordered locally; the rows redraw when the queue event comes
   * back, and the move is announced when it lands.
   */
  const sortable = useSortable({
    ids: messages.map((message) => message.id),
    onMove,
    name: (id) => {
      const message = messages.find((entry) => entry.id === id)
      return message ? `“${queuedLabel(message)}”` : 'the message'
    },
    movable: (id) => messages.find((entry) => entry.id === id)?.state === 'queued',
  })

  if (!queue || (queue.messages.length === 0 && !queue.unconfirmedSend)) return null
  // The whole queue waits for the person, or only the replies that carry a hold of their own.
  const stopped = queue.status === 'paused' && !queue.byReplies
  const holds = queue.messages.filter((message) => message.held), held = holds[0]?.held
  const paused = queue.status === 'paused' || holds.length > 0
  const count = queue.messages.length
  const waiting = `${count} message${count === 1 ? '' : 's'} waiting`
  const now = Date.now()
  // Every one of them timed for later: none of them waits on this turn.
  const scheduled = queue.messages.every((message) => !isDueQueued(message, now))
  const dismissUnconfirmed = queue.unconfirmedSend === true && scheduled
  // Why no row can go now. Shown by the button itself: a disabled one takes no pointer, so a title says nothing.
  const sendNowRefusal = sendNow.disabled ? sendNow.title : queue.delivering ? QUEUE_DELIVERING : undefined

  // A delivery nobody can vouch for is a warning, and a warning is read whole. An edit keeps its row.
  const open = opened || editing !== null || queue.unconfirmedSend === true
  // Held, they wait for the person: why is what they need, so it is said in full and not the words they wrote.
  // The line speaks of the one it lets go: what a hold keeps, or else what is next to go.
  const first = stopped ? queue.messages.find((message) => isDueQueued(message, now)) ?? queue.messages[0] : holds[0] ?? queue.messages[0]
  const why = paused ? (stopped ? queue.reason : null) ?? held ?? queue.reason ?? null : null
  const kept = stopped ? count : holds.length
  const sentence = queue.unconfirmedSend ? (count === 0 ? 'Queued message unconfirmed' : `Queued message unconfirmed. ${waiting}.`)
    : paused ? `${queue.reason ?? held ?? 'The turn did not finish.'} ${waiting}.`
      : scheduled ? `${count} message${count === 1 ? '' : 's'} scheduled` : `${waiting} — sent when ${until}`
  const list = count > 0 && <ol aria-label="Waiting messages" className="flex flex-col gap-0.5">
        {queue.messages.map((message, index) => (
          <li
            key={message.id}
            data-slot="sortable-row"
            data-queue-id={message.id}
            {...(message.state === 'sending' ? { 'data-sending': '' } : {})}
            {...sortable.row(message.id, index)}
            className={`${sortableItemClass()} flex items-center gap-2`}
          >
            <SortableHandle {...sortable.handle(message.id)} />
            <Text role="meta" className={styles.position} aria-hidden>
              {message.state === 'sending' ? <Spinner size="sm" tone="brand" /> : index + 1}
            </Text>
            {editing?.id === message.id ? (
              <QueueMessageEditor
                text={editing.text}
                message={message}
                pending={saving}
                focus={editing.attempt === begun.current}
                onText={(text) => { if (key !== null) keep(key, { ...editing, text }) }}
                onSave={() => void saveEdit()}
                onCancel={() => { if (key !== null) keep(key, null) }}
              />
            ) : (
              <>
                <Text role="navigation" ink={message.state === 'sending' ? 'muted' : 'primary'} className={styles.text} title={queuedLabel(message)}>
                  {queuedLabel(message)}
                </Text>
                {!message.fixed && <Carried message={message} />}
              </>
            )}
            <When held={stopped || Boolean(message.held)} reason={message.held ?? queue.reason} state={message.state} sendAt={message.sendAt} now={now} />
            {!message.fixed && message.state === 'queued' && editing?.id !== message.id && (
              <RefusedAction reason={sendNowRefusal}>
                <Button
                  type="button"
                  variant="quiet" size="sm" className={styles.action}
                  title={sendNowRefusal ? undefined : sendNow.title}
                  disabled={Boolean(sendNowRefusal) || Boolean(editing)}
                  onClick={() => onSendNow(message.id, message.rev ?? 0)}
                >
                  Send now
                </Button>
              </RefusedAction>
            )}
            {message.state === 'queued' && editing?.id !== message.id && (
              <span data-slot="sortable-actions" className="flex shrink-0 items-center gap-px">
                {!message.fixed && <Button
                  type="button"
                  variant="muted" size="icon-xs"
                  aria-label="Edit queued message"
                  title={editing ? 'Save or cancel the current edit first' : 'Edit this waiting message in its row'}
                  disabled={Boolean(editing)}
                  onClick={() => {
                    if (key === null) return
                    begun.current = ++attempts
                    keep(key, { id: message.id, text: describeQueued(message.input).text, input: message.input, attempt: attempts })
                  }}
                >
                  <PencilIcon />
                </Button>}
                <Button
                  type="button"
                  variant="muted" size="icon-xs"
                  aria-label="Remove"
                  title="Drop this message"
                  onClick={() => onRemove(message.id, message.rev ?? 0)}
                >
                  <CrossIcon />
                </Button>
              </span>
            )}
          </li>
        ))}
      </ol>

  /*
    One line over the box, as everything that stands there: how many wait and
    the first of them, or why they are held. A press opens the list, with what can be done to each:
    a sortable list, whose actions are the item's to reveal, with the pointer
    or the focus. A row takes no hover ground: pressing it does nothing.
  */
  return (
    <ComposerStrip
      data-queue={paused ? 'paused' : 'waiting'}
      whole={open || why !== null}
      title={open ? queue.unconfirmedSend ? queue.reason ?? undefined : undefined : sentence}
      mark={(open || paused || queue.unconfirmedSend) && <Text role="meta" {...(paused || queue.unconfirmedSend ? { tone: 'warning' as const } : { ink: 'muted' as const })} className="flex">
        {paused || queue.unconfirmedSend ? <AlertIcon size={13} /> : <QueueIcon size={13} />}
      </Text>}
      name={open ? sentence : paused ? `${kept < count ? `${kept} of ${count}` : count} held` : `${count} ${scheduled ? 'scheduled' : 'waiting'}`}
      {...(open ? {} : { words: why ?? queuedLabel(first!) })}
      fold={count > 0 ? { open, show: 'Show messages', hide: 'Hide messages', disabled: editing !== null || queue.unconfirmedSend === true, onToggle: () => setOpenedFor(opened ? null : key) } : undefined}
      rows={<>{list}<SortableAnnouncer message={sortable.announcement} /></>}
    >
      {!open && first && <When held={false} state={first.state} sendAt={first.sendAt} now={now} />}
      {/* Held, it waits for the person, so what lets it go is on the line itself. */}
      {!open && paused && !onContinue && first && !first.fixed && first.state === 'queued' && <RefusedAction reason={sendNowRefusal}><Button variant="quiet" size="xs"
        title={sendNowRefusal ? undefined : `${sendNow.title}: “${queuedLabel(first)}”`} disabled={Boolean(sendNowRefusal)} onClick={() => onSendNow(first.id, first.rev ?? 0)}>Send now</Button></RefusedAction>}
      {onContinue && paused && <Button variant="quiet" size="xs" onClick={onContinue}>Continue</Button>}
      {open && <Button
        data-slot="waiting-messages-discard" variant="quiet" size="xs"
        onClick={() => onDiscard(dismissUnconfirmed)}
        title={dismissUnconfirmed ? 'Dismiss the delivery warning' : 'Throw away everything waiting'}
      >
        {dismissUnconfirmed ? 'Dismiss' : count === 1 ? 'Discard' : 'Discard all'}
      </Button>}
    </ComposerStrip>
  )
}

const QueueMessageEditor = ({
  text,
  message,
  pending,
  focus,
  onText,
  onSave,
  onCancel,
}: {
  text: string
  message: Parameters<typeof queuedLabel>[0]
  pending: boolean
  /** Whether it takes the keyboard. */
  focus: boolean
  onText(text: string): void
  onSave(): void
  onCancel(): void
}) => {
  const view = describeQueued(message.input)
  const empty = text.trim().length === 0 && view.attachments.length === 0 && view.context.length === 0
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <Textarea
        autoFocus={focus}
        aria-label="Edit queued message"
        variant="inline"
        controlSize="compact"
        rows={Math.max(2, Math.min(5, text.split('\n').length))}
        value={text}
        disabled={pending}
        onChange={(event) => onText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          } else if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            if (!empty) onSave()
          }
        }}
      />
      {(view.attachments.length > 0 || view.context.length > 0) && (
        <span role="group" aria-label="Carried with this message" className="flex flex-wrap gap-1">
          {view.attachments.map((attachment, index) => (
            <ComposerChip key={`${attachment.kind}-${attachment.path}-${index}`} title={attachment.path}>
              {attachment.name}
            </ComposerChip>
          ))}
          {view.context.map((block, index) => (
            <ComposerChip key={`${block.label}-${index}`} title={block.text}>
              {block.label}
            </ComposerChip>
          ))}
        </span>
      )}
      <span className="flex items-center justify-end gap-1">
        <Button type="button" variant="quiet" size="sm" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="button" variant="quiet" size="sm" disabled={pending || empty} title={empty ? 'Remove this message instead of saving it empty' : undefined} onClick={onSave}>
          {pending ? 'Saving…' : 'Save'}
        </Button>
      </span>
    </span>
  )
}

/** Keep resolved context and every non-text part while replacing only what was typed. */
const withEditedText = (input: readonly UserContent[], text: string): readonly UserContent[] => {
  const context = describeQueued(input).context
  const prefix = context.map((block) => wrapContext(block.label, block.text)).join('\n\n')
  const replacement = [
    ...(prefix ? [prefix] : []),
    text,
  ].filter((part) => part.length > 0).join('\n\n')
  let inserted = false
  const output: UserContent[] = []
  for (const part of input) {
    if (part.type !== 'text') {
      output.push(part)
    } else if (!inserted) {
      if (replacement.length > 0) output.push({ type: 'text', text: replacement, deskContext: { prefixLength: prefix.length } })
      inserted = true
    }
  }
  return inserted ? output : replacement.length > 0 ? [{ type: 'text', text: replacement }, ...input] : [...input]
}

/**
 * Whether this one will run at all. The position number already says the
 * order, so a moving reply adds nothing beside it; a held one that still
 * counts 1, 2, 3 would read as imminent when it is not moving.
 */
const When = ({
  held,
  reason,
  state,
  sendAt,
  now,
}: {
  held: boolean
  reason?: string | null | undefined
  state: string
  /** A message timed to send later says when, which no position number can. */
  sendAt?: number | undefined
  now: number
}) => {
  if (state === 'sending') return null
  const when = sendAt !== undefined && (!held || sendAt > now) ? sendAtLabel(sendAt, now) : null
  if (held) return <Text role="meta" className={styles.action} title={reason ?? undefined}>{when ? `held · ${when}` : 'held'}</Text>
  return when && <Text role="meta" className={styles.action} title={fullWhen(sendAt!)}>{when}</Text>
}

/** What rides with a queued message beyond its words, counted rather than listed. */
const Carried = ({ message }: { message: Parameters<typeof queuedLabel>[0] }) => {
  const view = describeQueued(message.input)
  const parts: string[] = []
  const images = view.attachments.filter((entry) => entry.kind === 'image').length
  const files = view.attachments.length - images
  if (images > 0) parts.push(`${images} image${images === 1 ? '' : 's'}`)
  if (files > 0) parts.push(`${files} file${files === 1 ? '' : 's'}`)
  if (view.context.length > 0) parts.push(`${view.context.length} context`)
  if (parts.length === 0) return null
  return <Text role="meta">{parts.join(' · ')}</Text>
}

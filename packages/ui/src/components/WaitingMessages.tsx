import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isDueQueued, type SessionQueue, type UserContent } from '@harnessdesk/protocol'

import { wrapContext } from '../lib/context-envelope'
import { describeQueued, queuedLabel, sendAtLabel } from '../lib/queue'
import { fullWhen } from '../lib/when'
import {
  Alert,
  Button,
  ComposerChip,
  SortableAnnouncer,
  SortableHandle,
  Spinner,
  Text,
  Textarea,
  Toolbar,
  ToolbarGap,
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

interface WaitingMessagesProps<Owner extends string> {
  readonly queue: SessionQueue | null
  /** Whose messages these are: an edit begun for one conversation is never saved to the next. */
  readonly owner: Owner | null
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
export const WaitingMessages = <Owner extends string>({ queue, owner: key, until, sendNow, onEdit, onMove, onDiscard, onSendNow, onRemove, onUnsaved, onContinue }: WaitingMessagesProps<Owner>) => {
  const messages = queue?.messages ?? []
  useMinuteTick(messages.some((message) => message.sendAt !== undefined))
  const [editing, setEditing] = useState<{
    readonly id: string
    readonly text: string
    readonly input: readonly UserContent[]
    readonly key: Owner | null
    readonly attemptId: number
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const previouslyEditing = useRef<string | null>(null)
  const nextEditAttempt = useRef(0)
  const recoveredEdits = useRef(new Set<string>())

  const unsaved = useRef(onUnsaved)
  unsaved.current = onUnsaved
  const recoverEdit = useCallback((id: string, attemptId: number, text: string, input: readonly UserContent[], detail: string, originKey: Owner | null) => {
    if (!originKey) return
    const recoveryId = `${originKey}:${attemptId}`
    if (recoveredEdits.current.has(recoveryId)) return
    recoveredEdits.current.add(recoveryId)
    const editedInput = withEditedText(input, text)
    unsaved.current(originKey, { id, text: describeQueued(editedInput).text, input: editedInput, detail })
  }, [])

  useLayoutEffect(() => {
    if (!editing) return
    if (editing.key !== key) {
      setEditing(null)
      return
    }
    const current = messages.find((message) => message.id === editing.id)
    if (current && JSON.stringify(current.input) !== JSON.stringify(editing.input) && !saving) {
      recoverEdit(
        editing.id,
        editing.attemptId,
        editing.text,
        editing.input,
        'The queued message changed in another window. Your edit was not saved.',
        editing.key,
      )
      setEditing(null)
      return
    }
    if (current) return
    // A same-conversation queue update does not say why a row left. Preserve
    // its unsaved revision on delivery, Discard all, or removal; a view switch
    // above is the one case where the original row is still elsewhere.
    recoverEdit(
      editing.id,
      editing.attemptId,
      editing.text,
      editing.input,
      'Your edit wasn’t saved because its message is no longer waiting.',
      editing.key,
    )
    setEditing(null)
  }, [editing, key, messages, recoverEdit, saving])

  useLayoutEffect(() => {
    const previous = previouslyEditing.current
    previouslyEditing.current = editing?.id ?? null
    if (previous && !editing) {
      const row = [...document.querySelectorAll<HTMLElement>('[data-queue-id]')]
        .find((element) => element.dataset.queueId === previous)
      row?.querySelector<HTMLButtonElement>('[aria-label="Edit queued message"]')?.focus()
    }
  }, [editing])

  const cancelEdit = useCallback(() => {
    setEditing(null)
  }, [])

  const saveEdit = useCallback(async (id: string, input: Parameters<typeof describeQueued>[0]) => {
    if (!editing || editing.id !== id || saving) return
    setSaving(true)
    const editedInput = withEditedText(input, editing.text)
    try {
      await onEdit(id, editedInput, editing.key)
      setEditing(null)
    } catch (error) {
      recoverEdit(id, editing.attemptId, editing.text, editing.input,
        `Could not save the queued edit: ${error instanceof Error ? error.message : String(error)}`, editing.key)
      setEditing(null)
    } finally {
      setSaving(false)
    }
  }, [editing, onEdit, recoverEdit, saving])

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
  const held = queue.messages.find((message) => message.held)?.held
  const paused = queue.status === 'paused' || Boolean(held)
  const count = queue.messages.length
  const waiting = `${count} message${count === 1 ? '' : 's'} waiting`
  const now = Date.now()
  // Every one of them timed for later: none of them waits on this turn.
  const scheduled = queue.messages.every((message) => !isDueQueued(message, now))
  const dismissUnconfirmed = queue.unconfirmedSend === true && scheduled

  /*
    The queue is a notice about this conversation, standing where the goal
    does — so it is drawn as one: the soft alert, on the muted ground behind a
    strong hairline, that turns to the warning tone while it is held. Its head
    is a toolbar and its list the sortable list, both set on the alert's own
    inset. A row takes no hover ground: pressing it does nothing, and a row
    that lights up promises that it would (`ListRow`'s rule). Its actions
    are the sortable item's to reveal, with the pointer or the focus.
  */
  return (
    <Alert
      variant="soft"
      tone={paused ? 'warning' : 'neutral'}
      data-queue={paused ? 'paused' : 'waiting'}
      className={`${styles.queue} flex-col items-stretch gap-1.5`}
    >
      <Toolbar className="flex-nowrap">
        <Text role="meta" {...(paused ? { tone: 'warning' as const } : { ink: 'muted' as const })}>
          {paused ? <AlertIcon size={13} /> : <QueueIcon size={13} />}
        </Text>
        <Text role="meta" ink={paused ? 'primary' : 'secondary'} className={queue.unconfirmedSend ? undefined : styles.headerText} title={queue.unconfirmedSend ? queue.reason ?? undefined : undefined}>
          {queue.unconfirmedSend ? (count === 0 ? 'Queued message unconfirmed' : `Queued message unconfirmed. ${waiting}.`)
            : paused ? `${queue.reason ?? held ?? 'The turn did not finish.'} ${waiting}.`
            : scheduled ? `${count} message${count === 1 ? '' : 's'} scheduled`
              : `${waiting} — sent when ${until}`}
        </Text>
        <ToolbarGap />
        {onContinue && paused && <Button variant="quiet" size="sm" className={styles.action} onClick={onContinue}>Continue</Button>}
        <Button
          variant="quiet" size="sm" className={styles.action}
          onClick={() => onDiscard(dismissUnconfirmed)}
          title={dismissUnconfirmed ? 'Dismiss the delivery warning' : 'Throw away everything waiting'}
        >
          {dismissUnconfirmed ? 'Dismiss' : count === 1 ? 'Discard' : 'Discard all'}
        </Button>
      </Toolbar>
      {count > 0 && <ol aria-label="Waiting messages" className="flex flex-col gap-0.5">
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
                onText={(text) => setEditing({ ...editing, text })}
                onSave={() => void saveEdit(message.id, message.input)}
                onCancel={cancelEdit}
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
              <Button
                type="button"
                variant="quiet" size="sm" className={styles.action}
                title={sendNow.title}
                disabled={sendNow.disabled || Boolean(editing) || saving}
                onClick={() => onSendNow(message.id, message.rev ?? 0)}
              >
                Send now
              </Button>
            )}
            {message.state === 'queued' && editing?.id !== message.id && (
              <span data-slot="sortable-actions" className="flex shrink-0 items-center gap-px">
                {!message.fixed && <Button
                  type="button"
                  variant="muted" size="icon-xs"
                  aria-label="Edit queued message"
                  title={editing ? 'Save or cancel the current edit first' : 'Edit this waiting message in its row'}
                  disabled={Boolean(editing) || saving}
                  onClick={() => setEditing({ id: message.id, text: describeQueued(message.input).text, input: message.input, key, attemptId: ++nextEditAttempt.current })}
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
      </ol>}
      <SortableAnnouncer message={sortable.announcement} />
    </Alert>
  )
}

const QueueMessageEditor = ({
  text,
  message,
  pending,
  onText,
  onSave,
  onCancel,
}: {
  text: string
  message: Parameters<typeof queuedLabel>[0]
  pending: boolean
  onText(text: string): void
  onSave(): void
  onCancel(): void
}) => {
  const view = describeQueued(message.input)
  const empty = text.trim().length === 0 && view.attachments.length === 0 && view.context.length === 0
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1">
      <Textarea
        autoFocus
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

import { AGENT_WORD_NOTICE, QUEUED_SEND_UNCONFIRMED } from '@harnessdesk/protocol'
import { ReadOnlyTranscriptContext } from '../lib/read-only-transcript'
import {
  COMPACTION_LINE, NO_MATCHES, PLAN, SKILL, YOURS, askAgentRow, carryOnLines, commandRow, createsFiles, fileChangeRow, imageRow, isAskAgent, messagePieces,
  noticeLine, pathLabels, reasoningRow, relativeTo, reviewLine, sentMessage, statusWord, subagentRow, toolCallRow, webSearchRow,
  type SentContext, type StepPart, type StepRow, type SubagentMember, type ToolCallRow,
} from '../lib/item-words'
import { StepPathLabels, StoppedSteps, leadSent, leadSentList, stoppedSteps, useFindReveal, useItemScope } from '../lib/item-scope'
import { FindRevealContext } from '../lib/transcript-find'
import { LayoutReadsContext } from '../lib/layout-reads'
import { TurnUnseenContext } from '../lib/use-conversation-history'
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import type {
  AgentItem,
  AssistantMessageItem,
  CarryOnItem,
  CommandItem,
  CompactionItem,
  ErrorItem,
  FileChangeItem,
  ImageItem,
  ItemStatus,
  NoticeItem,
  PlanItem,
  PublicationItem,
  ReasoningItem,
  ReviewItem,
  SessionId,
  SubagentItem,
  ToolCallItem,
  Turn,
  UserMessageItem,
  WebSearchItem,
} from '@harnessdesk/protocol'
import { sessionUnavailable } from '../lib/session-unavailable'
import { waitsForApproval } from '../lib/approval-wait'
import {
  ActionError,
  AttachmentMedia,
  Bubble,
  BubbleContent,
  Banner,
  Button,
  Card,
  CardViewport,
  ChangeStats,
  Chip,
  CodeBlock,
  CodeText,
  ComposerChip,
  CopyButton,
  DisclosureChevron,
  Dot,
  FaultBoundary,
  KeyValue,
  KeyValueRow,
  MiddleTruncate,
  Lightbox,
  ListRowDetail,
  Message,
  TranscriptAssistantMessage,
  MessageContent,
  MessageFooter,
  Note,
  Separator,
  Spinner,
  Text,
  TurnItem,
  type LightboxImage,
  Checklist,
  ChecklistItem,
} from '../design'
import { openExternal } from '../lib/desktop'
import { countFileChange, wholeFileOf, DiffView } from '../editor'
import { Picture, PictureLink } from './PlayFindings'
import { todoState, type Todo } from '../lib/todos'
import {
  AskAgentIcon,
  SubagentIcon,
  AlertIcon,
  BrainIcon,
  TeamIcon,
  DiffIcon,
  ExternalIcon,
  FileIcon,
  HandoffIcon,
  ClockIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  PencilIcon,
  PlanIcon,
  SearchIcon,
  SparkIcon,
  TerminalIcon,
  ToolIcon,
  MergeIcon,
} from './Icons'
import { useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import type { AppSnapshot } from '../state/snapshot'
import { drawsAsImage, isRenderableImageUrl, unshownImage } from '../lib/images'
import { Markdown, MarkdownFolder } from './Markdown'
import { Publication } from './Publication'
import styles from './Items.module.css'

/** A secondary transcript may disclose and copy, but cannot direct the desk. */
export const ReadOnlyTranscript = ({ children }: { children: ReactNode }) => <ReadOnlyTranscriptContext.Provider value>{children}</ReadOnlyTranscriptContext.Provider>

/**
 * Transcript item views.
 *
 * One component per `AgentItem` variant. Nothing here knows which runtime
 * produced the item, which is the whole point of the protocol layer — a Codex
 * command card and a future Claude command card are the same card.
 */

/**
 * An image part: drawn when an `<img>` can draw it, and named when it can't,
 * including when it turns out not to draw after all, a link that 404s or leads
 * to something other than an image (review of #187, round 2).
 */
const ResultImage = ({ url, mimeType }: { url: string; mimeType?: string | undefined }) => {
  const [failed, setFailed] = useState(false)
  return !failed && drawsAsImage(url, mimeType) ? (
    <img src={url} alt="" style={{ maxWidth: '100%' }} onError={() => setFailed(true)} />
  ) : (
    <CodeBlock output={unshownImage(url, mimeType)} />
  )
}

const ItemRegister = createContext<'light' | undefined>(undefined)

/** File labels shared by every step in one turn, including folded groups. */
export const StepNameScope = ({
  items,
  root,
  children,
}: {
  items: readonly AgentItem[]
  root?: string
  children: ReactNode
}) => {
  const labels = useMemo(() => pathLabels(items, root), [items, root])
  return <StepPathLabels.Provider value={labels}>{children}</StepPathLabels.Provider>
}

export const StoppedStepsScope = ({ turn, children }: { turn: Turn; children: ReactNode }) => {
  const value = useMemo(() => stoppedSteps(turn), [turn])
  return <StoppedSteps.Provider value={value}>{children}</StoppedSteps.Provider>
}

/**
 * Which running steps the conversation's command strip (`JobsBar`) already
 * names, with its clock. Such a command's row keeps its live output but not
 * its name: the strip below says what is running, the row shows what it
 * printed, and the command is said once (blind test, 2026-12-15: the row's
 * "Running npm run dev …" sat right above the strip's own line for it).
 */
const StripNamed = createContext<((item: AgentItem) => boolean) | undefined>(undefined)
export const StripNamedScope = ({ named, children }: { named: ((item: AgentItem) => boolean) | undefined; children: ReactNode }) =>
  <StripNamed.Provider value={named}>{children}</StripNamed.Provider>

const StatusMark = ({ status, stopped }: { status?: ItemStatus; stopped: boolean }) => {
  if (!stopped && status === 'inProgress') return <Spinner size="sm" tone="brand" />
  const word = statusWord(status, stopped)
  if (word === null) return null
  if (!stopped && status === 'failed') return <Text role="meta" tone="danger">{word}</Text>
  return <Chip tone="neutral" size="sm">{word}</Chip>
}

/**
 * Shared disclosure row used by commands, tools, reasoning, and file changes.
 *
 * An opened step hangs its body under its own title, one way: `ListRowDetail`
 * `inset="step-title"`, the same part a list uses to hang a row's own detail under
 * it, at the step under a title rather than a list's edge or inner line. The
 * body only places what it holds, and each thing in it — a code plate, a
 * diff, a list of arguments, a line of thought — is a design part that owns
 * its own box.
 *
 * `inset="step-title"` carries no end padding of its own (see `list-row.tsx`).
 * The end edge is the register's, never the body's kind: in a plain row every
 * body reaches the row's right edge; in a bordered card every body keeps the
 * card's inner edge. A plate, an argument panel, a result block and a line of
 * reasoning end at the same place either way. `bareBody` is purely a
 * *vertical* choice: a plate already carries its own visible edge right under
 * the header, so it keeps the inset's own tight step; text has none of its
 * own, so it takes the wider one and the gap between several parts.
 */
const Row = ({
  icon,
  row,
  root,
  defaultOpen = false,
  bareBody = false,
  preview,
}: {
  icon: ReactNode
  /** Its line and what opens under it: every word here comes from `lib/item-words.ts`, where a find reads it too. */
  row: StepRow
  root?: string
  defaultOpen?: boolean
  /** The body draws its own plate, so it is only spaced vertically. */
  bareBody?: boolean
  preview?: ReactNode
}) => {
  const [opened, setOpen] = useState(defaultOpen)
  const register = useContext(ItemRegister)
  const collapsible = row.body.length > 0
  // A find in the conversation opens the row holding its match.
  const revealed = useContext(FindRevealContext)
  const open = opened || (collapsible && revealed)

  const inner = (
    <>
      <Button
        type="button" variant="quiet" size="row" className={styles.rowHeader}
        onClick={() => collapsible && setOpen(!open)}
        aria-expanded={collapsible ? open : undefined}
        cursor={collapsible ? 'pointer' : 'default'}
        title={row.hover}
      >
        <Text role="meta" className={styles.rowIcon}>{icon}</Text>
        <Text role="prose" className={styles.rowTitle}>
          {row.title}
          {row.aside && <Text role="muted" ink="muted" className={styles.headline}>{row.aside}</Text>}
        </Text>
        <Text as="span" role="meta" numeric className={styles.rowMeta}>
          {row.yours && <Chip tone="neutral" size="sm">{YOURS}</Chip>}
          {row.noMatches && <span>{NO_MATCHES}</span>}
          {row.counts && <ChangeStats added={row.counts.added} removed={row.counts.removed} />}
          {row.facts}
          <StatusMark status={row.status} stopped={row.stopped ?? false} />
        </Text>
        {collapsible && <DisclosureChevron open={open} size="lg" />}
      </Button>
      {collapsible && (open || preview != null) && (
        <ListRowDetail
          inset="step-title"
          within={register === 'light' ? 'row' : 'card'}
          holds={bareBody ? 'plate' : 'text'}
        >
          {open ? row.body.map((part, index) => <Part key={index} part={part} root={root} />) : preview}
        </ListRowDetail>
      )}
    </>
  )

  return register === 'light' ? (
    <div className={styles.row}>{inner}</div>
  ) : (
    // Card's own default gap-4/py-4 is sized for a section's boxed content,
    // not a dense conversation row: without `spacing="flush"` every tool row
    // here grows from its intended ~30px to ~62px.
    <Card variant="plate" spacing="flush" className={styles.row}>{inner}</Card>
  )
}

/**
 * The images a user message carried, as the transcript can show them: a data
 * URL or an https link renders; a path on the runtime's own disk (`localImage`,
 * from Codex's CLI) or an unrenderable URL is named instead.
 */
const imagesOf = (item: UserMessageItem): readonly { readonly index: number; readonly image: LightboxImage }[] => {
  const found: { readonly index: number; readonly image: LightboxImage }[] = []
  item.content.forEach((part, index) => {
    if (part.type === 'image' && isRenderableImageUrl(part.url)) {
      found.push({ index, image: { url: part.url, name: part.name ?? `Image ${found.length + 1}` } })
    }
  })
  return found
}

/**
 * Under a sent message: when, copy, edit. Edit puts the text back in the
 * composer as the draft — the quickest way to ask again, differently.
 */

/** A failed copy, said the way the app says every failure it cannot fix for you. */
const useCopyFailed = () => {
  const store = useStore()
  return () => store.notice('warning', 'Could not copy to the clipboard.')
}

const UserMessageFooter = ({ text, when }: { text: string; when: string | null }) => {
  const readOnly = useContext(ReadOnlyTranscriptContext)
  const unavailable = sessionUnavailable(useSnapshot(), useActiveSession())
  const copyFailed = useCopyFailed()
  return (
    <MessageFooter align="end">
      <span data-message-actions="user" className={styles.actions}>
        <CopyButton text={text} label="Copy this message" onError={copyFailed} />
        {!readOnly && !unavailable && <Button
          variant="quiet" size="icon-xs"
          title="Edit — puts this message in the composer"
          aria-label="Edit this message"
          onClick={() =>
            window.dispatchEvent(new CustomEvent('harnessdesk:compose', { detail: { text, replace: true } }))
          }
        >
          <PencilIcon />
        </Button>}
      </span>
      {when && <Text as="span" role="meta" numeric>{when}</Text>}
    </MessageFooter>
  )
}

/** A sent message's words as they were typed; an address opens through the desktop boundary, and quoted lines stand as code. */
const messageText = (text: string): ReactNode[] => messagePieces(text).map((piece, index) =>
  piece.kind === 'text' ? piece.text
    : piece.kind === 'code' ? <CodeBlock key={index} {...(piece.diff ? { diff: piece.text } : { output: piece.text })} />
    : (
      <a
        key={index}
        className={styles.bubbleLink}
        href={piece.url}
        title={piece.url}
        onClick={(event) => {
          event.preventDefault()
          openExternal(piece.url)
        }}
      >
        <ExternalIcon size={12} />
        <span>{piece.text}</span>
      </a>
    ))

/** Literal message text, its quoted lines aside, folded only when its rendered box exceeds twelve lines. */
const UserText = ({ text }: { text: string }) => {
  const body = useRef<HTMLDivElement>(null)
  const revealed = useContext(FindRevealContext)
  const [opened, setExpanded] = useState(false)
  const expanded = opened || revealed
  const [overflowed, setOverflowed] = useState(false)
  const reads = useContext(LayoutReadsContext)
  const unseen = useContext(TurnUnseenContext)

  useLayoutEffect(() => {
    const node = body.current
    // Far out of sight nothing is laid out, and asking would make it be.
    if (!node || expanded || unseen) return
    const measure = (): void => setOverflowed(node.scrollHeight > node.clientHeight + 1)
    reads.ask(measure)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [expanded, reads, text, unseen])

  return (
    <Bubble variant="secondary">
      <BubbleContent ref={body} clampLines={12} expanded={expanded} fadeOverflow={overflowed}>
        {messageText(text)}
      </BubbleContent>
      {overflowed && (
        <Button
          variant="quiet" size="sm"
          className={styles.bubbleToggle}
          // Whether there is one is for the screen to say, not for the message: no find counts it.
          data-find-skip=""
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show all'}
        </Button>
      )}
    </Bubble>
  )
}

const noLeadSubscription = () => () => {}

const UserMessage = ({ item, sentAt }: { item: UserMessageItem; sentAt?: number }) => {
  const store = useStore()
  const desk = useSnapshot()
  const chat = useSessionKey()
  useSyncExternalStore(store.lead?.subscribe ?? noLeadSubscription, () => store.lead && chat ? leadSentList(store, chat) : null)
  const sent = sentMessage(item, { desk, chat, leadSent: leadSent(store, chat), sentAt })
  const images = imagesOf(item)
  const singleImage = images.length === 1
  const [preview, setPreview] = useState<number | null>(null)

  if (sent.action) return <TranscriptMarker icon={<MergeIcon size={14} />}><span data-app-action="" title={sent.text}>{sent.action}</span></TranscriptMarker>

  return (
    /* `Message`'s own transcript rhythm: 12px above, 4px below — an explicit
       option rather than something `align="end"` did silently, since the
       room's `ChannelMessage` also aligns "start" and keeps a different look. */
    <Message align="end" rhythm="transcript">
      {sent.contexts.length > 0 && (
        <div style={{ alignSelf: 'stretch' }}>
          {sent.contexts.map((context, index) => <ContextInjection key={index} context={context} />)}
        </div>
      )}
      {images.length > 0 && (
        <div className={styles.images} role="list" aria-label="Attached images">
          {images.map(({ index, image }, position) => (
            <Button
              key={index}
              type="button"
              role="listitem"
              variant="quiet" size="content" className={styles.imageTile}
              title={image.name}
              aria-label={`View ${image.name}`}
              onClick={() => setPreview(position)}
            >
              <AttachmentMedia
                variant="picture"
                fill={!singleImage}
                src={image.url}
                alt={image.name}
                loading="lazy"
                draggable={false}
              />
            </Button>
          ))}
        </div>
      )}
      {preview != null && (
        <Lightbox images={images.map((entry) => entry.image)} index={preview} onClose={() => setPreview(null)} />
      )}
      {sent.attachments.length > 0 && (
        <div className={styles.attachments}>
          {sent.attachments.map(({ name, kind, path }, index) => (
            <ComposerChip key={index} tone="brand" {...(path === undefined ? {} : { title: path })}>
              {kind === 'skill' ? <SparkIcon size={12} /> : kind === 'mention' ? <FileIcon size={12} /> : <ImageIcon size={12} />}
              {name}
              {/* A skill is an instruction bundle, not a file: badging it as one
                  would hide that the agent was handed a procedure to follow. */}
              {kind === 'skill' && <Chip tone="neutral" size="sm">{SKILL}</Chip>}
            </ComposerChip>
          ))}
        </div>
      )}
      {sent.lead.map((block, index) => (
        <MessageContent key={`lead-${index}`} align="end" data-lead-message="">
          <Text role="meta" ink="secondary">{block.from}</Text>
          <UserText text={block.text} />
          <UserMessageFooter text={block.text} when={sent.when} />
        </MessageContent>
      ))}
      {sent.text.length > 0 && (
        // The surface and its footer, in the same MessageContent the room's
        // own body and trouble line stand in — genuine structure, not a
        // second box. The content owns the sent message's alignment and rhythm.
        <MessageContent align="end">
          <UserText text={sent.text} />
          <UserMessageFooter text={sent.text} when={sent.when} />
        </MessageContent>
      )}
    </Message>
  )
}

/**
 * A dim single row naming context that was folded into the turn, expandable to
 * show exactly what the model was given.
 */
/**
 * Context that travelled with a message but nobody typed.
 *
 * Two origins, one affordance. `app` is our own envelope — a plugin's
 * context, plan mode — which we wrapped on the way out. `agent` is the
 * agent's own client composing state into the prompt before it sent it:
 * Codex's in-app browser, Claude Code's reminders. The wording has to keep
 * them apart, because "Context added" over something Codex wrote would put
 * our name on someone else's text.
 */
const ContextInjection = ({ context: { head, name, peer, text } }: { context: SentContext }) => {
  const revealed = useContext(FindRevealContext)
  const [opened, setOpen] = useState(false)
  const open = opened || revealed
  return (
    <div
      className={styles.injectionWrap}
      {...(open ? { 'data-open': '' } : {})}
      {...(peer ? { 'data-peer': '' } : {})}
    >
      <Button type="button" variant="row" size="row" className={styles.injection} aria-expanded={open} onClick={() => setOpen(!open)}>
        <DisclosureChevron open={open} size="xs" />
        {peer ? <TeamIcon size={12} /> : <FileIcon size={12} />}
        {peer ? <Text role="navigation" tone="brand">{head}</Text> : head}
        <Text role="meta" ink="secondary">{name}</Text>
      </Button>
      {/* The body is prose, not terminal output: a git note, a hand-off
          packet, a plugin's summary — all written in Markdown by whoever
          composed them. A <pre> here printed that authoring as source. It
          opens the way a step does: the row stays a line, and what it holds
          stands in a plate under it. */}
      {open && (
        <Card variant="plate" spacing="compact" className={styles.injectionBody}>
          <CardViewport size="lines" maxHeight={380}>
            <Text as="div" role="muted">
              <Markdown chat text={text} />
            </Text>
          </CardViewport>
        </Card>
      )}
    </div>
  )
}

const AssistantMessage = ({
  item,
  streaming,
  turnInProgress,
}: {
  item: AssistantMessageItem
  streaming: boolean
  turnInProgress: boolean
}) => (
  /* Same rhythm option as `UserMessage` above: 6px each way, this row's own
     value for the transcript's answer. */
  <TranscriptAssistantMessage muted={item.phase === 'commentary'}>
        <Markdown text={item.text} streaming={turnInProgress && item.completedAt === undefined} />
        {/* Still writing: the system's running mark, the one the inspector's
            running rows and the header's status wear. */}
        {streaming && (
          <span className={styles.caret} aria-label="Still writing">
            <Dot state="signin" pulse />
          </span>
        )}
        {/* No actions here: they sit once at the end of the turn (TurnTail), for
            the whole answer, rather than under every paragraph of it. */}
  </TranscriptAssistantMessage>
)

const Reasoning = ({ item }: { item: ReasoningItem }) => {
  // Nothing to read: no line. The fold it sits in already says the agent
  // was working, and while it runs the live line says "Thinking".
  const row = reasoningRow(item)
  return row && <Row icon={<BrainIcon size={14} />} row={row} />
}

const commandPreview = (command: string | undefined, output: string | undefined): ReactNode => {
  const body = output?.trimEnd()
  if (!body && command === undefined) return null
  const lines = body?.split(/\r?\n/) ?? []
  const tail = `${lines.length > 5 ? '…\n' : ''}${lines.slice(-5).join('\n')}`
  return <CodeBlock command={command} output={tail || undefined} />
}

const Command = ({ item, root }: { item: CommandItem; root?: string }) => {
  const snapshot = useSnapshot()
  const scope = useItemScope(root, snapshot)
  const waiting = useWaiting(item, snapshot)
  const stripNamed = useContext(StripNamed)
  const stripped = !waiting && (stripNamed?.(item) ?? false)
  const row = commandRow(item, scope, { waiting, stripped })
  const plate = row.body[0]
  return (
    <Row
      icon={<TerminalIcon size={14} />}
      row={row}
      preview={plate?.kind === 'code' && !row.stopped && item.status === 'inProgress' && !waiting ? commandPreview(plate.command, plate.output) : undefined}
      bareBody
    />
  )
}

/** A step the person has not answered yet: it is a proposal, not something done (#2355). */
const useWaiting = (item: AgentItem, snapshot: AppSnapshot): boolean => {
  const key = useSessionKey()
  return 'status' in item && item.status === 'inProgress' && waitsForApproval(snapshot.approvals, key, [item])
}

const FileChange = ({ item, root }: { item: FileChangeItem; root?: string }) => {
  const snapshot = useSnapshot()
  const scope = useItemScope(root, snapshot)
  return (
    <Row
      icon={<DiffIcon size={14} />}
      row={fileChangeRow(item, scope, { waiting: useWaiting(item, snapshot) })}
      root={root}
      /* One edited file opens on its diff. A created file starts folded to
         its row ("Created index.html +20 ›"): its diff is the whole file,
         and a first build of a dozen of them buried the agent's words. */
      defaultOpen={item.changes.length === 1 && !createsFiles(item)}
      bareBody
    />
  )
}

const FileEntry = ({
  change,
  root,
  divider,
}: {
  change: FileChangeItem['changes'][number]
  root?: string
  /* Hunks and files alike are told apart by the app's one hairline, never
     drawn above the first (`ChangesReview`'s own file list keeps the rule). */
  divider: boolean
}) => {
  const revealed = useContext(FindRevealContext)
  const [opened, setOpen] = useState(false)
  const open = opened || revealed
  // The rule the view below draws by — the whole file, added or removed, unless
  // the payload is a diff — so the badge is what is drawn. See `countFileChange`.
  const counts = countFileChange(change)
  const added = counts.added

  return (
    <section>
      {divider && <Separator />}
      <Button type="button" variant="quiet" size="content" className={styles.fileHeader} aria-expanded={open} onClick={() => setOpen(!open)}>
        <DisclosureChevron open={open} size="sm" />
        <Text role="muted" className={styles.filePath} title={change.path}>
          <MiddleTruncate>{relativeTo(change.path, root)}</MiddleTruncate>
        </Text>
        <ChangeStats added={added} removed={counts.removed} />
      </Button>
      {open && <DiffView diff={change.diff} wholeFile={wholeFileOf(change.kind.type)} inline />}
    </section>
  )
}

/**
 * A plan's steps, as the design system's one plan list — the same Checklist
 * the Tasks panel and a turn's own ACP plan draw. A step's priority (ACP's;
 * not every source has one) sits in a chip on the step's own line (rule 9).
 */
export const PlanSteps = ({ todos, surface }: { todos: readonly Todo[]; surface?: 'turn' }) => (
  <Checklist {...(surface ? { surface } : {})}>
    {todos.map((todo, index) => (
      <ChecklistItem
        key={index}
        state={todoState(todo)}
        {...(todo.priority ? { after: <Chip tone="neutral" size="sm">{todo.priority}</Chip> } : {})}
      >
        {todo.label}
      </ChecklistItem>
    ))}
  </Checklist>
)

/** One thing an opened step shows (`StepPart`), as the design part that owns its box. */
const Part = ({ part, root }: { part: StepPart; root?: string }) => {
  const copyFailed = useCopyFailed()
  switch (part.kind) {
    case 'wire':
      /* A plain wrapper, not `Text` itself: `Text` owns `data-role` for its
         own role, so a second meaning of the attribute has to sit outside it. */
      return (
        <div data-role="wire-name" className={styles.wire}>
          <Text as="span" role="meta">
            <CodeText>{part.text}</CodeText>
          </Text>
        </div>
      )
    case 'code':
      return <CodeBlock command={part.command} output={part.output} exitCode={part.exitCode} unfolded={part.unfolded} onCopyError={copyFailed} />
    case 'diff':
      return <DiffView diff={part.diff} wholeFile={part.whole ?? false} inline />
    case 'files':
      return (
        <div className={styles.fileList}>
          {part.changes.map((change, index) => (
            <FileEntry
              key={change.path}
              change={change}
              root={root}
              divider={index > 0}
            />
          ))}
        </div>
      )
    case 'arguments':
      return (
        <KeyValue variant="panel" data-role="arguments" className={styles.args}>
          {part.rows.map(([key, value]) => (
            <KeyValueRow key={key} variant="panel" label={<CodeText>{key}</CodeText>}>
              <CardViewport size="lines" maxHeight={132}>
                <CodeText className={styles.argValue}>{value}</CodeText>
              </CardViewport>
            </KeyValueRow>
          ))}
        </KeyValue>
      )
    case 'exchange':
      return (
        <KeyValue variant="panel" data-role="ask">
          {part.rows.map(([label, text]) => (
            <KeyValueRow key={label} variant="panel" label={label}>
              <CardViewport size="lines" maxHeight={132}>
                <Text as="div" role="prose" className="whitespace-pre-wrap break-words">{text}</Text>
              </CardViewport>
            </KeyValueRow>
          ))}
        </KeyValue>
      )
    case 'plan':
      return <PlanSteps todos={part.todos} />
    case 'note':
      return <Note ink={part.quiet ? 'muted' : 'secondary'}>{part.text}</Note>
    case 'image':
      return <ResultImage url={part.url} mimeType={part.mimeType} />
    case 'picture':
      return <Picture id={part.id} />
    case 'pictureLink':
      return <PictureLink id={part.id} name={part.name} />
    case 'paragraphs':
      return (
        <Text as="div" role="prose" ink="secondary">
          {part.texts.map((paragraph, index) => (
            <p key={index} className={styles.reasoningSummary}>
              {paragraph}
            </p>
          ))}
        </Text>
      )
    case 'markdown':
      return <Markdown text={part.text} document={part.document} />
    case 'members':
      return <Members members={part.members} />
  }
}

const AskAgentCall = ({ item }: { item: ToolCallItem }) => {
  const snapshot = useSnapshot()
  const scope = useItemScope(undefined, snapshot)
  return (
    <Row
      icon={<AskAgentIcon size={14} />}
      row={askAgentRow(item, scope, { waiting: useWaiting(item, snapshot) })}
      defaultOpen={item.status === 'inProgress'}
    />
  )
}

/** The glyph for what a tool call was, not which tool it went through. */
const CALL_ICON: Record<ToolCallRow['icon'], typeof ToolIcon> = {
  command: TerminalIcon,
  read: FileIcon,
  search: SearchIcon,
  fileChange: PencilIcon,
  toolCall: ToolIcon,
  plan: PlanIcon,
  site: GlobeIcon,
}

const ToolCall = ({ item, root }: { item: ToolCallItem; root?: string }) => {
  const snapshot = useSnapshot()
  const key = useSessionKey()
  const scope = useItemScope(root, snapshot)
  const waiting = useWaiting(item, snapshot)
  // The matching question card already draws these arguments as choices.
  if (waiting && snapshot.approvals.some(entry => entry.key === key && entry.approval.type === 'userInput' && entry.approval.itemId === item.id)) {
    return <Row icon={<ToolIcon size={14} />} row={{ title: 'Waiting for your answer', body: [] }} />
  }
  const row = toolCallRow(item, scope, { waiting })
  const Icon = CALL_ICON[row.icon]
  return (
    <Row
      icon={<Icon size={14} />}
      row={row}
      root={root}
      defaultOpen={row.opensWhileRunning}
      preview={!row.stopped && item.status === 'inProgress' && !waiting && row.ran ? commandPreview(row.ran.command, row.ran.output) : undefined}
      bareBody={row.plates}
    />
  )
}

const Subagent = ({ item }: { item: SubagentItem }) => (
  <Row
    icon={<SubagentIcon size={14} />}
    row={subagentRow(item, { stopped: useContext(StoppedSteps) })}
    defaultOpen={item.status === 'inProgress'}
  />
)

/** The conversations a sub-agent call addressed. Names are agent output; the handle is only for identity. */
const Members = ({ members }: { members: readonly SubagentMember[] }) => {
  const store = useStore()
  const readOnly = useContext(ReadOnlyTranscriptContext)
  // The sub-agent is the same agent's conversation; opening it needs that
  // runtime named, not the active one (see AppStore.openSession).
  const session = useActiveSession()
  return (
    <div className={styles.fileList}>
      {members.map((member) => {
        if (readOnly) return <Text key={member.sessionId} role="muted">{member.name}</Text>
        // A child with a conversation of its own can be opened; one whose
        // id is only the handle of the call that spawned it cannot, and a
        // button that fails after the press is worse than a row.
        return (
          <Button
            key={member.sessionId}
            type="button"
            variant="quiet" size="content" className={styles.fileHeader}
            {...(member.openable
              ? {
                  title: `Sub-agent of ${session?.title || 'this conversation'} · Open ${member.sessionId}`,
                  onClick: () => {
                    if (session) void store.openSession(member.sessionId as SessionId, { runtime: session.runtime })
                  },
                }
              : {
                  disabled: true,
                  title: 'This sub-agent ran inside the conversation; it has none of its own to open.',
                })}
          >
            <SubagentIcon size={12} />
            <Text role="muted" className={styles.filePath}>
              {member.name}
            </Text>
            {member.role && <Chip tone="neutral" size="sm">{member.role}</Chip>}
            {member.state && <Chip tone="neutral" size="sm">{member.state}</Chip>}
            {member.used && (
              <Chip
                tone="neutral" size="sm"
                {...(member.used.atLeast
                  ? { title: 'At least this much: the child was still streaming when its last count was taken.' }
                  : {})}
              >
                {member.used.text}
              </Chip>
            )}
          </Button>
        )
      })}
    </div>
  )
}

const WebSearch = ({ item }: { item: WebSearchItem }) => <Row icon={<GlobeIcon size={14} />} row={webSearchRow(item)} />

/**
 * An agent's proposed plan. It arrives as the agent's own Markdown — a title,
 * headed sections, lists, code — so it is drawn as Markdown, not split into
 * lines and dressed as a to-do list: a heading read as a step still to do is
 * neither a heading nor a step.
 */
const Plan = ({ item }: { item: PlanItem }) => (
  <Row icon={<PlanIcon size={14} />} row={{ title: PLAN, body: [{ kind: 'markdown', text: item.text }] }} defaultOpen />
)

/**
 * A line across the column with a word in it: where a conversation was
 * summarised, where a review began or ended. The rules are the system's
 * separator, the one the work fold's own head runs out to.
 */
export const TranscriptMarker = ({ children, icon, strong = false, action }: { children: ReactNode; icon?: ReactNode; strong?: boolean; /** One link on the line itself, after its words. */ action?: ReactNode }) => (
  <div className={styles.marker}>
    <Separator className={styles.markerLine} />
    {icon}
    {strong ? <Text role="row" align="center">{children}</Text> : <Text role="meta">{children}</Text>}
    {action}
    <Separator className={styles.markerLine} />
  </div>
)

/**
 * Where a conversation carried on past a usage limit — or stopped at one.
 *
 * The same divider as a summary or a review, said at the row's step rather
 * than the meta one, because a change of account, agent or model has to read
 * as an event in the conversation and never as housekeeping. The line names
 * both sides; under it, why (the account that ran out) and when its limit
 * resets, and the link to the other conversation of a handoff. A conversation
 * that was left needs only the one line, with its link on it: why it stopped
 * is on hover, and written in the one that goes on. The words are
 * `CARRY_ON_MARKER`'s, which the phone says too.
 */
const CarryOn = ({ item }: { item: CarryOnItem }) => {
  const store = useStore()
  const readOnly = useContext(ReadOnlyTranscriptContext)
  const text = carryOnLines(item, readOnly)
  const link = text.link === null ? null : item.link
  const icon = item.phase === 'waiting' || item.phase === 'resumed'
    ? <ClockIcon size={14} />
    : item.phase === 'stopped' || item.phase === 'exhausted'
      ? <AlertIcon size={14} />
      : <HandoffIcon size={14} />
  const open = link && (
    <Button
      variant="link"
      size="inline-link"
      title={item.phase === 'arrived' ? 'Open the conversation this one continued from'
        : item.phase === 'stopped' ? 'Open the conversation where it is also open'
          : 'Open the conversation this one continued in'}
      onClick={() => void store.openSession(link.sessionId, { runtime: link.runtime })}
    >
      {text.link}
    </Button>
  )
  return (
    <div data-carry-on={item.phase} title={text.why ?? undefined}>
      <TranscriptMarker icon={icon} strong action={text.inline ? open : null}>{text.headline}</TranscriptMarker>
      {(text.detail || (open && !text.inline)) && (
        <Text as="div" role="meta" align="center">
          {text.detail}
          {text.detail && open && !text.inline && ' '}
          {!text.inline && open}
        </Text>
      )}
    </div>
  )
}

const Compaction = (_: { item: CompactionItem }) => (
  <TranscriptMarker>{COMPACTION_LINE}</TranscriptMarker>
)

/**
 * The runtime's own housekeeping on one dim line — a command it ran for us, a
 * background task reporting back, a turn that was stopped. Quiet on purpose:
 * it is the setting for what follows, not something to read.
 */
const Notice = ({ item }: { item: NoticeItem }) => {
  const snapshot = useSnapshot()
  const revealed = useContext(FindRevealContext)
  const [opened, setExpanded] = useState(false)
  const expanded = opened || revealed
  const detailsId = useId()
  const line = noticeLine(item, snapshot)
  const textLayout = item.kind === QUEUED_SEND_UNCONFIRMED || item.kind === AGENT_WORD_NOTICE ? 'whitespace-pre-wrap' : undefined
  switch (line?.shape) {
    case undefined:
      return null
    case 'brief':
      return <Row icon={<InfoIcon size={14} />} row={{ title: line.title, body: [{ kind: 'markdown', text: line.text, document: true }] }} />
    case 'banner':
      return <Banner tone="warning">{line.text}</Banner>
    case 'record':
      return <Row icon={<InfoIcon size={14} />} row={{ title: line.title, facts: line.count, body: [{ kind: 'note', text: line.text }] }} />
    case 'details':
      return <>
        <Note tone="warn" icon={<AlertIcon size={14} />} action={<Button variant="link" size="inline-link" data-find-skip="" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>{expanded ? 'Hide details' : 'Show details'}</Button>}>
          {line.title}
        </Note>
        {expanded && <Note id={detailsId} tone="warn" className={textLayout}>{line.text}</Note>}
      </>
    case 'line':
      return <Note ink={line.warning ? 'secondary' : 'muted'} tone={line.warning ? 'warn' : undefined} className={textLayout} icon={line.warning ? <AlertIcon size={14} /> : <InfoIcon size={12} className={styles.noticeIcon} />}>
        {line.text}
      </Note>
  }
}

const Review = ({ item }: { item: ReviewItem }) => (
  <TranscriptMarker>{reviewLine(item)}</TranscriptMarker>
)

const ErrorRow = ({ item }: { item: ErrorItem }) => (
  <ActionError>{item.message}</ActionError>
)

const ImageRow = ({ item }: { item: ImageItem }) => <Row icon={<ImageIcon size={14} />} row={imageRow(item)} />

/** One message or step of a transcript. One that cannot be drawn says so in its own place, and the rest stay. */
export const ItemView = (props: ComponentProps<typeof ItemBody>) => (
  <FaultBoundary part="message" subject={props.item.id} content={props.item}><ItemBody {...props} /></FaultBoundary>
)

const ItemBody = ({
  item,
  root,
  streaming = false,
  turnInProgress = streaming,
  sentAt,
  register,
}: {
  item: AgentItem
  /** Session working directory, used to shorten absolute paths. */
  root?: string
  streaming?: boolean
  turnInProgress?: boolean
  /** When the turn began, for a user message that does not carry its own time. */
  sentAt?: number
  /** The compact turn-work register passes its density explicitly. */
  register?: 'light'
}) => {
  const readOnly = useContext(ReadOnlyTranscriptContext)
  const reveal = useFindReveal(useMemo(() => [item], [item]), useItemScope(root))
  const body = ((): ReactNode => {
    switch (item.type) {
      case 'userMessage':
        return <UserMessage item={item} sentAt={sentAt} />
      case 'assistantMessage':
        return <AssistantMessage item={item} streaming={streaming} turnInProgress={turnInProgress} />
      case 'reasoning':
        return <Reasoning item={item} />
      case 'command':
        return <Command item={item} root={root} />
      case 'fileChange':
        // An edit that names no file yet is not a step to show: it drew
        // "Edited 0 files +0 −0" under a spinner until its files arrived.
        return item.changes.length === 0 && item.status === 'inProgress' ? null : <FileChange item={item} root={root} />
      case 'toolCall':
        return isAskAgent(item) ? <AskAgentCall item={item} /> : <ToolCall item={item} root={root} />
      case 'subagent':
        return <Subagent item={item} />
      case 'webSearch':
        return <WebSearch item={item} />
      case 'plan':
        return <Plan item={item} />
      case 'image':
        return <ImageRow item={item} />
      case 'compaction':
        return <Compaction item={item} />
      case 'notice':
        return <Notice item={item} />
      case 'review':
        return <Review item={item} />
      case 'publication':
        return <Publication item={item as PublicationItem} root={readOnly ? undefined : root} />
      case 'carryOn':
        return <CarryOn item={item} />
      case 'error':
        return <ErrorRow item={item} />
    }
  })()

  if (body === null) return null
  return (
    <ItemRegister.Provider value={register}>
      <FindRevealContext.Provider value={reveal}>
        <MarkdownFolder.Provider value={root}>
          <TurnItem register={register} className={styles.item}>{body}</TurnItem>
        </MarkdownFolder.Provider>
      </FindRevealContext.Provider>
    </ItemRegister.Provider>
  )
}

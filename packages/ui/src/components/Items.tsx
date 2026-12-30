import { WALKTHROUGH_CONTEXT, WALKTHROUGH_REQUEST } from '@harnessdesk/protocol'
import { NOT_RUN_BESIDE_DECLINE, QUEUED_SEND_UNCONFIRMED, SERVER_PERMISSION_ENDED, carryOnMarker, emptySearchResult, networkDestination, searchFoundNothing, splitSessionKey, stepWasStopped, transcriptToolTitle } from '@harnessdesk/protocol'
import { deskToolOf } from '../lib/plugin-panels'
import { ReadOnlyTranscriptContext } from '../lib/read-only-transcript'
import { FindRevealContext, useFindReveal } from '../lib/transcript-find'
import {
  Fragment,
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from 'react'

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
  ToolResultContent,
  Turn,
  UserMessageItem,
  WebSearchItem,
} from '@harnessdesk/protocol'

import { sessionUnavailable } from '../lib/session-unavailable'
import { waitsForApproval } from '../lib/approval-wait'
import { stripAnsi } from '../lib/ansi'
import { appAction } from '../lib/app-actions'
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
  Message, TranscriptAssistantMessage,
  MessageContent,
  MessageFooter,
  Note,
  Separator,
  Spinner,
  Text,
  TextMark,
  TurnItem,
  type LightboxImage,
  Checklist,
  ChecklistItem,
} from '../design'
import { instant } from '../lib/clock'
import { sanitizeText } from '../lib/sanitize'
import { clockFormat, formatReset } from '../lib/limits'
import { openExternal } from '../lib/desktop'
import { formatTokensWithFloor } from '../lib/context-usage'
import { countFileChange, wholeFileOf, DiffView } from '../editor'
import {
  describedTitle,
  isInspectionVerb,
  isSilentReasoning,
  PATH_KEYS,
  reasoningBody,
  SHELL_TOOLS,
  reasoningHeadline,
  shellCommandOf as toolCallCommandOf,
  toolCallVerb,
  type ToolCallVerb,
} from '../lib/group-items'
import { Picture, PictureLink } from './PlayFindings'
import { editOf } from '../lib/handoff'
import { findTodos, planOf, todoState, type Todo } from '../lib/todos'
import { readableJson, readToolResult, resultPartsToDraw } from '../lib/tool-result'
import { folderShown } from '../lib/projects'
import { activityLabel } from '../lib/turn-view'
import { effectiveItemStatus } from '../lib/turn-view'
import {
  bareToolName,
  shellCommandOf,
  shortestUniquePathLabels,
  toolSentence,
  toolSentences,
  wireNameOf,
  type ToolSentenceDetail,
} from '../lib/tool-names'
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
import { surfaceFor } from '../lib/notice-policy'
import { useActiveSession, useSessionKey, useSnapshot, useStore } from '../state/context'
import { LEAD_MESSAGE_PREFIX, isLeadMessageSource, leadMessageKey, leadMessageWords, isAgentMessageSource, splitContextContent, wrapContext } from '../lib/context-envelope'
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

/**
 * Absolute paths are mostly the user's home directory repeated on every row.
 * Showing them relative to the session's working directory is both shorter and
 * closer to how people talk about their own files.
 */
const relativeTo = (path: string, root: string | undefined): string => {
  if (!root) return path
  const prefix = root.endsWith('/') ? root : `${root}/`
  return path.startsWith(prefix) ? path.slice(prefix.length) : path
}

const EMPTY_SENTENCES = new Map<string, string>()

/** A plain word for a sub-agent's own state, never the bridge's wire value. */
const MEMBER_STATE_WORDS: Readonly<Record<string, string>> = {
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  stopped: 'Stopped',
}

/** A chip's own word, sentence case — never a phrase's own lowercase start. */
const capitalize = (text: string): string => (text.length > 0 ? text[0]!.toUpperCase() + text.slice(1) : text)

/** A path argument shared by the adapters' read, search, and edit tools. */
const pathArgument = (args: unknown): string | null => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const record = args as Record<string, unknown>
  return (
    PATH_KEYS.map((key) => record[key]).find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0,
    ) ?? null
  )
}

/** A file path named by one step, when the row can speak about one file. */
const filePathOf = (item: AgentItem): string | null => {
  if (item.type === 'fileChange') {
    return item.changes.length === 1 ? (item.changes[0]?.path ?? null) : null
  }
  if (item.type === 'command') {
    const action = item.actions.length === 1 ? item.actions[0] : undefined
    return action?.type === 'read' ? action.path : null
  }
  if (item.type !== 'toolCall') return null
  const verb = toolCallVerb(item)
  return verb === 'read' || verb === 'fileChange' ? pathArgument(item.args) : null
}

const StepPathLabels = createContext<ReadonlyMap<string, string> | null>(null)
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
  const labels = useMemo(
    () =>
      shortestUniquePathLabels(
        items.flatMap((item) => {
          const path = filePathOf(item)
          return path ? [relativeTo(path, root)] : []
        }),
      ),
    [items, root],
  )
  return <StepPathLabels.Provider value={labels}>{children}</StepPathLabels.Provider>
}

const fileLabel = (
  path: string,
  root: string | undefined,
  labels: ReadonlyMap<string, string> | null,
): string => {
  const relative = relativeTo(path, root)
  return labels?.get(relative) ?? shortestUniquePathLabels([relative]).get(relative) ?? relative
}

/**
 * How long a step took, when that is worth a glance. Sub-second steps — and
 * the `0ms` some backends report for anything they did not time — say nothing
 * a person would act on, so they stay out of the row.
 */
const formatDuration = (ms: number | undefined): string | null => {
  if (ms === undefined || ms === null || ms < 1000) return null
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}m`
}

/**
 * The steps of the turn being drawn that the person's Stop cut
 * (`Turn.interruptedItems` on a stopped turn). Such a step reads Stopped, the
 * turn's own word, never failed (#2370).
 */
const StoppedSteps = createContext<ReadonlySet<string>>(new Set())
export const StoppedStepsScope = ({ turn, children }: { turn: Turn; children: ReactNode }) => {
  const value = useMemo(() => new Set<string>(turn.items.filter(item => stepWasStopped(item, turn)).map(item => item.id)), [turn])
  return <StoppedSteps.Provider value={value}>{children}</StoppedSteps.Provider>
}
const useStopped = (id: string): boolean => useContext(StoppedSteps).has(id)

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
  if (stopped) return <Chip tone="neutral" size="sm">Stopped</Chip>
  if (status === 'inProgress') return <Spinner size="sm" tone="brand" />
  if (!status || status === 'completed') return null
  if (status === 'failed') return <Text role="meta" tone="danger">failed</Text>
  return <Chip tone="neutral" size="sm">Declined</Chip>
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
  title,
  hoverTitle,
  meta,
  status,
  stopped = false,
  defaultOpen = false,
  bareBody = false,
  preview,
  children,
}: {
  icon: ReactNode
  title: ReactNode
  hoverTitle?: string
  meta?: ReactNode
  status?: ItemStatus
  /** The person's Stop cut this step: it reads Stopped, not failed. */
  stopped?: boolean
  defaultOpen?: boolean
  /** The child draws its own plate, so the body only spaces it vertically. */
  bareBody?: boolean
  preview?: ReactNode
  children?: ReactNode
}) => {
  const [opened, setOpen] = useState(defaultOpen)
  const register = useContext(ItemRegister)
  const collapsible = Boolean(children)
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
        title={hoverTitle}
      >
        <Text role="meta" className={styles.rowIcon}>{icon}</Text>
        <Text role="prose" className={styles.rowTitle}>{title}</Text>
        <Text as="span" role="meta" numeric className={styles.rowMeta}>
          {meta}
          <StatusMark status={status} stopped={stopped} />
        </Text>
        {collapsible && <DisclosureChevron open={open} size="lg" />}
      </Button>
      {collapsible && (open || preview != null) && (
        <ListRowDetail
          inset="step-title"
          within={register === 'light' ? 'row' : 'card'}
          holds={bareBody ? 'plate' : 'text'}
        >
          {open ? children : preview}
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

/** "7:57 PM" today, "Aug 22, 7:57 PM" otherwise — nothing for a stamp that is not one. */
const sentAt = (at: number | undefined): string | null => {
  const stamp = instant(at)
  if (stamp === null) return null
  const date = new Date(stamp)
  const time = clockFormat('time', date)
  const today = new Date()
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  return sameDay ? time : `${clockFormat('day', date)}, ${time}`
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

const UserMessageFooter = ({ text, at }: { text: string; at: number | undefined }) => {
  const readOnly = useContext(ReadOnlyTranscriptContext)
  const when = sentAt(at)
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

/** An address, or a run typed as code, which is matched first so that a command keeps its address as it was typed. */
const CODE_OR_URL = /`[^`\n]+`|\bhttps?:\/\/[^\s<>"'`]+/gi

/** Sentence punctuation belongs to the sentence, not to the link before it. */
const splitUrlEnd = (candidate: string): { readonly url: string; readonly suffix: string } => {
  let end = candidate.length
  while (end > 0 && /[.,;:!?]/.test(candidate[end - 1] ?? '')) end -= 1
  const pairs: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' }
  while (end > 0) {
    const close = candidate[end - 1] ?? ''
    const open = pairs[close]
    if (!open) break
    const body = candidate.slice(0, end)
    if (body.split(close).length <= body.split(open).length) break
    end -= 1
  }
  return { url: candidate.slice(0, end), suffix: candidate.slice(end) }
}

/**
 * The one exception to literal message text is a web address: it is a door,
 * so it says where it goes and opens through the desktop boundary.
 */
const linkedText = (text: string): ReactNode[] => {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(CODE_OR_URL)) {
    const start = match.index ?? cursor
    const whole = match[0] ?? ''
    if (whole.startsWith('`')) continue
    const { url, suffix } = splitUrlEnd(whole)
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    parts.push(text.slice(cursor, start))
    parts.push(
      <a
        key={`${start}-${url}`}
        className={styles.bubbleLink}
        href={url}
        title={url}
        onClick={(event) => {
          event.preventDefault()
          openExternal(url)
        }}
      >
        <ExternalIcon size={12} />
        <span>{parsed.host}{parsed.pathname === '/' ? '' : parsed.pathname}</span>
      </a>,
    )
    parts.push(suffix)
    cursor = start + whole.length
  }
  parts.push(text.slice(cursor))
  return parts
}

const FENCED = /^(`{3,})([\w+#.-]*)[^\S\n]*\n([\s\S]*?)\n\1[^\S\n]*$/gm

/**
 * Lines a message quotes, a file's or a change's, are drawn as code: the desk's own Quote and line notes write them
 * between fences, which read as noise around them. Everything else in the message stays as it was typed.
 */
const messageText = (text: string): ReactNode[] => {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(FENCED)) {
    const start = match.index, code = match[3] ?? ''
    // The line break on each side belongs to the block, not to the words around it.
    parts.push(...linkedText(text.slice(cursor, start).replace(/\n$/, '')))
    parts.push(
      <CodeBlock key={`code-${start}`} {...(match[2] === 'diff' ? { diff: code } : { output: code })} />,
    )
    cursor = start + match[0].length
    if (text[cursor] === '\n') cursor += 1
  }
  parts.push(...linkedText(text.slice(cursor)))
  return parts
}

/** Literal message text, its quoted lines aside, folded only when its rendered box exceeds twelve lines. */
const UserText = ({ text }: { text: string }) => {
  const body = useRef<HTMLDivElement>(null)
  const revealed = useContext(FindRevealContext)
  const [opened, setExpanded] = useState(false)
  const expanded = opened || revealed
  const [overflowed, setOverflowed] = useState(false)

  useLayoutEffect(() => {
    const node = body.current
    if (!node || expanded) return
    const measure = (): void => setOverflowed(node.scrollHeight > node.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [expanded, text])

  return (
    <Bubble variant="secondary">
      <BubbleContent ref={body} clampLines={12} expanded={expanded} fadeOverflow={overflowed}>
        {messageText(text)}
      </BubbleContent>
      {overflowed && (
        <Button
          variant="quiet" size="sm"
          className={styles.bubbleToggle}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show all'}
        </Button>
      )}
    </Bubble>
  )
}

const EMPTY_LEAD_SENT: readonly string[] = []
const noLeadSubscription = () => () => {}
/** Only an exact envelope recorded by the host earns the sender label. */
const useLeadSentKeys = (id: string | null): ReadonlySet<string> => {
  const store = useStore()
  const sent = useSyncExternalStore(store.lead?.subscribe ?? noLeadSubscription, () => store.lead?.state.chats.find(chat => chat.id === id)?.sent ?? EMPTY_LEAD_SENT)
  return useMemo(() => new Set(sent), [sent])
}

const UserMessage = ({ item, sentAt }: { item: UserMessageItem; sentAt?: number }) => {
  const { injections, text } = splitContextContent(item.content)
  const key = useSessionKey(), identity = key ? splitSessionKey(key) : null
  const id = identity ? `${identity.runtime}:${identity.id}` : null
  const leadKeys = useLeadSentKeys(id)
  const isLead = (block: { label: string; text: string }) =>
    isLeadMessageSource(block.label) && leadKeys.has(leadMessageKey(id ?? '', wrapContext(block.label, block.text)))
  // An adapter that peels the desk's envelope off a runtime's history leaves the block in `context`.
  const leadBlocks = [...injections, ...(item.context ?? [])].filter(isLead)
  const shown = (block: { label: string; text: string }) => !isLead(block) &&
    !(text.trim() === WALKTHROUGH_REQUEST && block.label === WALKTHROUGH_CONTEXT)
  const folded = injections.filter(shown)
  const agentContext = (item.context ?? []).filter(shown)
  const attachments = item.content.filter((part) => part.type !== 'text')
  const images = imagesOf(item)
  const singleImage = images.length === 1
  const [preview, setPreview] = useState<number | null>(null)

  // A step a button handed the agent, said as that act rather than as the person's words (`lib/app-actions`).
  const action = attachments.length === 0 && folded.length === 0 && agentContext.length === 0 && leadBlocks.length === 0 ? appAction(text) : null
  if (action) return <TranscriptMarker icon={<MergeIcon size={14} />}><span data-app-action="" title={text}>{action}</span></TranscriptMarker>

  return (
    /* `Message`'s own transcript rhythm: 12px above, 4px below — an explicit
       option rather than something `align="end"` did silently, since the
       room's `ChannelMessage` also aligns "start" and keeps a different look. */
    <Message align="end" rhythm="transcript">
      {(folded.length > 0 || agentContext.length > 0) && (
        <div style={{ alignSelf: 'stretch' }}>
          {folded.map((injection, index) => (
            <ContextInjection key={index} label={injection.label} text={injection.text} />
          ))}
          {/* Peeled off by the adapter, because the shape of the wrapper is
              the agent's, not ours. See `peelContext`. */}
          {agentContext.map((block, index) => (
            <ContextInjection
              key={`agent-${index}`}
              label={block.label}
              text={block.text}
              origin="agent"
            />
          ))}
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
      {attachments.length > images.length && (
        <div className={styles.attachments}>
          {attachments.map((part, index) => {
            if (part.type === 'image' && isRenderableImageUrl(part.url)) return null
            if (part.type === 'skill') {
              // A skill is an instruction bundle, not a file: badging it as one
              // would hide that the agent was handed a procedure to follow.
              return (
                <ComposerChip key={index} tone="brand" title={part.path}>
                  <SparkIcon size={12} />
                  {part.name}
                  <Chip tone="neutral" size="sm">Skill</Chip>
                </ComposerChip>
              )
            }
            if (part.type === 'mention') {
              return (
                <ComposerChip key={index} tone="brand" title={part.path}>
                  <FileIcon size={12} />
                  {part.name}
                </ComposerChip>
              )
            }
            // A path on the runtime's machine, or a URL the transcript will
            // not load: the name is all there is to show.
            const name =
              part.type === 'localImage'
                ? part.path.split('/').pop() ?? part.path
                : part.type === 'image'
                  ? part.name ?? 'Image'
                  : 'Image'
            return (
              <ComposerChip key={index} tone="brand" {...(part.type === 'localImage' ? { title: part.path } : {})}>
                <ImageIcon size={12} />
                {name}
              </ComposerChip>
            )
          })}
        </div>
      )}
      {leadBlocks.map((block, index) => (
        <MessageContent key={`lead-${index}`} align="end" data-lead-message="">
          <Text role="meta" ink="secondary">Sent by {block.label.slice(LEAD_MESSAGE_PREFIX.length)}</Text>
          <UserText text={leadMessageWords(block.text)} />
          <UserMessageFooter text={leadMessageWords(block.text)} at={item.startedAt ?? sentAt} />
        </MessageContent>
      ))}
      {text.length > 0 && (
        // The surface and its footer, in the same MessageContent the room's
        // own body and trouble line stand in — genuine structure, not a
        // second box. The content owns the sent message's alignment and rhythm.
        <MessageContent align="end">
          <UserText text={text} />
          <UserMessageFooter text={text} at={item.startedAt ?? sentAt} />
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
const ContextInjection = ({
  label,
  text,
  origin = 'app',
}: {
  label: string
  text: string
  origin?: 'app' | 'agent'
}) => {
  const revealed = useContext(FindRevealContext)
  const [opened, setOpen] = useState(false)
  const open = opened || revealed
  const snapshot = useSnapshot()
  // A third origin: another conversation's message, routed by the host. It
  // must never read as the user's words — the row says who sent it before it
  // says anything else. But the label alone is text anyone can type, so the
  // badge is granted only when this exact envelope appears in a team
  // channel the host itself wrote: the claim is checked against host-owned
  // state, never inferred from prose. An unverifiable lookalike renders as
  // ordinary context — failing closed loses a badge, not a boundary.
  const fromAgent =
    isAgentMessageSource(label) &&
    (() => {
      const envelope = wrapContext(label, text)
      for (const team of snapshot.teams.values()) {
        for (const entry of team.channel) {
          if (entry.kind === 'message' && entry.from.kind === 'agent' && entry.envelope === envelope) {
            return true
          }
        }
      }
      return false
    })()
  return (
    <div
      className={styles.injectionWrap}
      {...(open ? { 'data-open': '' } : {})}
      {...(fromAgent ? { 'data-peer': '' } : {})}
    >
      <Button type="button" variant="row" size="row" className={styles.injection} aria-expanded={open} onClick={() => setOpen(!open)}>
        <DisclosureChevron open={open} size="xs" />
        {fromAgent ? <TeamIcon size={12} /> : <FileIcon size={12} />}
        {fromAgent ? (
          <Text role="navigation" tone="brand">From another agent</Text>
        ) : origin === 'agent' ? 'Sent with your message' : 'Context added'}
        <Text role="meta" ink="secondary">{fromAgent ? label.replace(/^Message from /, '') : label}</Text>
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
  const headline = reasoningHeadline(item)
  const body = reasoningBody(item)
  // Nothing to read: no line. The fold it sits in already says the agent
  // was working, and while it runs the live line says "Thinking".
  if (isSilentReasoning(item)) return null
  return (
    <Row
      icon={<BrainIcon size={14} />}
      title={headline}
    >
      {body.length > 0 && (
        <Text as="div" role="prose" ink="secondary">
          {body.map((paragraph, index) => (
            <p key={index} className={styles.reasoningSummary}>
              {paragraph}
            </p>
          ))}
        </Text>
      )}
    </Row>
  )
}

/** A command's transcript sentence and the path disclosed on hover. */
const describeCommand = (
  item: CommandItem,
  root: string | undefined,
  labels: ReadonlyMap<string, string> | null,
): { readonly sentence: string; readonly path?: string } => {
  if (item.startedInBackground) return { sentence: `Started ${shellCommandOf(item.command)} in the background` }
  const first = item.actions[0]
  if (!first || item.actions.length !== 1) {
    return {
      sentence: toolSentence('command', EMPTY_SENTENCES, {
        kind: 'command',
        command: shellCommandOf(item.command),
      }),
    }
  }
  switch (first.type) {
    case 'read':
      return {
        sentence: toolSentence('read', EMPTY_SENTENCES, {
          kind: 'read',
          target: fileLabel(first.path, root, labels),
        }),
        path: relativeTo(first.path, root),
      }
    case 'listFiles':
      return {
        sentence: toolSentence('list', EMPTY_SENTENCES, {
          kind: 'list',
          ...(first.path ? { target: relativeTo(first.path, root) } : {}),
        }),
        ...(first.path ? { path: relativeTo(first.path, root) } : {}),
      }
    case 'search':
      return first.query
        ? {
            sentence: toolSentence('search', EMPTY_SENTENCES, {
              kind: 'search',
              pattern: first.query,
              ...(first.path ? { folder: relativeTo(first.path, root) } : {}),
            }),
            ...(first.path ? { path: relativeTo(first.path, root) } : {}),
          }
        : {
            sentence: toolSentence('search', EMPTY_SENTENCES),
            ...(first.path ? { path: relativeTo(first.path, root) } : {}),
          }
    case 'unknown':
      return {
        sentence: toolSentence('command', EMPTY_SENTENCES, {
          kind: 'command',
          command: shellCommandOf(item.command),
        }),
      }
  }
}

const commandPreview = (command: string | undefined, output: string | undefined): ReactNode => {
  const body = output?.trimEnd()
  if (!body && command === undefined) return null
  const lines = body?.split(/\r?\n/) ?? []
  const tail = `${lines.length > 5 ? '…\n' : ''}${lines.slice(-5).join('\n')}`
  return <CodeBlock command={command} output={tail || undefined} />
}

const Command = ({ item, root }: { item: CommandItem; root?: string }) => {
  const copyFailed = useCopyFailed()
  const labels = useContext(StepPathLabels)
  const described = describeCommand(item, root, labels)
  const snapshot = useSnapshot()
  const key = useSessionKey()
  const waiting = item.status === 'inProgress' && waitsForApproval(snapshot.approvals, key, [item])
  const folder = folderShown(item.cwd, snapshot.home, item.cwd)
  const listing = item.actions.length === 1 && item.actions[0]?.type === 'listFiles'
  const stripNamed = useContext(StripNamed)
  const stripped = !waiting && (stripNamed?.(item) ?? false)
  // A command the person declined never ran, so it never reads "Ran …" (#2440).
  const stopped = useStopped(item.id)
  const noMatches = !stopped && searchFoundNothing(item)
  const status = effectiveItemStatus(item)
  const sentence = stopped ? shellCommandOf(item.command)
    : waiting ? `Waiting for approval · ${listing ? `List files in ${folder}` : shellCommandOf(item.command)}`
    : item.status === 'declined' && item.output?.trim() === NOT_RUN_BESIDE_DECLINE ? `Not run: ${shellCommandOf(item.command)}`
    : item.status === 'declined' ? `Declined ${listing ? `to list files in ${folder}` : shellCommandOf(item.command)}`
    : listing ? `${status === 'completed' ? 'Listed' : status === 'failed' ? 'Could not list' : 'Listing'} files in ${folder}`
      : stripped ? 'Running a command'
      : item.status === 'inProgress' ? activityLabel(item) : described.sentence
  const output = item.output ? stripAnsi(item.output) : item.status === 'inProgress' ? '' : item.status === 'declined' ? '(not run)' : '(no output)'
  // The test runner prints its assertion details after the counts. Put that
  // section first on an open failure card and retain the whole report.
  const failureHeading = !stopped && !noMatches && status === 'failed' ? /^[✖ℹi]\uFE0F? failing tests:[ \t]*$/m.exec(output) : null
  const report = failureHeading && output.slice(failureHeading.index + failureHeading[0].length).trim()
    ? `${output.slice(failureHeading.index).trimEnd()}\n\n${output.slice(0, failureHeading.index).trimEnd()}`.trimEnd()
    : null
  const command = stripped ? undefined : shellCommandOf(item.command)
  return (
    <Row
      icon={<TerminalIcon size={14} />}
      title={sentence}
      hoverTitle={described.path}
      meta={
        <>
          {item.origin === 'user' && <Chip tone="neutral" size="sm">You</Chip>}
          {noMatches && <span>No matches</span>}
          {formatDuration(item.durationMs)}
        </>
      }
      status={waiting || noMatches || item.status === 'declined' ? undefined : status}
      stopped={stopped}
      preview={!stopped && item.status === 'inProgress' && !waiting ? commandPreview(command, output) : undefined}
      bareBody
    >
      <CodeBlock
        command={command}
        output={noMatches && !item.output ? 'No matches' : report ?? output}
        unfolded={report !== null}
        exitCode={stopped || noMatches ? undefined : item.exitCode}
        onCopyError={copyFailed}
      />
    </Row>
  )
}

const FileChange = ({ item, root }: { item: FileChangeItem; root?: string }) => {
  const labels = useContext(StepPathLabels)
  const snapshot = useSnapshot()
  const key = useSessionKey()
  // A write the person has not answered yet is a proposal, not a change (#2355).
  const waiting = item.status === 'inProgress' && waitsForApproval(snapshot.approvals, key, [item])
  const totals = item.changes.reduce(
    (accumulator, change) => {
      const counts = countFileChange(change)
      return {
        added: accumulator.added + counts.added,
        removed: accumulator.removed + counts.removed,
      }
    },
    { added: 0, removed: 0 },
  )
  const only = item.changes.length === 1 ? item.changes[0] : undefined
  const created = item.changes.length > 0 && item.changes.every((change) => change.kind.type === 'add')
  // A change that names no path is still one the agent reported, so it keeps
  // its row — but never as "0 files" (`ItemView` drops one still in flight).
  const target = only
    ? fileLabel(only.path, root, labels)
    : item.changes.length === 0 ? 'files' : `${item.changes.length} files`
  // Counts are shown once there are some: a write still in flight has none
  // yet, and "+0 −0" beside its spinner read as a write of nothing.
  const counted = item.changes.length > 0 && !(item.status === 'inProgress' && totals.added === 0 && totals.removed === 0)

  const said = toolSentence(created ? 'write' : 'edit', EMPTY_SENTENCES, {
    kind: created ? 'write' : 'edit',
    target,
  })
  const action = `${created ? 'create' : 'edit'} ${target}`
  return (
    <Row
      icon={<DiffIcon size={14} />}
      title={waiting ? `Wants to ${action}` : item.status === 'declined' ? `Declined to ${action}` : said}
      hoverTitle={only ? relativeTo(only.path, root) : undefined}
      meta={
        waiting || item.status === 'declined' || !counted ? undefined : <ChangeStats added={totals.added} removed={totals.removed} />
      }
      status={waiting ? undefined : item.status}
      stopped={useStopped(item.id)}
      /* One edited file opens on its diff. A created file starts folded to
         its row ("Created index.html +20 ›"): its diff is the whole file,
         and a first build of a dozen of them buried the agent's words. */
      defaultOpen={item.changes.length === 1 && !created}
      bareBody
    >
      {only ? (
        <DiffView diff={only.diff} wholeFile={wholeFileOf(only.kind.type)} inline />
      ) : (
        <div className={styles.fileList}>
          {item.changes.map((change, index) => (
            <FileEntry
              key={change.path}
              change={change}
              root={root}
              divider={index > 0}
            />
          ))}
        </div>
      )}
    </Row>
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
 * A unified diff hiding inside a tool result, wherever the vendor nested it.
 * Only named keys are trusted — a string that merely looks diff-ish is not
 * one — so an agent's structured edit result renders as a real diff instead
 * of JSON with escaped newlines.
 */
const findDiff = (value: unknown): string | null => {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findDiff(entry)
      if (found) return found
    }
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  for (const key of ['diffString', 'unifiedDiff', 'diff', 'patch']) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.includes('\n')) return candidate
  }
  for (const entry of Object.values(record)) {
    const found = findDiff(entry)
    if (found) return found
  }
  return null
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

/** The one argument worth showing beside a call's title, shortened to the repo. */
const headlineArg = (args: unknown, root: string | undefined): string | null => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null
  const record = args as Record<string, unknown>
  for (const key of ['file_path', 'path', 'filePath', 'command', 'query', 'url', 'pattern']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim().length > 0) {
      const shown = relativeTo(value, root)
      return shown.length > 64 ? `${shown.slice(0, 61)}…` : shown
    }
  }
  return null
}

/**
 * Arguments as labelled values, not a JSON dump. Structure stays visible for
 * nested values, but the common case — a path, a command, a flag — reads as
 * a sentence fragment rather than syntax.
 */
const ArgsView = ({ args, root }: { args: unknown; root?: string }) => {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return args === null || args === undefined ? null : <CodeBlock output={JSON.stringify(args, null, 2)} />
  }
  // The same test the receipt and the grouping use for "is a plan write".
  // `planOf` answers `null` for "not a plan" and `[]` for "a plan write with
  // nothing left in it" — an all-cancelled or explicitly cleared plan — and
  // an empty array is truthy in JS, so a plain `if (argTodos)` opened a
  // Checklist card with no rows in it for exactly that call.
  const argTodos = planOf(args)
  if (argTodos !== null) {
    if (argTodos.length > 0) return <PlanSteps todos={argTodos} />
    return <Note ink="muted">Cleared the plan.</Note>
  }
  const entries = Object.entries(args as Record<string, unknown>)
  if (entries.length === 0) return null
  return (
    <KeyValue variant="panel" data-role="arguments" className={styles.args}>
      {entries.map(([key, value]) => (
        <KeyValueRow key={key} variant="panel" label={<CodeText>{key}</CodeText>}>
          <CardViewport size="lines" maxHeight={132}>
            <CodeText className={styles.argValue}>
              {typeof value === 'string' ? relativeTo(value, root) : JSON.stringify(value, null, 1)}
            </CodeText>
          </CardViewport>
        </KeyValueRow>
      ))}
    </KeyValue>
  )
}

/**
 * One part of a tool's result, drawn the way its shape earns: text and image
 * parts are already what a top-level result carries, so a content array
 * found inside a `json` part recurses through this same function rather
 * than a second copy of the same two cases.
 *
 * The recognition itself — which runtime's envelope this is — is
 * `readToolResult`'s job, kept free of rendering so it can be run straight
 * over stored transcripts. This function only decides how each kind draws.
 */
/** Whether a result part draws anything at all, by the same rules `resultPartView` follows. */
const resultPartDraws = (part: ToolResultContent): boolean => {
  if (part.type === 'text') return part.text.trim() !== ''
  if (part.type === 'image') return true
  if (typeof part.value === 'string') return part.value.trim() !== ''
  const reading = readToolResult(part.value)
  if (reading.kind === 'output') return reading.text.trim() !== ''
  if (reading.kind === 'blocks') return reading.blocks.some((block) => block.type === 'image' || block.text.trim() !== '')
  return true
}

const resultPartView = (part: ToolResultContent, key: string, hasImage = false): ReactNode => {
  // Nothing to show draws nothing, in any of a result's shapes (see the
  // `{output}` case below).
  if (part.type === 'text' && part.text.trim() === '') return null
  if (part.type === 'json' && typeof part.value === 'string' && part.value.trim() === '') return null
  if (part.type === 'text' || (part.type === 'json' && typeof part.value === 'string')) {
    const text = part.type === 'text' ? part.text : String(part.value)
    const saved = /^Saved picture ([a-f0-9]{64}-[a-f0-9-]{36}) ([A-Za-z0-9_-]{1,64}) [^\n]+$/.exec(text)
    if (saved) return hasImage ? <PictureLink key={key} id={saved[1]!} name={saved[2]!} /> : <Picture key={key} id={saved[1]!} />
    return <CodeBlock key={key} output={stripAnsi(text)} />
  }
  if (part.type === 'image') {
    // An <img> only for what one can draw: a PDF in one was a broken image
    // (#79), and so was a link that declares a PDF (review, round 1).
    // Anything else is named, with its type and size.
    return <ResultImage key={key} url={part.url} mimeType={part.mimeType} />
  }
  const reading = readToolResult(part.value)
  if (reading.kind === 'blocks') {
    // Some runtimes (Claude Code's Agent tool among them) answer a call with
    // an MCP content array rather than the plain value the call produced.
    // Unwrapped, its blocks draw exactly as a top-level result would; still
    // wrapped, a person sees the array's own `"type": "text"` punctuation.
    return <Fragment key={key}>{reading.blocks.map((block, index) => resultPartView(block, `${key}-${index}`, reading.blocks.some(one => one.type === 'image')))}</Fragment>
  }
  if (reading.kind === 'command') {
    // A command's own record (Antigravity's shell tool, among others) draws
    // as the same plate a `command` step does — the exit line included,
    // through the plate's own mechanism rather than a second one here.
    const noMatches = emptySearchResult(reading.command, reading.exitCode)
    return <CodeBlock key={key} command={reading.command} output={reading.output ? stripAnsi(reading.output) : noMatches ? 'No matches' : '(no output)'}
      exitCode={noMatches ? undefined : reading.exitCode} />
  }
  // A result with nothing in it draws nothing: an empty plate under a step
  // reads as output that failed to load, when there was simply none.
  if (reading.kind === 'output' && reading.text.trim() === '') return null
  if (reading.kind === 'output') {
    // A bare `{output, isError}` pair (DeepSeek, among others): the text is
    // drawn the same way `item.error` already is, whichever it says.
    return <CodeBlock key={key} output={stripAnsi(reading.text)} />
  }
  const todos = findTodos(part.value)
  if (todos) return <PlanSteps key={key} todos={todos} />
  const diff = findDiff(part.value)
  if (diff) return <DiffView key={key} diff={diff} inline />
  // Structured output is output: the same plate as a text result.
  return <CodeBlock key={key} output={stripAnsi(readableJson(part.value))} />
}

/** A string argument with words in it, or null. */
const wordsOf = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null)

/**
 * `ask_agent`, the desk's own tool: one question this agent put to another.
 * It is not drawn as a tool call — no wire name, no server, no argument
 * names — but as the exchange it was: "Asked <agent>", by the desk's own name
 * for that agent (never a brand or a runtime id written here), opening onto
 * the question, the context sent with it, and the answer. Every one of them
 * is agent text, so each goes through `sanitizeText` before it is drawn.
 */
const AskAgentCall = ({ item }: { item: ToolCallItem }) => {
  const snapshot = useSnapshot()
  const key = useSessionKey()
  const waiting = item.status === 'inProgress' && waitsForApproval(snapshot.approvals, key, [item])
  const sentences = useMemo(() => toolSentences(snapshot.contributions), [snapshot.contributions])
  const record = typeof item.args === 'object' && item.args !== null && !Array.isArray(item.args) ? (item.args as Record<string, unknown>) : null
  const agent = snapshot.runtimes.find((runtime) => runtime.id === record?.['agent'])?.presentation.name ?? null
  const said = toolSentence(item.tool, sentences, { kind: 'ask', agent, ...(item.status === 'inProgress' ? { running: true } : {}) })
  const question = wordsOf(record?.['question'])
  const context = wordsOf(record?.['context'])
  const answer = wordsOf((item.result ?? []).flatMap((part) =>
    part.type === 'text' ? [part.text] : part.type === 'json' && typeof part.value === 'string' ? [part.value] : []).join('\n\n'))
  const pairs: readonly (readonly [string, string])[] = [
    ...(question ? [['Question', question] as const] : []),
    ...(context ? [['Context', context] as const] : []),
    ...(item.error ? [['Error', item.error] as const] : answer ? [['Answer', answer] as const] : []),
  ]
  return (
    <Row
      icon={<AskAgentIcon size={14} />}
      title={waiting ? `Waiting for approval · ${said}` : said}
      meta={formatDuration(item.durationMs)}
      status={waiting ? undefined : effectiveItemStatus(item)}
      stopped={useStopped(item.id)}
      defaultOpen={item.status === 'inProgress'}
    >
      {pairs.length === 0 ? null : (
        <KeyValue variant="panel" data-role="ask">
          {pairs.map(([label, text]) => (
            <KeyValueRow key={label} variant="panel" label={label}>
              <CardViewport size="lines" maxHeight={132}>
                <Text as="div" role="prose" className="whitespace-pre-wrap break-words">{sanitizeText(text)}</Text>
              </CardViewport>
            </KeyValueRow>
          ))}
        </KeyValue>
      )}
    </Row>
  )
}

/** The glyph for what a tool call was, not which tool it went through. */
const VERB_ICON: Record<ToolCallVerb, typeof ToolIcon> = {
  command: TerminalIcon,
  read: FileIcon,
  search: SearchIcon,
  fileChange: PencilIcon,
  toolCall: ToolIcon,
}

/**
 * A step, as a sentence.
 *
 * The wire name is what you need to write a permission rule against, so it
 * belongs inside the opened step and on the Permissions page. In the row it
 * would be a symbol where a reader wants a history, so the row says what the
 * plugin says its tool does.
 *
 * A call that carries its own description — Claude Code's shell tool asks
 * for one on every call — reads as *that* sentence, set in the text face, the
 * way the agent's own app titles the step. The command it ran is not glued
 * to the sentence: it is the first thing inside the opened row, under a
 * prompt mark, with the output beneath. A sentence in monospace with a
 * command hanging off it is a tool call dressed as a shell line, and the
 * reader learns a CLI that does not exist.
 */
const ToolCall = ({ item, root }: { item: ToolCallItem; root?: string }) => {
  const copyFailed = useCopyFailed()
  const snapshot = useSnapshot()
  const key = useSessionKey()
  const waiting = item.status === 'inProgress' && waitsForApproval(snapshot.approvals, key, [item])
  const labels = useContext(StepPathLabels)
  const sentences = useMemo(() => toolSentences(snapshot.contributions), [snapshot.contributions])
  const stopped = useStopped(item.id)
  if (item.networkAccess) {
    const site = sanitizeText(networkDestination(item.networkAccess))
    const title = waiting ? `Waiting for approval · Access ${site}`
      : item.status === 'completed' ? `Accessed ${site}`
      : item.status === 'declined' ? `Access to ${site} denied` : `Access ${site}`
    return <Row icon={<GlobeIcon size={14} />} title={title} status={waiting || item.status === 'declined' ? undefined : item.status} stopped={stopped} />
  }
  const noMatches = !stopped && searchFoundNothing(item)
  const described = describedTitle(item)
  const verb = toolCallVerb(item)
  // Null when the adapter's "tool name" was already the sentence above.
  const record =
    typeof item.args === 'object' && item.args !== null && !Array.isArray(item.args)
      ? (item.args as Record<string, unknown>)
      : null
  const path = pathArgument(item.args)
  const relativePath = path ? relativeTo(path, root) : null
  const target = path ? fileLabel(path, root, labels) : null
  const command = toolCallCommandOf(item)
  const commandRecord = item.result?.flatMap(part => {
    const reading = part.type === 'json' ? readToolResult(part.value) : null
    return reading?.kind === 'command' ? [reading] : []
  })[0]
  const recordsCommand = commandRecord !== undefined
  const resultParts = resultPartsToDraw(item.result ?? [])
  const hasImage = resultParts.some(({ part }) => part.type === 'image')
  const commandOutputParts = command ? resultParts.map(({ part }) => {
    if (part.type === 'text') return stripAnsi(part.text)
    if (part.type === 'json' && typeof part.value === 'string') return stripAnsi(part.value)
    // A shell call whose runtime wraps its output in `{output, isError}`:
    // the output belongs inside the command's own plate, not in a second box.
    if (part.type === 'json') {
      const reading = readToolResult(part.value)
      if (reading.kind === 'output') return stripAnsi(reading.text)
    }
    return null
  }) : undefined
  const commandOutput = commandOutputParts && commandOutputParts.length > 0
    && commandOutputParts.every((part): part is string => part !== null)
    ? commandOutputParts.join('\n')
    : undefined
  const pattern = [record?.['pattern'], record?.['query']].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  )
  // A plan tool is said as the plan it set, whatever the agent calls it —
  // `planOf`, the one reading of "did this call write to the plan", so this
  // sentence and the Tasks panel can never disagree about a call that
  // cleared the plan (`{todos: []}`) or wrote it under a different key.
  const plans = planOf(item.args) !== null
  const detail: ToolSentenceDetail | undefined = (() => {
    if (plans) return { kind: 'plan' }
    switch (verb) {
      case 'read':
        return target ? { kind: 'read', target } : undefined
      case 'search':
        return pattern
          ? {
              kind: 'search',
              pattern,
              ...(relativePath ? { folder: relativePath } : {}),
            }
          : undefined
      case 'fileChange':
        if (!target) return undefined
        return { kind: 'fileChange', target }
      case 'command':
        return command ? { kind: 'command', command: shellCommandOf(command) } : undefined
      case 'toolCall':
        return undefined
    }
  })()
  // A command still going, or still asking, has not run: the same words a command step uses.
  const said = detail?.kind === 'command' && (stopped || item.status === 'inProgress')
    ? stopped || waiting ? detail.command : `Running ${detail.command}`
    : toolSentence(item.tool, sentences, detail)
  // An identifier that only repeats the sentence's own verb — an agent's
  // bare `read` under "Read README.md", its `bash` under the command, its
  // plan tool under "Updated the plan" — is dropped. Any other name stays,
  // because a person writes a permission rule against it: a plugin's
  // `read_file` or `search_text` keeps its row.
  const bare = bareToolName(item.tool).toLowerCase()
  const saysOnlyTheVerb =
    detail?.kind === 'plan' ||
    (detail?.kind === 'read' && bare === 'read') ||
    (detail?.kind === 'command' && SHELL_TOOLS.test(bare) && /^[a-z]+$/.test(bare))
  const wire = saysOnlyTheVerb ? null : wireNameOf(item.tool)
  // An MCP tool's server is the one word that says whose tool ran.
  const recordedLabel = transcriptToolTitle(item, described ?? said)
  const declinedCommand = detail?.kind === 'command' && item.status === 'declined'
  const notRun = item.status === 'declined' && item.result?.length === 1 && item.result[0]?.type === 'text' && item.result[0].text === NOT_RUN_BESIDE_DECLINE
  const label = notRun ? `Not run: ${detail?.kind === 'command' ? detail.command : recordedLabel}`
    : declinedCommand ? `Declined ${detail.command}`
    : waiting ? `Waiting for approval · ${recordedLabel}` : recordedLabel
  // A call the lookup has no grammar for carries no object in its sentence,
  // so its one telling argument — the page, the query — stands beside it.
  const argument = !described && !detail ? headlineArg(item.args, root) : null
  const headline = argument && !label.includes(argument.split('/').pop() ?? argument) ? argument : null
  const change = verb === 'fileChange' ? editOf(item) : null
  const counted = change ? countFileChange(change) : null
  // An edit in flight shows its name and its spinner; "+0 −0" waits for counts.
  const counts = counted && !(item.status === 'inProgress' && counted.added === 0 && counted.removed === 0) ? counted : null
  const Icon = plans ? PlanIcon : VERB_ICON[verb]
  const readsInFull =
    detail?.kind === 'read' && record !== null && Object.keys(record).every((key) => PATH_KEYS.includes(key))
  const argsShown = !(recordsCommand || readsInFull) && typeof item.args === 'object' && item.args !== null
    && (Array.isArray(item.args) || Object.keys(item.args).length > 0)
  const resultsShown = !(planOf(item.args) !== null && effectiveItemStatus(item) !== 'failed')
    && resultParts.some(({ part }) => resultPartDraws(part))
  /* A step with nothing to show under it does not offer to open: an opened
     card with an empty body reads as something that failed to load. */
  const bodyEmpty = !wire && !item.error && !change && !command && !argsShown && !resultsShown
  const pluginCall = deskToolOf(item) !== null || (item.source.kind === 'mcp' && Boolean(item.source.pluginId))

  return (
    <Row
      icon={<Icon size={14} />}
      title={
        headline ? (
          <>
            {label}
            <Text role="muted" ink="muted" className={styles.headline}>{headline}</Text>
          </>
        ) : (
          label
        )
      }
      hoverTitle={relativePath ?? (item.source.kind === 'mcp' ? label : undefined)}
      meta={
        noMatches ? <span>No matches</span> : counts ? (
          <ChangeStats added={counts.added} removed={counts.removed} />
        ) : (
          formatDuration(item.durationMs)
        )
      }
      status={waiting || declinedCommand || notRun || noMatches ? undefined : effectiveItemStatus(item)}
      stopped={stopped}
      // Plugin details and file inspection stay behind the row, including during a turn.
      defaultOpen={!pluginCall && (change ? change.kind.type !== 'add' : item.status === 'inProgress' && verb !== 'command' && !command && !commandRecord && !isInspectionVerb(verb))}
      preview={!stopped && item.status === 'inProgress' && !waiting && !item.error && (command || commandRecord)
        ? commandPreview(command ? shellCommandOf(command) : commandRecord?.command,
          commandOutput ?? (commandRecord?.output === undefined ? undefined : stripAnsi(commandRecord.output)))
        : undefined}
      bareBody={Boolean(change) || Boolean(command) || recordsCommand}
    >
      {bodyEmpty ? null : (<>
      {/* A plain wrapper, not `Text` itself: `Text` owns `data-role` for its
          own role, so a second meaning of the attribute has to sit outside it. */}
      {wire && (
        <div data-role="wire-name" className={styles.wire}>
          <Text as="span" role="meta">
            <CodeText>{wire}</CodeText>
          </Text>
        </div>
      )}
      {item.error ? (
        <CodeBlock output={stripAnsi(item.error)} />
      ) : change ? (
        <DiffView diff={change.diff} wholeFile={wholeFileOf(change.kind.type)} inline />
      ) : (
        <>
          {/* A shell call opens onto the command it ran, the way a command
              step does; every other call lists its arguments. The
              description is the row's title and the background flag is the
              panel's business, so neither is repeated here as a field. */}
          {command ? (
            <CodeBlock
              command={shellCommandOf(command)}
              output={commandOutput !== undefined && commandOutput.trim() === '' ? (item.status === 'inProgress' ? undefined : '(no output)') : commandOutput}
              onCopyError={copyFailed}
            />
          ) : recordsCommand || readsInFull ? null : (
            // A result that is its own command record already opens onto the
            // command it ran; its arguments would only say it again, with the
            // absolute folder it ran in beside it. So would a read whose only
            // argument is the file the title already names.
            <ArgsView args={item.args} root={root} />
          )}
          {/* A plan write that went through already shows the plan it wrote;
              the agent's echo of it ("Updated todo list: …") says it twice. */}
          {commandOutput === undefined &&
            !(planOf(item.args) !== null && effectiveItemStatus(item) !== 'failed') &&
            resultParts.map(({ part, index }) => resultPartView(part, String(index), hasImage))}
        </>
      )}
      </>)}
    </Row>
  )
}

const ACTION_LABEL: Record<string, string> = {
  spawn: 'Started a sub-agent',
  send: 'Sent to a sub-agent',
  wait: 'Waiting on a sub-agent',
  cancel: 'Cancelled a sub-agent',
}

const Subagent = ({ item }: { item: SubagentItem }) => {
  const store = useStore()
  const readOnly = useContext(ReadOnlyTranscriptContext)
  // Names and descriptions are agent output, including when an ordinary
  // delegation tool supplied them. Keep the handle raw only for identity.
  const members = item.members.map(member => ({
    ...member, nickname: sanitizeText(member.nickname ?? member.sessionId.slice(0, 8)),
  }))
  // The sub-agent is the same agent's conversation; opening it needs that
  // runtime named, not the active one (see AppStore.openSession).
  const session = useActiveSession()
  const title =
    ACTION_LABEL[item.action] ??
    `Sub-agent ${item.action}`

  return (
    <Row
      icon={<SubagentIcon size={14} />}
      title={
        members.length === 1
          ? `${title}: ${members[0]?.nickname ?? 'agent'}`
          : `${title} · ${members.length}`
      }
      // What it ran on and what it cost, where the runtime says. A delegation
      // has its own model and its own bill; those are the two facts that make
      // it not a tool row, and the row header is where they belong.
      meta={
        [item.model, item.usage && item.usage.totalTokens > 0 ? `${formatTokensWithFloor(item.usage)} tokens` : null]
          .filter(Boolean)
          .join(' · ') || undefined
      }
      status={item.status}
      stopped={useStopped(item.id)}
      defaultOpen={item.status === 'inProgress'}
    >
      {item.prompt && <CodeBlock output={sanitizeText(item.prompt)} />}
      {item.members.length > 0 && (
        <div className={styles.fileList}>
          {members.map((member) => {
            if (readOnly) return <Text key={member.sessionId} role="muted">{member.nickname ?? member.sessionId.slice(0, 8)}</Text>
            // A child with a conversation of its own can be opened; one whose
            // id is only the handle of the call that spawned it cannot, and a
            // button that fails after the press is worse than a row.
            const openable = member.openable !== false
            return (
              <Button
                key={member.sessionId}
                type="button"
                variant="quiet" size="content" className={styles.fileHeader}
                {...(openable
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
                  {member.nickname ?? member.sessionId.slice(0, 8)}
                </Text>
                {member.role && <Chip tone="neutral" size="sm">{capitalize(member.role)}</Chip>}
                {member.state && <Chip tone="neutral" size="sm">{MEMBER_STATE_WORDS[member.state] ?? capitalize(member.state)}</Chip>}
                {member.usage && member.usage.totalTokens > 0 && (
                  <Chip
                    tone="neutral" size="sm"
                    {...(member.usage.outputExact === false
                      ? { title: 'At least this much: the child was still streaming when its last count was taken.' }
                      : {})}
                  >
                    {formatTokensWithFloor(member.usage)} tokens
                  </Chip>
                )}
              </Button>
            )
          })}
        </div>
      )}
    </Row>
  )
}

const WebSearch = ({ item }: { item: WebSearchItem }) => (
  <Row
    icon={<GlobeIcon size={14} />}
    title={toolSentence('web_search', EMPTY_SENTENCES, { kind: 'webSearch', query: item.query })}
    status={item.status}
  />
)

/**
 * An agent's proposed plan. It arrives as the agent's own Markdown — a title,
 * headed sections, lists, code — so it is drawn as Markdown, not split into
 * lines and dressed as a to-do list: a heading read as a step still to do is
 * neither a heading nor a step.
 */
const Plan = ({ item }: { item: PlanItem }) => (
  <Row icon={<PlanIcon size={14} />} title="Plan" defaultOpen>
    <Markdown text={item.text} />
  </Row>
)

/**
 * A line across the column with a word in it: where a conversation was
 * summarised, where a review began or ended. The rules are the system's
 * separator, the one the work fold's own head runs out to.
 */
export const TranscriptMarker = ({ children, icon, strong = false }: { children: ReactNode; icon?: ReactNode; strong?: boolean }) => (
  <div className={styles.marker}>
    <Separator className={styles.markerLine} />
    {icon}
    {strong ? <Text role="row" align="center">{children}</Text> : <Text role="meta">{children}</Text>}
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
 * resets, and the link to the other conversation of a handoff. The words are
 * `CARRY_ON_MARKER`'s, which the phone says too.
 */
const CarryOn = ({ item }: { item: CarryOnItem }) => {
  const store = useStore()
  const readOnly = useContext(ReadOnlyTranscriptContext)
  const text = carryOnMarker(item, (at) => formatReset(at) ?? '')
  const link = item.link && text.link && !readOnly ? item.link : null
  const icon = item.phase === 'waiting' || item.phase === 'resumed'
    ? <ClockIcon size={14} />
    : item.phase === 'stopped' || item.phase === 'exhausted'
      ? <AlertIcon size={14} />
      : <HandoffIcon size={14} />
  return (
    <div data-carry-on={item.phase}>
      <TranscriptMarker icon={icon} strong>{sanitizeText(text.headline)}</TranscriptMarker>
      {(text.detail || link) && (
        <Text as="div" role="meta" align="center">
          {text.detail && sanitizeText(text.detail)}
          {text.detail && link && ' '}
          {link && (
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
          )}
        </Text>
      )}
    </div>
  )
}

const Compaction = (_: { item: CompactionItem }) => (
  <TranscriptMarker>Earlier messages were summarised to free up context</TranscriptMarker>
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
  if (item.kind === 'agentBrief') return (
    <Row icon={<InfoIcon size={14} />} title="Agent brief">
      <Markdown text={sanitizeText(item.text)} document />
    </Row>
  )
  const unconfirmed = item.kind === QUEUED_SEND_UNCONFIRMED
  if (!unconfirmed && item.kind && item.kind !== SERVER_PERMISSION_ENDED && surfaceFor(snapshot.noticePolicy, item.kind) === null) return null
  const text = sanitizeText(snapshot.home ? item.text.split(`${snapshot.home}/`).join('~/') : item.text)
  const textLayout = unconfirmed ? 'whitespace-pre-wrap' : undefined
  const count = item.count && item.count > 1 ? ` ×${item.count}` : ''
  if (item.kind === 'git:outside') return <Banner tone="warning">{text}{count}</Banner>
  const long = text.length > 180 || text.split('\n').length > 4
  const warning = unconfirmed || item.kind === 'conversation:warning' || item.kind === 'runtime:warning'
  // Kind, never a phrase in authored text, decides which notices are housekeeping.
  const neutral = !item.kind || item.kind === 'conversation:compacted' || item.kind === 'conversation:rerouted'
  if (long && neutral) return <Row icon={<InfoIcon size={14} />} title="Recorded note" meta={count}>
    <Note>{text}</Note>
  </Row>
  if (long && warning) {
    const firstLine = text.split('\n')[0]?.trim()
    const summary = firstLine && firstLine.length <= 180 ? firstLine : null
    const label = unconfirmed ? summary ?? 'Queued message unconfirmed' : `Runtime warning${summary ? `: ${summary}` : ''}`
    const details = unconfirmed && summary ? text.slice(summary.length).replace(/^\n\n/, '') : text
    return <>
      <Note tone="warn" icon={<AlertIcon size={14} />} action={<Button variant="link" size="inline-link" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>{expanded ? 'Hide details' : 'Show details'}</Button>}>
        {label}{count}
      </Note>
      {expanded && <Note id={detailsId} tone="warn" className={textLayout}>{details}</Note>}
    </>
  }
  return <Note ink={warning ? 'secondary' : 'muted'} tone={warning ? 'warn' : undefined} className={textLayout} icon={warning ? <AlertIcon size={14} /> : <InfoIcon size={12} className={styles.noticeIcon} />}>
    {text}{count}
  </Note>
}

const Review = ({ item }: { item: ReviewItem }) => (
  <TranscriptMarker>{item.phase === 'entered' ? `Started review: ${item.review}` : 'Finished review'}</TranscriptMarker>
)

const ErrorRow = ({ item }: { item: ErrorItem }) => (
  <ActionError>{item.message}</ActionError>
)

const ImageRow = ({ item }: { item: ImageItem }) => (
  <Row
    icon={<ImageIcon size={14} />}
    title={item.generated ? 'Generated an image' : item.path.split('/').pop() ?? 'Image'}
  />
)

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
  const reveal = useFindReveal(useMemo(() => [item], [item]))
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
        return bareToolName(item.tool) === 'ask_agent' ? <AskAgentCall item={item} /> : <ToolCall item={item} root={root} />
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

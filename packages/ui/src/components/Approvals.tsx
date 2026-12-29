import { escapeControls, terminalInputShown } from '../lib/escape-controls'
import { TYPED_THROUGH_MS, TYPING, useApprovalKeys } from './use-approval-keys'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'

import { declinedWithReason, networkDestination, splitSessionKey, TYPED_ANSWER_MAX, type ActionSentencePart, type Approval, type ApprovalOption } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { useAnswersApprovalKeys, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { wholeFileOf, DiffView } from '../editor'
import { boardToolPhrase, toolSentences } from '../lib/tool-names'
import { approvalChoiceOrder } from '../lib/approval-order'
import { boardToolLabel, boardToolNamedBy, boardToolNote, boardToolPlacement, offersPermanentGrant, permissionSummary } from '../lib/board-tool-note'
import { folderShown } from '../lib/projects'
import { relativeTo } from '../lib/paths'
import { OUTSIDE, requestReach, type RequestReach } from '../lib/request-reach'
import { AlertIcon, CheckAllIcon, CheckIcon, CrossIcon, FileIcon, PaperclipIcon } from './Icons'
import {
  ApprovalChoiceHint,
  ApprovalCode,
  ApprovalDialog,
  ApprovalFilePath,
  ApprovalMeta,
  ApprovalPermissionList,
  ApprovalQuestionText,
  ApprovalReason,
  Button,
  CodeText,
  FaultBoundary,
  ComposerChip,
  ComposerChips,
  DisclosureChevron,
  ImageAttachmentDropHint,
  ImageAttachmentPreview,
  ImageAttachmentTiles,
  Input,
  Text,
  pressRefused,
  type ApprovalDialogAction,
} from '../design'
import styles from './Approvals.module.css'
import { sanitizeText } from '../lib/sanitize'
import { useBrowserHandoffsShown } from '../lib/browser-handoff-shown'
import { AnswerFilePicker } from './AnswerFilePicker'
import { answerSendBlocked, submitQuestionAnswer, useAnswerDraft } from './answer-draft'
import { ImageAttachmentPicker, useImageAttachments, workspaceFileAttachment } from './ImageAttachments'

/** The glyph for an answer: yes, yes-and-keep-saying-yes, no. */
const INTENT_ICON = {
  approve: <CheckIcon size={13} />,
  alternative: <CheckIcon size={13} />,
  approveAlways: <CheckAllIcon size={13} />,
  deny: <CrossIcon size={13} />,
  cancel: <CrossIcon size={13} />,
} as const

/**
 * The approval dialog.
 *
 * One dialog for every approval kind and every runtime, because the protocol
 * already normalised them. Keyboard-first: an approval interrupts what the user
 * was doing, so answering it should not require reaching for the mouse.
 */

/** Where a key belongs to the field, not to an approval. */

const titles = (agent: string): Record<Approval['type'], string> => ({
  command: 'Run this command?',
  fileChange: 'Apply these changes?',
  permission: 'Grant additional access?',
  userInput: `${agent} has a question`,
  elicitation: 'A tool needs some information',
})

/** The dialog's title for a command approval, which depends on what is being approved. */
const commandTitle = (approval: Extract<Approval, { type: 'command' }>): string =>
  approval.kind === 'stdin' ? 'Send this input to the running command?' : 'Run this command?'

/**
 * Where a command runs, the way the rest of the app names a folder: the
 * project's short name, or a home-shortened path, with the full path one
 * hover away. In the interface's own type — a folder is a place, and only
 * the command itself is set as code.
 */
const FolderMeta = ({ cwd, home, project, outside }: { cwd: string; home: string | null; project: string | null; outside: boolean }) => (
  <ApprovalMeta label={outside ? `${OUTSIDE.toLowerCase()}, in` : 'in'} kind="folder" title={escapeControls(cwd, { keepLayout: false })}>
    {escapeControls(folderShown(cwd, home, project), { keepLayout: false })}
  </ApprovalMeta>
)

/** How many folders or hosts a card names before it counts the rest. */
const REACH_LISTED = 6

/** One of the card's labelled lists: folders or hosts the request covers. Nothing for an empty one. */
const ReachList = ({ label, entries }: { label: string; entries: readonly string[] }) => entries.length === 0 ? null : (
  <>
    <Text role="muted" as="div">{label}</Text>
    <ApprovalPermissionList>
      {entries.slice(0, REACH_LISTED).map((entry) => <li key={entry}>{entry}</li>)}
      {entries.length > REACH_LISTED && <li key="">and {entries.length - REACH_LISTED} more</li>}
    </ApprovalPermissionList>
  </>
)

/** What the request names outside the project and on the network. An absent list promises nothing. */
const ReachRows = ({ reach }: { reach: RequestReach }) => (
  <>
    <ReachList label={OUTSIDE} entries={reach.outside} />
    <ReachList label="Network" entries={reach.network} />
  </>
)

/** The line a permission asks to run, as code, with anything invisible in it made visible. */
const PermissionCommand = ({ line }: { line: string }) => {
  const shown = escapeControls(line, { keepLayout: true })
  return (
    <>
      <ApprovalCode className={styles.command}>{sanitizeText(shown)}</ApprovalCode>
      {shown !== line && <ApprovalReason className={styles.reason}>Control and invisible characters are shown as escapes.</ApprovalReason>}
    </>
  )
}

/**
 * A permission's title, when its facts or its browser question carry the
 * detail: a tool's wire name in words, and a file it names relative to the
 * conversation's folder. The file's full path is in the card once, as its
 * File fact; four edits to one file under four whole paths read alike and
 * buried the name that tells them apart (blind test K27).
 */
const permissionTitle = (
  approval: Extract<Approval, { type: 'permission' }>,
  folder: string | null,
  sentences: ReadonlyMap<string, string>,
): string => {
  if (approval.browser) return approval.summary
  let title = permissionSummary(approval.summary, sentences)
  for (const fact of approval.facts ?? []) {
    if (!folder || !/^File( \d+)?$/.test(fact.label)) continue
    const shown = relativeTo(fact.value, folder)
    if (shown !== fact.value) title = title.split(fact.value).join(shown)
  }
  return title
}

/** A summary that is only the line again — Claude Code's is the line in backticks — says nothing the code does not. */
const repeatsLine = (summary: string, line: string): boolean =>
  summary.trim().replace(/^`([\s\S]*)`$/, '$1').trim() === line.trim()

const CommandBody = ({ approval, home, project, reach }: {
  approval: Extract<Approval, { type: 'command' }>
  home: string | null
  project: string | null
  reach: RequestReach
}) =>
  approval.kind === 'stdin' ? (
    // Input to a program that is already running: the text goes first,
    // because it is the thing being approved, and the command it goes to is
    // the context. Codex 0.153.0 asks this for a terminal the agent left
    // running; read as a command to run it said "(unknown command)".
    <>
      {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
      <ApprovalCode className={styles.command}>{terminalInputShown(approval.input ?? '')}</ApprovalCode>
      <ApprovalMeta label="to">{approval.command}</ApprovalMeta>
      {approval.cwd && <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
      <ReachRows reach={reach} />
    </>
  ) : (
    <>
      {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
      <ApprovalCode className={styles.command}>{approval.command}</ApprovalCode>
      {approval.cwd && <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
      <ReachRows reach={reach} />
    </>
  )

const FileChangeBody = ({ approval, reach }: { approval: Extract<Approval, { type: 'fileChange' }>; reach: RequestReach }) => (
  <>
    {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
    {/* Above the diffs, where a long one cannot push it out of view. */}
    <ReachRows reach={reach} />
    {approval.changes.length === 0 && (
      <ApprovalReason className={styles.reason}>The runtime wants to write changes to disk.</ApprovalReason>
    )}
    {approval.changes.map((change) => (
      <div key={change.path} className={styles.fileBlock}>
        <ApprovalFilePath className={styles.filePath}>{change.path}</ApprovalFilePath>
        <DiffView diff={change.diff} wholeFile={wholeFileOf(change.kind.type)} />
      </div>
    ))}
  </>
)

/**
 * A plugin step's sentence as the host built it: the plugin's own words as text, and each value filled in from the
 * call — what the agent asked for — set apart as a value, so an argument can never read as part of the plugin's words.
 */
const StepSentence = ({ parts }: { parts: readonly ActionSentencePart[] }) => <>
  {parts.map((part, index) => 'text' in part
    ? <span key={index}>{sanitizeText(part.text)}</span>
    : part.missing
      ? <span key={index} data-step-value="missing">{sanitizeText(part.value)}</span>
      : <CodeText key={index} data-step-value={sanitizeText(part.name)} title={sanitizeText(part.name)}>{sanitizeText(part.value)}</CodeText>)}
</>

/**
 * A step's value that its card shows cut short or folded onto one line: the short form, and a control that opens every
 * character of it — what runs is what the person can read before they allow it.
 */
const ExpandableFact = ({ label, value, full, subject = 'value' }: { label: string; value: string; full: string; subject?: string }) => {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <div>
    <ApprovalMeta label={label} wrap>{value}</ApprovalMeta>
    <Button variant="ghost" size="xs" aria-expanded={open} aria-controls={id} onClick={() => setOpen(shown => !shown)}>
      <DisclosureChevron open={open} size="xs" />{`${open ? 'Hide' : 'Show'} the full ${subject}`}
    </Button>
    {open && <ApprovalCode id={id} aria-label={`${label}, in full`}>{sanitizeText(full)}</ApprovalCode>}
  </div>
}

const PermissionBody = ({ approval, hideSummary = false, sentences, home, project, reach }: {
  approval: Extract<Approval, { type: 'permission' }>
  hideSummary?: boolean
  /** The desk tools' own titles, so a desk tool is named the way its transcript row names it. */
  sentences: ReadonlyMap<string, string>
  home: string | null
  project: string | null
  reach: RequestReach
}) => {
  if (approval.networkAccess) return (
    <ApprovalReason className={styles.reason}>The agent’s command wants to reach this site, but the sandbox blocked it.</ApprovalReason>
  )
  // A shell line to run is shown as one, where it runs beneath it, as a
  // command approval shows it.
  const line = approval.asks === 'command' ? approval.command : undefined
  return <>
    {/* A browser site question's summary is its title already (`docs/browser-control.md`). */}
    {/* A plugin's step leads with its sentence, filled from the plugin's own words, above the facts it names. */}
    {approval.asks === 'action' && <ApprovalReason className={styles.reason}>
      {approval.step?.parts?.length ? <StepSentence parts={approval.step.parts} /> : sanitizeText(approval.summary)}
    </ApprovalReason>}
    {!hideSummary && approval.asks !== 'action' && !approval.facts?.length && !approval.browser && !(line !== undefined && repeatsLine(approval.summary, line)) &&
      <ApprovalReason className={styles.reason}>{permissionSummary(approval.summary, sentences)}</ApprovalReason>}
    {line !== undefined && <PermissionCommand line={line} />}
    {line !== undefined && approval.cwd && <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
    {/* Why the agent is asking, when it said. The summary is the tool it wants
        to run; a decision needs the sentence under it — "the file is outside
        the workspace" is the part that answers allow or reject. */}
    {approval.facts?.map(fact => {
      const value = sanitizeText(fact.value), label = sanitizeText(fact.label)
      // A plugin step's fact is keyed by its argument's own name: two that read alike are still two.
      const key = fact.key ? `key:${fact.key}` : `label:${fact.label}`
      if (approval.asks !== 'action' && fact.label === 'Command') return <ApprovalCode key={key}>{value}</ApprovalCode>
      if (fact.label === 'Expression' && approval.browser?.kind === 'browser') {
        return <div key={key}><ApprovalReason>{label}</ApprovalReason><ApprovalCode>{value}</ApprovalCode></div>
      }
      if (fact.full !== undefined) return <ExpandableFact key={`${approval.id}:${key}`} label={label} value={value} full={fact.full}
        subject={approval.browser?.kind === 'browser' && fact.label === 'Page' ? 'address' : 'value'} />
      return <ApprovalMeta key={key} label={label} title={value} wrap>{value}</ApprovalMeta>
    })}
    {approval.reason && <ApprovalReason className={styles.reason}>{sanitizeText(approval.reason)}</ApprovalReason>}
    {reach.filesystem.length > 0 && (
      <>
        <Text role="muted" as="div">Filesystem</Text>
        <ApprovalPermissionList>
          {reach.filesystem.map((path) => <li key={path}>{path}</li>)}
        </ApprovalPermissionList>
      </>
    )}
    <ReachRows reach={reach} />
  </>
}

/**
 * The questions, each with its choices and, where the agent takes one, a
 * field for a typed answer under them. For a single answer, typing and
 * choosing replace each other (the parent clears one as the other is set);
 * for several, the typed answer is one more beside the chosen.
 *
 * Enter in a field sends the card when it holds only that one question, and
 * something is typed; with several questions, Enter would send the others
 * unanswered, so it does nothing. Escape in a field with words in it only
 * leaves the field, so a slip of the key never throws the words away: a
 * second Escape, or one in an empty field, dismisses as anywhere else.
 */
const UserInputBody = ({
  approval,
  answers,
  typed,
  onAnswer,
  onType,
  onSend,
}: {
  approval: Extract<Approval, { type: 'userInput' }>
  answers: Record<string, string[]>
  typed: Record<string, string>
  onAnswer: (questionId: string, optionId: string) => void
  onType: (questionId: string, text: string) => void
  onSend: () => void
}) => (
  <>
    {approval.questions.map((question) => (
      <div key={question.id} className={styles.question}>
        <ApprovalQuestionText>{question.question}</ApprovalQuestionText>
        <div className={styles.choices}>
          {question.options.map((option) => (
            <Button
              key={option.id}
              type="button" variant="choice" size="row" className={styles.choice}
              {...(answers[question.id]?.includes(option.id) ? { 'data-selected': '' } : {})}
              onClick={() => onAnswer(question.id, option.id)}
            >
              <span>
                {option.label}
                {option.description && (
                  <ApprovalChoiceHint className={styles.choiceHint}>{option.description}</ApprovalChoiceHint>
                )}
              </span>
            </Button>
          ))}
          {question.text && (
            <Input
              data-slot="approval-typed-answer"
              aria-label={`${question.question} — ${question.options.length > 0 ? 'your own answer' : 'your answer'}`}
              placeholder={question.options.length > 0 ? 'Type your own answer' : 'Type your answer'}
              maxLength={TYPED_ANSWER_MAX}
              spellCheck
              value={typed[question.id] ?? ''}
              onChange={(event) => onType(question.id, event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                const field = event.currentTarget
                if (event.key === 'Escape' && field.value !== '') {
                  event.preventDefault()
                  field.blur()
                  // Back to the card, so the next Escape is the card's.
                  field.closest<HTMLElement>('[role="dialog"], [data-slot="approval-card"]')?.focus()
                } else if (event.key === 'Enter' && !event.repeat && approval.questions.length === 1 && field.value.trim() !== '') {
                  event.preventDefault()
                  onSend()
                }
              }}
            />
          )}
        </div>
      </div>
    ))}
  </>
)

/** The reason typed for a deny still on its way, by request: a request that comes back brings its words with it. */
const unsentReasons = new WeakMap<AppSnapshot['approvals'][number], string>()

interface ApprovalsProps {
  requester?: { name: string; mark?: ReactNode; open: () => void }
  /** Told when the request in front cannot be drawn, and when it can again. */
  onFault?: (held: boolean) => void
  /** Gateway questions are rendered in the conversation's existing dock. */
  gatewayOnly?: boolean
  placement?: 'overlay' | 'docked'
  /** Docked only: explicitly transfer focus when replacing a focused control. Inline chat leaves this false. */
  takeFocus?: boolean
}

/**
 * Rendered inside a pane, for that pane's conversation only: an approval
 * belongs to the agent that asked, and the dialog sits over its transcript so
 * there is never a question of which conversation is asking. Keyboard
 * shortcuts answer only in the focused pane — two agents asking at once must
 * not share one Escape key.
 *
 * `placement="docked"` draws the same question as an inline card rather than
 * over the pane — the room's own use, where the thread belongs to everyone
 * in it and stays readable while one member waits. A
 * docked card traps nothing, so its keys are its own: they answer only from
 * inside the card, never from a field anywhere else in the window. It takes
 * focus only with an explicit `takeFocus`; the room keeps its composer
 * visible and leaves that false. For a caller replacing a focused composer,
 * a key already on its way from that sentence is not an answer (`TYPED_THROUGH_MS`).
 */
export const Approvals = ({ placement = 'overlay', takeFocus = false, requester, onFault, gatewayOnly = false }: ApprovalsProps = {}) => {
  const { approvals } = useSnapshot()
  const key = useSessionKey()
  /* The focused pane, or the main area's while a side panel holds the focus (#2382). */
  const focused = useAnswersApprovalKeys()
  const handoffsShown = useBrowserHandoffsShown()
  const mine = useMemo(
    () => approvals.filter((entry) => {
      if (entry.key !== key) return false
      // A hand-off is answered in the Browser pane, where the page is, while
      // that pane is on screen; anywhere else it is this card.
      if (entry.approval.type === 'permission' && entry.approval.browser?.kind === 'handoff' && handoffsShown.has(entry.approval.id)) return false
      const gateway = entry.approval.type === 'permission' && entry.approval.gateway === true
      return gatewayOnly ? gateway : placement === 'overlay' ? !gateway : true
    }),
    [approvals, key, gatewayOnly, placement, handoffsShown],
  )
  /* Until when a key reaching a card that took the focus mid-sentence is
     still the sentence's. Focus alone cannot tell the two apart — the
     keystroke in flight lands on the card exactly as a deliberate one does —
     so this is the one window it cannot close; a press on the card itself
     is deliberate and closes it at once. Both times are kept outside the
     card, so one drawn in place of a card that broke knows them too. */
  const typedThrough = useRef(0)
  /* When the person last typed into a field: a dialog can open in the middle of
     any sentence, not only the composer's. */
  const lastTyped = useRef(0)
  useEffect(() => {
    const typing = (event: KeyboardEvent): void => {
      if (event.key.length !== 1) return
      const now = Date.now()
      if (event.target instanceof Element && event.target.closest(TYPING)) lastTyped.current = now
      // The sentence goes on in the moment between one card and the next, where no card is up to see its keys.
      if (now < typedThrough.current) typedThrough.current = now + TYPED_THROUGH_MS
    }
    window.addEventListener('keydown', typing, true)
    return () => window.removeEventListener('keydown', typing, true)
  }, [])
  const request = mine[0]
  /* A request that cannot be drawn is still a request: it keeps its turn in
     the queue, and nothing on it answers. Since it cannot be refused either,
     the composer's Stop is the one way on, so the card keeps clear of it. */
  return (
    <FaultBoundary part="approval" subject={request && `${key}:${request.approval.id}`} content={request} onFault={onFault} fallback={({ label, again }) => request && (
      <ApprovalDialog
        title="This request couldn’t be shown."
        icon={<AlertIcon />}
        queue={mine.length > 1 ? `1 of ${mine.length}` : undefined}
        focused={placement === 'docked' ? takeFocus : focused}
        focusKey={request.approval.id}
        actions={[{ id: 'again', label, placement: 'safe', onSelect: again }]}
        placement={placement}
        clearComposer
      >{requester && <Requester {...requester} />}</ApprovalDialog>
    )}>
      <ApprovalCard placement={placement} takeFocus={takeFocus} requester={requester} mine={mine} focused={focused} typedThrough={typedThrough} lastTyped={lastTyped} />
    </FaultBoundary>
  )
}

/** Who asks, where the card stands among several agents. */
const Requester = ({ name, mark, open }: NonNullable<ApprovalsProps['requester']>) => (
  <ApprovalMeta label={mark ? <>{mark}<span className="sr-only">From</span></> : 'From'} kind="person"><Text>{sanitizeText(name)}</Text><Button variant="link" size="inline-link" onClick={open}>Open conversation</Button></ApprovalMeta>
)

const ApprovalCard = ({ placement, takeFocus, requester, mine, focused, typedThrough, lastTyped }: Required<Pick<ApprovalsProps, 'placement' | 'takeFocus'>> & Pick<ApprovalsProps, 'requester'> & {
  readonly mine: AppSnapshot['approvals']
  readonly focused: boolean
  readonly typedThrough: RefObject<number>
  readonly lastTyped: RefObject<number>
}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const { contributions, home, sessions, workspace } = snapshot
  const sentences = useMemo(() => toolSentences(contributions), [contributions])
  const runtime = useRuntime()
  const key = useSessionKey()
  const request = mine[0]
  const approval = request?.approval
  const TITLES = titles(runtime.presentation.name)
  const folder = (key && sessions.get(key)?.cwd) || workspace?.path || null
  const title = approval?.type === 'permission' && approval.networkAccess
    ? `Allow access to ${sanitizeText(networkDestination(approval.networkAccess))}?`
    : approval?.type === 'permission' && approval.asks === 'command' ? TITLES.command
    : approval?.type === 'permission' && approval.asks === 'tool' ? 'Run this tool?'
    : approval?.type === 'permission' && approval.asks === 'plan' ? 'Approve this plan?'
    // A plugin's step: the sentence is the card's first line, so the title only asks.
    : approval?.type === 'permission' && approval.asks === 'action' ? 'Approve this step?'
    : approval?.type === 'permission' && (approval.facts?.length || approval.browser) ? permissionTitle(approval, folder, sentences)
    : approval?.type === 'command' ? commandTitle(approval) : approval ? TITLES[approval.type] : ''
  // Read once per request and per change to what the desk knows of the project, not at every key typed on the card.
  const reach = useMemo(
    () => request ? requestReach(snapshot, request.key, request.approval) : null,
    [request, snapshot.sessions, snapshot.history, snapshot.workspaces, snapshot.worktrees, snapshot.home],
  )
  const [answerDraft, pendingAnswer] = useAnswerDraft(request)
  const { answers, typed, attachments, reading, submitting } = pendingAnswer
  const isQuestion = approval?.type === 'userInput'
  const allowsAttachments = isQuestion && approval.questions.some(question => question.text)
  const questionRuntime = isQuestion && key && runtime.id === splitSessionKey(key).runtime ? runtime : null
  const imageInput = allowsAttachments && questionRuntime?.capabilities.imageInput === true
  const steerAnswer = questionRuntime?.capabilities.steer === true
  const fileRoot = allowsAttachments && key ? sessions.get(key)?.cwd : null
  const [attachmentView, setAttachmentView] = useState<{
    draft: typeof answerDraft
    view: 'files' | number
  } | null>(null)
  const attachmentModal = attachmentView?.draft === answerDraft ? attachmentView.view : null
  const updateAnswerAttachments = useCallback<typeof answerDraft.updateAttachments>(change => {
    if (request && store.getSnapshot().approvals.includes(request)) answerDraft.updateAttachments(change)
  }, [answerDraft, request, store])
  const imageAttachments = useImageAttachments({
    acceptsImages: imageInput,
    agentName: runtime.presentation.name,
    update: updateAnswerAttachments,
    onReading: answerDraft.changeReading,
    emptyDropMessage: fileRoot ? 'Only images can be dropped here. Use Attach to find a workspace file.' : 'Only images can be dropped here.',
  })
  const images = attachments.filter(entry => entry.kind === 'image')
  const files = attachments.filter(entry => entry.kind === 'file')
  const sendBlocked = isQuestion && answerSendBlocked(approval, pendingAnswer, imageInput)
  const scope = useRef<HTMLDivElement>(null)
  const docked = placement === 'docked'
  useLayoutEffect(() => {
    // With no card up the time stands, for one that opens in the same breath.
    if (!approval) return
    // A page in the Browser pane has its own keys, and says nothing of them here.
    // A card that takes the place of one the sentence had already run on into is met by the same sentence.
    const midSentence = Date.now() < typedThrough.current || Date.now() - lastTyped.current < 2 * TYPED_THROUGH_MS || document.activeElement?.tagName === 'WEBVIEW'
    typedThrough.current = (docked ? takeFocus : midSentence) ? Date.now() + TYPED_THROUGH_MS : 0
  }, [docked, takeFocus, approval?.id])
  useEffect(() => {
    const node = scope.current
    if (!node) return
    const deliberate = (event: Event): void => {
      if (!pressRefused(event)) { typedThrough.current = 0; return }
      // A press that was not taken is not deliberate: a sentence still running stays guarded.
      if (Date.now() - lastTyped.current < 2 * TYPED_THROUGH_MS) typedThrough.current = Math.max(typedThrough.current, Date.now() + TYPED_THROUGH_MS)
    }
    node.addEventListener('pointerdown', deliberate)
    return () => node.removeEventListener('pointerdown', deliberate)
  }, [docked, approval?.id])

  /* Deny with a reason: the field that is open, and what is typed in it. */
  const [reasoning, setReasoning] = useState(false)
  const [reason, setReason] = useState('')
  const reasonField = useRef<HTMLInputElement>(null)
  const reasonSent = useRef<string | null>(null)

  const shown = useRef(request)
  shown.current = request

  // A deny that did not arrive puts its request back, and the words typed for it with it.
  useEffect(() => {
    const unsent = shown.current && unsentReasons.get(shown.current)
    setReasoning(unsent !== undefined)
    setReason(unsent ?? '')
  }, [approval?.id])

  // The field takes the keyboard from its own card or from nowhere, never from a sentence being typed elsewhere.
  useEffect(() => {
    if (!reasoning) return
    const at = document.activeElement
    const card = scope.current?.closest<HTMLElement>('[data-slot="approval-card"]') ?? scope.current
    if (!at || at === document.body || card?.contains(at)) reasonField.current?.focus()
  }, [reasoning])

  const options: readonly ApprovalOption[] = useMemo(
    () =>
      approval && 'options' in approval
        ? approval.options
        : [
            { id: 'submit', label: 'Send', intent: 'approve' },
            { id: 'cancel', label: 'Cancel', intent: 'cancel' },
          ],
    [approval],
  )
  const namedBoardTool = boardToolNamedBy(approval)
  const boardToolApproval = runtime.capabilities.perToolMcpApproval && runtime.presentation.boardToolApproval
    ? runtime.presentation.boardToolApproval
    : null
  const explainBoardTool = namedBoardTool !== null && boardToolApproval !== null
  const approvalNote = explainBoardTool
    ? boardToolNote({
      phrase: boardToolPhrase(namedBoardTool),
      runtimeName: runtime.presentation.name,
      permanentApprovalSetting: boardToolApproval.permanentApprovalSetting,
      hasPermanentOption: offersPermanentGrant(options),
    })
    : null

  const choose = useCallback(
    (option: ApprovalOption) => {
      if (!approval || !key) return
      if (approval.type === 'userInput') {
        if (request) void submitQuestionAnswer(store, key, request, approval, answerDraft, {
          cancel: option.intent === 'cancel', imageInput, steer: steerAnswer,
        })
        return
      }
      if (approval.type === 'elicitation') {
        if (option.intent === 'cancel') {
          void store.respondToApproval(key, approval.id, { type: 'cancel' })
          return
        }
        void store.respondToApproval(key, approval.id, { type: 'content', value: {} })
        return
      }
      if (option.intent === 'cancel') {
        void store.respondToApproval(key, approval.id, { type: 'cancel' })
        return
      }
      void store.respondToApproval(key, approval.id, { type: 'option', optionId: option.id })
    },
    [approval, key, store, request, answerDraft, imageInput, steerAnswer],
  )

  /* The choices are numbered in the order they are drawn (#2388): the card puts
     refusals first and the plain yes last, so a number the runtime gave in its
     own order would read 5, 2, 3, 4, 1 across the row. */
  const placementOf = useCallback((option: ApprovalOption): ApprovalDialogAction['placement'] =>
    // When the card explains a board-tool request, a permanent grant is shown quiet and apart from the plain
    // "Allow", so granting it is a deliberate click and never the filled, default-looking choice.
    explainBoardTool
      ? boardToolPlacement(option)
      : option.intent === 'deny' || option.intent === 'cancel' ? 'safe' : 'proceed', [explainBoardTool])
  /* The dialog draws its safe choices before its proceeding ones, so that is the order the numbers follow too. */
  const actionOptions = useMemo(() => {
    const ordered = approvalChoiceOrder(options)
    return [...ordered.filter(option => placementOf(option) === 'safe'), ...ordered.filter(option => placementOf(option) === 'proceed')]
  }, [options, placementOf])
  /* A refusal can carry words where the approval offers one: the same deny
     the Escape key gives, then the reason in the person's own words: in this turn where the agent takes one, else next. */
  const denyOption = approval && (approval.type === 'command' || approval.type === 'fileChange' || approval.type === 'permission')
    ? options.find(option => option.intent === 'deny' && option.wantsReason) ?? options.find(option => option.intent === 'deny')
    : undefined
  /* A choice that promises a say ("No, and tell me what to do differently") asks for it before it answers: sent at
     once it ended the turn with nothing told (UX round 12-15, sam-78). With the field open it sends what is typed. */
  const asksReason = denyOption?.wantsReason === true

  const submitReason = useCallback(async () => {
    if (!approval || !key || !denyOption || !request) return
    const text = reason.trim()
    setReasoning(false)
    setReason('')
    if (text === '') { choose(denyOption); return }
    // Once per approval, and only if it is still there to refuse.
    if (reasonSent.current === approval.id) return
    if (!store.getSnapshot().approvals.some(entry => entry.key === key && entry.approval.id === approval.id)) return
    reasonSent.current = approval.id
    // Held before the answer goes: the card leaves at once, and is back before a failure is known here.
    unsentReasons.set(request, text)
    const result = await store.respondToApproval(key, approval.id, { type: 'option', optionId: denyOption.id }, text)
    if (result?.ok !== true) {
      reasonSent.current = null
      if (shown.current === request) { setReasoning(true); setReason(text) }
      return
    }
    unsentReasons.delete(request)
    if (result.unsentReason) store.addRecoverableDraft(key, {
      text: declinedWithReason(text),
      attachments: [],
      detail: 'Restore the reason you gave for declining to the composer; your current draft stays available.',
      reason: 'refused',
    })
  }, [approval, key, denyOption, reason, choose, store, request])

  const pick = useCallback((option: ApprovalOption) => {
    if (option !== denyOption) choose(option)
    // The field is open: what is typed in it goes with the deny, from the button as from Enter.
    else if (reasoning) void submitReason()
    else if (asksReason) setReasoning(true)
    else choose(option)
  }, [asksReason, denyOption, choose, reasoning, submitReason])

  const keyActions = useMemo(
    () => actionOptions.map((option, index) => ({ shortcut: index + 1, onSelect: () => pick(option) })),
    [actionOptions, pick],
  )
  useApprovalKeys(scope, Boolean(approval) && attachmentModal === null, docked, keyActions,
    () => { const deny = options.find(option => option.intent === 'deny') ?? options.at(-1); if (deny && deny === denyOption && reasoning) void submitReason(); else if (deny) choose(deny) }, typedThrough,
    !docked && focused)

  if (!approval || !reach) return null

  const actions: ApprovalDialogAction[] = actionOptions.flatMap((option): ApprovalDialogAction[] => [{
    id: option.id,
    label: explainBoardTool
      ? boardToolLabel(option, options, {
        session: boardToolApproval?.sessionOptionLabel,
        once: boardToolApproval?.onceOptionLabel,
      })
      : option.label,
    description: option.description,
    icon: INTENT_ICON[option.intent],
    shortcut: actionOptions.indexOf(option) + 1,
    placement: placementOf(option),
    disabled: isQuestion && (submitting || (option.intent !== 'cancel' && sendBlocked)),
    onSelect: () => pick(option),
  }, ...(option === denyOption && !reasoning && !asksReason && !(approval.type === 'permission' && approval.asks === 'tool') ? [{
    id: 'deny-with-reason',
    label: 'Deny with a reason…',
    description: 'Deny, and tell the agent why',
    placement: 'safe' as const,
    onSelect: () => setReasoning(true),
  }] : [])])

  return (
    <>
    <ApprovalDialog
      ref={scope}
      title={title}
      icon={<AlertIcon />}
      queue={mine.length > 1 ? `1 of ${mine.length}` : undefined}
      focused={docked ? takeFocus : focused}
      focusKey={`${request.key} ${approval.id}`}
      actions={actions}
      placement={placement}
      beforeActions={reasoning && (
        <Input
          ref={reasonField}
          data-slot="approval-deny-reason"
          aria-label="Why you are denying this"
          placeholder={asksReason ? 'What should it do instead?' : 'Why not?'}
          maxLength={TYPED_ANSWER_MAX}
          spellCheck
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              // Back to the buttons, and nothing is answered: the card's own Escape is a deny.
              event.preventDefault()
              if (request) unsentReasons.delete(request)
              setReasoning(false)
              setReason('')
              scope.current?.closest<HTMLElement>('[data-slot="approval-card"]')?.focus()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              void submitReason()
            }
          }}
        />
      )}
      surfaceEvents={imageInput ? { ...imageAttachments.dragHandlers, onPaste: imageAttachments.onPaste } : undefined}
      /* A grant of browser access has no default answer: every answer is drawn alike (blind test K13). */
      emphasis={approval.type === 'permission' && approval.browser && approval.browser.kind !== 'handoff' ? 'even' : 'primary'}
    >
          {requester && <Requester {...requester} />}
          {approval.extraGrants?.map((fact, index) => <div key={`grant-${index}`}><ApprovalReason>{sanitizeText(fact.label)}</ApprovalReason><ApprovalCode>{sanitizeText(fact.value)}</ApprovalCode></div>)}
          {approval.type === 'command' && (
            <CommandBody
              approval={approval}
              home={home ?? null}
              project={folder}
              reach={reach}
            />
          )}
          {approval.type === 'fileChange' && <FileChangeBody approval={approval} reach={reach} />}
          {approval.type === 'permission' && <>
            <PermissionBody
              approval={approval}
              hideSummary={explainBoardTool}
              sentences={sentences}
              home={home ?? null}
              project={folder}
              reach={reach}
            />
            {approvalNote && <ApprovalReason className={styles.reason} title={approvalNote.title}>{approvalNote.text}</ApprovalReason>}
          </>}
          {approval.type === 'userInput' && (
            <>
            <UserInputBody
              approval={approval}
              answers={answers}
              typed={typed}
              onAnswer={(questionId, optionId) => {
                const question = approval.questions.find((q) => q.id === questionId)
                const current = answerDraft.getSnapshot()
                const existing = current.answers[questionId] ?? []
                const picked = question?.multiSelect
                  ? existing.includes(optionId) ? existing.filter(id => id !== optionId) : [...existing, optionId]
                  : [optionId]
                const { [questionId]: _, ...otherText } = current.typed
                answerDraft.update({
                  answers: { ...current.answers, [questionId]: picked },
                  typed: question?.multiSelect ? current.typed : otherText,
                })
              }}
              onType={(questionId, text) => {
                const question = approval.questions.find((q) => q.id === questionId)
                const current = answerDraft.getSnapshot()
                const { [questionId]: _, ...otherAnswers } = current.answers
                answerDraft.update({
                  typed: { ...current.typed, [questionId]: text },
                  answers: !question?.multiSelect && text.trim() !== '' ? otherAnswers : current.answers,
                })
              }}
              onSend={() => { const send = options.find((option) => option.intent !== 'cancel'); if (send) choose(send) }}
            />
            {(imageInput || fileRoot) && (
              <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => {
                if (fileRoot) setAttachmentView({ draft: answerDraft, view: 'files' })
                else imageAttachments.picker.current?.click()
              }}>
                <PaperclipIcon size={14} />Attach
              </Button>
            )}
            {imageInput && <ImageAttachmentPicker
              key={answerDraft.pickerKey}
              picker={imageAttachments.picker}
              attach={async (picked, source) => {
                if (store.getSnapshot().approvals.includes(request)) await imageAttachments.attach(picked, source)
              }}
            />}
            {imageInput && imageAttachments.dragging && <ImageAttachmentDropHint inline acceptsImages agentName={runtime.presentation.name} />}
            <ImageAttachmentTiles
              flush
              images={images}
              acceptsImages={imageInput}
              agentName={runtime.presentation.name}
              onPreview={index => setAttachmentView({ draft: answerDraft, view: index })}
              onRemove={id => answerDraft.updateAttachments(current => current.filter(entry => entry.id !== id))}
            />
            {files.length > 0 && (
              <ComposerChips flush>
                {files.map(file => {
                  const name = sanitizeText(file.name)
                  return (
                    <ComposerChip key={file.id} title={sanitizeText(file.path)} removeLabel={`Remove ${name}`}
                      onRemove={() => answerDraft.updateAttachments(current => current.filter(entry => entry.id !== file.id))}>
                      <FileIcon size={14} /><span className="min-w-0 truncate">{name}</span>
                    </ComposerChip>
                  )
                })}
              </ComposerChips>
            )}
            {reading > 0 && <Text role="meta" as="div" aria-live="polite">Reading images…</Text>}
            {attachments.length > 0 && <Text role="meta" as="div">Sent right after your answer.</Text>}
            </>
          )}
          {approval.type === 'elicitation' && (
            <>
              <ApprovalReason className={styles.reason}>{sanitizeText(approval.message)}</ApprovalReason>
              {typeof approval.schema === 'object' && approval.schema !== null && 'url' in approval.schema && typeof approval.schema.url === 'string' &&
                <ApprovalMeta label="URL" wrap>{sanitizeText(approval.schema.url)}</ApprovalMeta>}
            </>
          )}
    </ApprovalDialog>
    {attachmentModal === 'files' && fileRoot && (
      <AnswerFilePicker
        root={fileRoot}
        runtime={splitSessionKey(request.key).runtime}
        onClose={() => setAttachmentView(null)}
        onImages={imageInput ? () => {
          imageAttachments.picker.current?.click()
          setAttachmentView(null)
        } : undefined}
        onFile={file => {
          answerDraft.updateAttachments(current => current.some(entry => entry.path === file.path)
            ? current : [...current, workspaceFileAttachment(file)])
          setAttachmentView(null)
        }}
      />
    )}
    <ImageAttachmentPreview
      images={images}
      index={typeof attachmentModal === 'number' ? attachmentModal : null}
      onClose={() => setAttachmentView(null)}
    />
    </>
  )
}

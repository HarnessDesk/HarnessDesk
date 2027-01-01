import { escapeControls, terminalInputShown } from '../lib/escape-controls'
import { useApprovalKeys } from './use-approval-keys'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react'

import { changeUnsaid, declinedWithReason, networkDestination, splitSessionKey, TYPED_ANSWER_MAX, type ActionSentencePart, type Approval, type ApprovalOption, type FileChange } from '@harnessdesk/protocol'

import type { AppSnapshot } from '../state/snapshot'
import { useAnswersApprovalKeys, useRuntime, useSessionKey, useSnapshot, useStore } from '../state/context'
import { drawsChange, wholeFileOf, DiffView } from '../editor'
import { boardToolPhrase, toolSentences } from '../lib/tool-names'
import { answerKeys, approvalAnswerLabel, approvalChoiceOrder, DECLINE_REASON_LABEL, NO_KEY, YES_KEY } from '../lib/approval-order'
import { boardToolLabel, boardToolNamedBy, boardToolNote, boardToolPlacement, offersPermanentGrant, permissionSummary } from '../lib/board-tool-note'
import { folderShown } from '../lib/projects'
import { relativeTo, reportedAbsolutePath } from '../lib/paths'
import { scriptedScrollBehavior } from '../lib/scripted-scroll'
import { ALSO_WRITES, changedFileSaid, OUTSIDE, requestReach, type RequestReach } from '../lib/request-reach'
import { useProjectCheckouts } from '../state/project-checkouts'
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
  composes,
  FaultBoundary,
  ComposerChip,
  ComposerChips,
  DisclosureChevron,
  ImageAttachmentDropHint,
  ImageAttachmentPreview,
  ImageAttachmentTiles,
  Input,
  Text,
  type ApprovalDialogAction,
} from '../design'
import styles from './Approvals.module.css'
import { sanitizeText } from '../lib/sanitize'
import { codeSpans } from '../lib/health'
import { useBrowserHandoffsShown } from '../lib/browser-handoff-shown'
import { AnswerFilePicker } from './AnswerFilePicker'
import { answerSendBlocked, questionAnswered, submitQuestionAnswer, useAnswerDraft } from './answer-draft'
import { ImageAttachmentPicker, useImageAttachments, workspaceFileAttachment } from './ImageAttachments'

/** The glyph for an answer: yes, yes-and-keep-saying-yes, no. */
const INTENT_ICON = {
  approve: <CheckIcon size={13} />,
  alternative: <CheckIcon size={13} />,
  approveAlways: <CheckAllIcon size={13} />,
  deny: <CrossIcon size={13} />,
  cancel: <CrossIcon size={13} />,
} as const

const EDIT_FILE_FACT = /^File(?: \d+)?$/
/** A fact that names where something goes: read to its end, however long. */
const PLACE_FACT = /^(?:Page|URL|Address|Repository|Branch|Head|Server|Tool)$/

/**
 * The request card.
 *
 * One card for every approval kind and every runtime, because the protocol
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

/** The card's title for a command approval, which depends on what is being approved. */
const commandTitle = (approval: Extract<Approval, { type: 'command' }>): string =>
  approval.kind === 'stdin' ? 'Send this input to the running command?' : 'Run this command?'

/**
 * Where a command runs, the way the rest of the app names a folder: the
 * project's short name, or a home-shortened path, with the full path one
 * hover away. In the interface's own type — a folder is a place, and only
 * the command itself is set as code.
 */
const FolderMeta = ({ cwd, home, project, outside }: { cwd: string; home: string | null; project: string | null; outside: boolean }) => (
  <ApprovalMeta data-approval-essential="" label={outside ? `${OUTSIDE.toLowerCase()}, in` : 'in'} kind="folder" wrap title={placeShown(cwd)}>
    {placeShown(folderShown(cwd, home, project))}
  </ApprovalMeta>
)

/* Text a program reads is shown with nothing in it unseen: a place on one line, anything else with its layout. */
const placeShown = (text: string): string => sanitizeText(escapeControls(text, { keepLayout: false, spaces: true }))
const inputShown = (text: string): string => sanitizeText(escapeControls(text, { keepLayout: true, spaces: true }))
/* The request's own sentence can name a path as well. Its spaces are prose. */
const sentenceShown = (text: string): string => sanitizeText(escapeControls(text, { keepLayout: true }))

/*
 * What a request asks for is marked `data-approval-essential`, and the pane
 * shows the card open only where all of it is in view, else the one line with
 * Review (`design/ui/approval-room.ts`). The mark says how much of a
 * part that is: all of it, the first lines of a long one (`command`, `lines`),
 * or the first of several (`diff`, `question`). `title` says that the title is
 * the whole of what is asked. A reason in the agent's own words has no mark.
 */

/** One of the card's labelled lists: paths or hosts the request covers, every one of them. Nothing for an empty one. */
const ReachList = ({ label, entries }: { label: string; entries: readonly string[] }) => entries.length === 0 ? null : (
  <div data-approval-essential="">
    <Text role="muted" as="div">{label}</Text>
    <ApprovalPermissionList>
      {entries.map((entry, at) => <li key={`${at} ${entry}`}>{entry}</li>)}
    </ApprovalPermissionList>
  </div>
)

/** What the request names outside the project and on the network. An absent list says nothing. */
const ReachRows = ({ reach }: { reach: RequestReach }) => (
  <>
    <ReachList label={OUTSIDE} entries={reach.outside} />
    <ReachList label="Network" entries={reach.network} />
  </>
)

/** The line to run, as code, with anything invisible in it made visible. */
const CommandLine = ({ line }: { line: string }) => {
  const shown = escapeControls(line, { keepLayout: true, spaces: true })
  return (
    <>
      <ApprovalCode data-approval-essential="command" className={styles.command}>{sanitizeText(shown)}</ApprovalCode>
      {shown !== line && <ApprovalReason className={styles.reason}>Characters that can’t be seen are shown by their number.</ApprovalReason>}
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
    if (!folder || !EDIT_FILE_FACT.test(fact.label)) continue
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
    // The program and folder identify where the terminal input will go.
    <>
      {approval.cwd && <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
      <ApprovalMeta data-approval-essential="lines" label="to" wrap>{inputShown(approval.command)}</ApprovalMeta>
      <ReachRows reach={reach} />
      <ApprovalCode data-approval-essential="command" className={styles.command}>{terminalInputShown(approval.input ?? '')}</ApprovalCode>
      {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
    </>
  ) : (
    <>
      {approval.cwd && <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
      <ReachRows reach={reach} />
      <CommandLine line={approval.command} />
      {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
    </>
  )

const editPath = (path: string, project: string | null, full: boolean): string => {
  const resolved = reportedAbsolutePath(path, project)
  const absolute = /^(?:[/\\]|[a-z]:[/\\])/i.test(path) ? path : resolved ?? path
  const inside = project && resolved && relativeTo(resolved, project) !== resolved
  const shown = !full && project && inside ? relativeTo(path, project) : absolute
  return placeShown(shown)
}

const approvalEditLabel = (change: FileChange, project: string | null, full = false): string => changedFileSaid({
  ...change,
  path: editPath(change.path, project, full),
  kind: change.kind.type === 'update' && change.kind.movePath
    ? { ...change.kind, movePath: editPath(change.kind.movePath, project, full) }
    : change.kind,
})

/** Whether a change was sent and nothing of it can be drawn: it is said, and not drawn as nothing. */
const changeUndrawn = ({ diff, kind }: FileChange): boolean => diff !== '' && !drawsChange(diff, wholeFileOf(kind.type))

const Edits = ({ changes, project }: { changes: readonly FileChange[]; project: string | null }) => (
  <>{changes.map(change => (
    <div key={change.path} data-approval-essential="diff" className={styles.fileBlock}>
      <ApprovalFilePath className={styles.filePath} title={approvalEditLabel(change, project, true)}>
        {approvalEditLabel(change, project)}
      </ApprovalFilePath>
      {changeUnsaid(change) ? <ApprovalReason>The agent did not send the changes for this file.</ApprovalReason>
        : changeUndrawn(change) ? <ApprovalReason>This change can’t be shown here.</ApprovalReason>
        : change.diff ? <DiffView exact diff={change.diff} wholeFile={wholeFileOf(change.kind.type)} options={false} unfolded wrap />
        : change.kind.type === 'delete' ? <ApprovalReason>Delete file</ApprovalReason>
        : change.kind.type === 'add' ? <ApprovalReason>New empty file</ApprovalReason> : null}
    </div>
  ))}</>
)

const FileChangeBody = ({ approval, project, reach }: {
  approval: Extract<Approval, { type: 'fileChange' }>; project: string | null; reach: RequestReach
}) => (
  <>
    <ReachRows reach={reach} />
    <ReachList label={ALSO_WRITES} entries={approval.grantRoot ? [placeShown(approval.grantRoot)] : []} />
    <Edits changes={approval.changes} project={project} />
    {approval.reason && <ApprovalReason className={styles.reason}>{approval.reason}</ApprovalReason>}
  </>
)

/**
 * A plugin step's sentence as the host built it: the plugin's own words as text, and each value filled in from the
 * call — what the agent asked for — set apart as a value, so an argument can never read as part of the plugin's words.
 */
const StepSentence = ({ parts }: { parts: readonly ActionSentencePart[] }) => <>
  {parts.map((part, index) => 'text' in part
    ? <span key={index}>{sentenceShown(part.text)}</span>
    : part.missing
      ? <span key={index} data-step-value="missing">{inputShown(part.value)}</span>
      : <CodeText key={index} data-step-value={sanitizeText(part.name)} title={sanitizeText(part.name)}>{inputShown(part.value)}</CodeText>)}
</>

/**
 * A step's value that its card shows cut short or folded onto one line: the short form, and a control that opens every
 * character of it — what runs is what the person can read before they allow it.
 */
const ExpandableFact = ({ label, value, full, subject = 'value' }: { label: string; value: string; full: string; subject?: string }) => {
  const [open, setOpen] = useState(false)
  const id = useId()
  return <div>
    <ApprovalMeta label={label} data-approval-essential={subject === 'address' ? '' : 'lines'} wrap>{value}</ApprovalMeta>
    <Button variant="ghost" size="xs" aria-expanded={open} aria-controls={id} onClick={() => setOpen(shown => !shown)}>
      <DisclosureChevron open={open} size="xs" />{`${open ? 'Hide' : 'Show'} the full ${subject}`}
    </Button>
    {open && <ApprovalCode id={id} aria-label={`${label}, in full`}>{inputShown(full)}</ApprovalCode>}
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
    <ApprovalReason data-approval-essential="title" className={styles.reason}>The agent’s command wants to reach this site, but the sandbox blocked it.</ApprovalReason>
  )
  // A shell line to run is shown as one, where it runs beneath it, as a
  // command approval shows it.
  const line = approval.asks === 'command' ? approval.command : undefined
  // Places and hosts say what is granted; the sentence beside them is the agent's reason for it.
  const places = reach.filesystem.length + reach.outside.length + reach.network.length > 0
  const summary = !hideSummary && approval.asks !== 'action' && !approval.facts?.length && !approval.browser && !(line !== undefined && repeatsLine(approval.summary, line)) &&
    <ApprovalReason data-approval-essential={line === undefined && !places ? '' : undefined} className={styles.reason}>{sentenceShown(permissionSummary(approval.summary, sentences))}</ApprovalReason>
  // The desk's own question belongs to no step of the agent, and its reason says what a yes does.
  const own = approval.itemId === undefined
  // With no fact, place or change beside it, the agent's sentence is all that says what is asked.
  const alone = !approval.asks && !approval.facts?.length && !approval.changes?.length && !places
  return <>
    {/* A browser site question's summary is its title already (`docs/browser-control.md`). */}
    {/* A plugin's step leads with its sentence, filled from the plugin's own words, above the facts it names. */}
    {approval.asks === 'action' && <ApprovalReason data-approval-essential="" className={styles.reason}>
      {approval.step?.parts?.length ? <StepSentence parts={approval.step.parts} /> : sentenceShown(approval.summary)}
    </ApprovalReason>}
    {/* A folder outside is said also where the line itself was too long to be carried. */}
    {approval.asks === 'command' && approval.cwd && (line !== undefined || reach.runsOutside) &&
      <FolderMeta cwd={approval.cwd} home={home} project={project} outside={reach.runsOutside} />}
    <ReachList label="Filesystem" entries={reach.filesystem} />
    <ReachRows reach={reach} />
    {line !== undefined && <CommandLine line={line} />}
    {summary}
    {/* Why the agent is asking, when it said. The summary is the tool it wants
        to run; a decision needs the sentence under it — "the file is outside
        the workspace" is the part that answers allow or reject. */}
    {approval.facts?.map(fact => {
      const path = EDIT_FILE_FACT.test(fact.label)
      if (path && approval.changes?.some(change => change.path === fact.value)) return null
      const value = PLACE_FACT.test(fact.label) ? placeShown(fact.value) : inputShown(fact.value), label = placeShown(fact.label)
      // A plugin step's fact is keyed by its argument's own name: two that read alike are still two.
      const key = fact.key ? `key:${fact.key}` : `label:${fact.label}`
      if (approval.asks !== 'action' && fact.label === 'Command' && fact.full === undefined) return <ApprovalCode key={key} data-approval-essential="command">{value}</ApprovalCode>
      if (fact.label === 'Expression' && approval.browser?.kind === 'browser') {
        return <div key={key}><ApprovalReason>{label}</ApprovalReason><ApprovalCode data-approval-essential="command">{value}</ApprovalCode></div>
      }
      if (fact.full !== undefined) return <ExpandableFact key={`${approval.id}:${key}`} label={label} value={value} full={fact.full}
        subject={approval.browser?.kind === 'browser' && fact.label === 'Page' ? 'address' : 'value'} />
      return <ApprovalMeta key={key} data-approval-essential={path || PLACE_FACT.test(fact.label) ? '' : 'lines'} label={label} title={path ? editPath(fact.value, project, true) : value} wrap>
        {path ? editPath(fact.value, project, false) : value}
      </ApprovalMeta>
    })}
    {approval.changes && <Edits changes={approval.changes} project={project} />}
    {approval.reason && <ApprovalReason data-approval-essential={own ? '' : alone ? 'lines' : undefined} className={styles.reason}>{sanitizeText(approval.reason)}</ApprovalReason>}
  </>
}

/** What the folded line names after its title, where the title does not say it. */
const subjectOf = (approval: Approval, reach: RequestReach, sentences: ReadonlyMap<string, string>): string | undefined => {
  if (approval.type === 'command') return approval.kind === 'stdin' ? terminalInputShown(approval.input ?? '') : approval.command
  if (approval.type === 'fileChange') return approval.changes[0]?.path
  if (approval.type === 'userInput') return approval.questions[0]?.question
  if (approval.type === 'elicitation') return approval.message
  if (approval.command ?? approval.changes?.[0]) return approval.command ?? approval.changes?.[0]?.path
  if (approval.asks === 'tool') return approval.facts?.filter(({ label }) => label === 'Server' || label === 'Tool').map(({ value }) => value).join(' · ')
  // These have their own sentence for a title.
  if (approval.networkAccess || approval.browser || approval.facts?.length && !approval.asks) return undefined
  const places = [...reach.outside, ...reach.filesystem, ...reach.network]
  if (places.length > 0) return places.length > 1 ? `${places[0]} and ${places.length - 1} more` : places[0]
  return permissionSummary(approval.summary, sentences)
}

/** What the card says first of all where not all of the request is on it, for the agent or for the card's own limits. */
const unsaidOnCard = (approval: Approval | undefined, project: string | null): string | null => {
  if (!approval) return null
  if (approval.type === 'permission' && approval.commandTooLong) return 'The command is too long to show here.'
  if (approval.unsaid === 'command'
    || (approval.type === 'command' && approval.unsaid === true)
    || (approval.type === 'permission' && approval.asks === 'command' && !approval.command?.trim())) {
    return 'The agent did not send the command.'
  }
  if (approval.unsaid) return 'The agent left out part of this request.'
  if ((approval.type === 'fileChange' || approval.type === 'permission') && approval.changes?.length === 0) {
    return 'The agent did not say which files would change.'
  }
  // Of several files, one without its change can stand far below the others. Of one, it is said beside it.
  const changes = (approval.type === 'fileChange' || approval.type === 'permission') && approval.changes || []
  if (changes.length > 1) {
    const which = (missing: readonly FileChange[]): string =>
      missing.length === 1 ? approvalEditLabel(missing[0]!, project) : `${missing.length} of ${changes.length} files`
    const unsent = changes.filter(changeUnsaid), undrawn = changes.filter(change => !changeUnsaid(change) && changeUndrawn(change))
    if (unsent.length > 0) return `The agent did not send the changes for ${which(unsent)}.`
    if (undrawn.length > 0) return `The changes for ${which(undrawn)} can’t be shown here.`
  }
  if (approval.type === 'permission' && !approval.asks && !approval.browser) {
    // A legacy edit can name its file in a fact without supplying a change record.
    const edit = approval.changes !== undefined || /^\s*edit\s/i.test(approval.summary)
    if (edit && approval.facts?.some(fact => EDIT_FILE_FACT.test(fact.label)
      && !approval.changes?.some(change => change.path === fact.value))) return 'The agent did not send every file change.'
  }
  return null
}

/**
 * The questions, each with its choices and, where the agent takes one, a
 * field for a typed answer under them. For a single answer, typing and
 * choosing replace each other (the parent clears one as the other is set);
 * for several, the typed answer is one more beside the chosen.
 *
 * Enter in a field sends the card when it holds only that one question, and
 * something is typed; with several questions, Enter would send the others
 * unanswered, so it goes on to the next open one. Escape leaves the field for the card and
 * keeps the words.
 */
const UserInputBody = ({
  approval,
  answers,
  typed,
  onAnswer,
  onType,
  onNext,
  onSend,
}: {
  approval: Extract<Approval, { type: 'userInput' }>
  answers: Record<string, string[]>
  typed: Record<string, string>
  onAnswer: (questionId: string, optionId: string) => void
  onType: (questionId: string, text: string) => void
  /** This one is answered: on to the next that is still open. */
  onNext: (questionId: string) => void
  onSend: () => void
}) => (
  <>
    {approval.questions.map((question) => (
      <div key={question.id} data-question={question.id} data-approval-essential="question" className={styles.question}>
        <ApprovalQuestionText>{codeSpans(sanitizeText(question.question)).map(({ text, code }, index) =>
          code ? <CodeText key={index} as="code" size="inherit">{text}</CodeText> : text,
        )}</ApprovalQuestionText>
        <div className={styles.choices}>
          {question.options.map((option, index) => {
            const selected = answers[question.id]?.includes(option.id) ?? false
            return (
              <Button
                key={option.id}
                type="button" variant="choice" size="row" className={styles.choice}
                aria-pressed={selected}
                data-selected={selected ? '' : undefined}
                onClick={() => onAnswer(question.id, option.id)}
              >
                <CheckIcon aria-hidden="true" size={14} className={selected ? undefined : 'invisible'} />
                <span>
                  {index + 1}. {sanitizeText(option.label)}
                  {option.description && (
                    <ApprovalChoiceHint className={styles.choiceHint}>{sanitizeText(option.description)}</ApprovalChoiceHint>
                  )}
                </span>
              </Button>
            )
          })}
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
                if (composes(event.nativeEvent)) return
                const field = event.currentTarget
                if (event.key === 'Enter' && !event.repeat && approval.questions.length > 1 && field.value.trim() !== '') onNext(question.id)
                if (event.key === 'Escape') {
                  event.preventDefault()
                  field.blur()
                  field.closest<HTMLElement>('[data-slot="approval-card"]')?.focus()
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

/**
 * The reason being written for a deny, or on its way with one, by request: a card drawn again, or one whose request
 * comes back, has its field open with the words in it.
 */
const reasons = new WeakMap<AppSnapshot['approvals'][number], string>()

interface ApprovalsProps {
  requester?: { name: string; mark?: ReactNode; open: () => void }
  /** Told when the request in front cannot be drawn, and when it can again. */
  onFault?: (held: boolean) => void
  placement?: 'conversation' | 'docked'
  /** Explicit focus transfer for cards outside an individual conversation. */
  takeFocus?: boolean
}

/** One request in the existing order, scoped to the conversation that was asked.
 * A conversation card asks for the keyboard when its pane is in use. Cards
 * on the Team page and in Workbench answer digits from inside their card.
 */
export const Approvals = ({ placement = 'conversation', takeFocus = false, requester, onFault }: ApprovalsProps = {}) => {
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
      return true
    }),
    [approvals, key, handoffsShown],
  )
  const request = mine[0]
  /* A request that cannot be drawn is still a request: it keeps its turn in
     the queue, and nothing on it answers. Since it cannot be refused either,
     the composer's Stop is the one way on, so the card keeps clear of it. */
  return (
    <FaultBoundary part="approval" subject={request && `${key}:${request.approval.id}`} content={request} onFault={onFault} fallback={({ label, again }) => request && (
      <Undrawn
        title="This request couldn’t be shown."
        icon={<AlertIcon />}
        queue={mine.length > 1 ? `1 of ${mine.length}` : undefined}
        focused={placement === 'docked' ? takeFocus : focused}
        focusKey={request.approval.id}
        chat={request.key}
        actions={[{ id: 'again', label, placement: 'safe', onSelect: again }]}
        placement={placement}
      >{requester && <Requester {...requester} />}</Undrawn>
    )}>
      <ApprovalCard placement={placement} takeFocus={takeFocus} requester={requester} mine={mine} focused={focused} />
    </FaultBoundary>
  )
}

const NO_ANSWERS: readonly never[] = []

/** The card in place of one that could not be drawn: it answers nothing, and what is typed on it is not lost either. */
const Undrawn = (props: Omit<ComponentProps<typeof ApprovalDialog>, 'ref'>) => {
  const scope = useRef<HTMLElement>(null)
  useApprovalKeys(scope, true, NO_ANSWERS, props.placement !== 'docked' && props.focused)
  return <ApprovalDialog ref={scope} {...props} />
}

/** Who asks, where the card stands among several agents. */
const Requester = ({ name, mark, open }: NonNullable<ApprovalsProps['requester']>) => (
  <ApprovalMeta label={mark ? <>{mark}<span className="sr-only">From</span></> : 'From'} kind="person"><Text>{sanitizeText(name)}</Text><Button variant="link" size="inline-link" onClick={open}>Open conversation</Button></ApprovalMeta>
)

const ApprovalCard = ({ placement, takeFocus, requester, mine, focused }: Required<Pick<ApprovalsProps, 'placement' | 'takeFocus'>> & Pick<ApprovalsProps, 'requester'> & {
  readonly mine: AppSnapshot['approvals']
  readonly focused: boolean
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
    ? `Allow access to ${placeShown(networkDestination(approval.networkAccess))}?`
    : approval?.type === 'permission' && approval.asks === 'command' ? TITLES.command
    : approval?.type === 'permission' && approval.asks === 'tool' ? 'Run this tool?'
    : approval?.type === 'permission' && approval.asks === 'plan' ? 'Approve this plan?'
    // A plugin's step: the sentence is the card's first line, so the title only asks.
    : approval?.type === 'permission' && approval.asks === 'action' ? 'Approve this step?'
    : approval?.type === 'permission' && (approval.facts?.length || approval.browser) ? sentenceShown(permissionTitle(approval, folder, sentences))
    : approval?.type === 'command' ? commandTitle(approval) : approval ? TITLES[approval.type] : ''
  const checkoutsOf = useProjectCheckouts(snapshot, request ? [request] : [])
  const reach = request ? requestReach(snapshot, request.key, request.approval, checkoutsOf(request)) : null
  const [answerDraft, pendingAnswer] = useAnswerDraft(request)
  const { answers, typed, attachments, reading, submitting } = pendingAnswer
  const isQuestion = approval?.type === 'userInput'
  const unsaid = unsaidOnCard(approval, folder)
  const incomplete = !isQuestion && (unsaid !== null || ((approval?.type === 'fileChange' || approval?.type === 'permission')
    && approval.changes?.some(change => changeUnsaid(change) || changeUndrawn(change)) === true))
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
  const scope = useRef<HTMLElement>(null)
  const docked = placement === 'docked'

  /* Deny with a reason: the field that is open, and what is typed in it. */
  const [reasoning, setReasoning] = useState(false)
  const [reason, setReason] = useState('')
  const writeReason = useCallback((text: string | null): void => {
    if (request) { if (text === null) reasons.delete(request); else reasons.set(request, text) }
    setReasoning(text !== null)
    setReason(text ?? '')
  }, [request])
  const reasonField = useRef<HTMLInputElement>(null)
  const reasonSent = useRef<string | null>(null)

  const shown = useRef(request)
  shown.current = request

  // A deny that did not arrive puts its request back, and the words typed for it with it. So does a pane that shows it again.
  useEffect(() => {
    const written = shown.current && reasons.get(shown.current)
    setReasoning(written !== undefined)
    setReason(written ?? '')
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
            { id: 'cancel', label: approval?.type === 'userInput' && approval.canDecline ? 'Decline' : 'Cancel', intent: 'cancel' },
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

  const placementOf = useCallback((option: ApprovalOption): ApprovalDialogAction['placement'] =>
    // When the card explains a board-tool request, a permanent grant is shown quiet and apart from the plain
    // "Allow", so granting it is a deliberate click and never the filled, default-looking choice.
    explainBoardTool
      ? boardToolPlacement(option)
      : option.intent === 'deny' || option.intent === 'cancel' ? 'safe' : 'proceed', [explainBoardTool])
  /* The dialog draws its safe choices before its proceeding ones; this is that order. */
  const actionOptions = useMemo(() => {
    const ordered = approvalChoiceOrder(options)
    return [...ordered.filter(option => placementOf(option) === 'safe'), ...ordered.filter(option => placementOf(option) === 'proceed')]
  }, [options, placementOf])
  /* A refusal can carry words where the approval offers one: the same plain
     deny, then the reason in the person's own words: in this turn where the agent takes one, else next. */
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
    if (text === '') { reasons.delete(request); choose(denyOption); return }
    // Once per approval, and only if it is still there to refuse.
    if (reasonSent.current === approval.id) return
    if (!store.getSnapshot().approvals.some(entry => entry.key === key && entry.approval.id === approval.id)) return
    reasonSent.current = approval.id
    // Held before the answer goes: the card leaves at once, and is back before a failure is known here.
    reasons.set(request, text)
    const result = await store.respondToApproval(key, approval.id, { type: 'option', optionId: denyOption.id }, text)
    if (result?.ok !== true) {
      reasonSent.current = null
      if (shown.current === request) { setReasoning(true); setReason(text) }
      return
    }
    reasons.delete(request)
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
    else if (asksReason) writeReason('')
    else choose(option)
  }, [asksReason, denyOption, choose, reasoning, submitReason, writeReason])

  // Send and Cancel are not a yes and a no, so a question and a form have no digits.
  const numbers = useMemo(() => answerKeys(approval && 'options' in approval ? actionOptions : []), [approval, actionOptions])
  // The desk can decide an incomplete request, but only a deliberate press can allow it.
  const keys = useMemo(() => incomplete ? new Map([...numbers].filter(([, key]) => key === NO_KEY)) : numbers, [incomplete, numbers])
  const keyActions = useMemo(
    () => actionOptions.flatMap(option => keys.has(option.id) ? [{ shortcut: keys.get(option.id), onSelect: () => pick(option) }] : []),
    [actionOptions, keys, pick],
  )
  useApprovalKeys(scope, Boolean(approval) && attachmentModal === null, keyActions, !docked && focused)

  if (!approval || !reach) return null

  // Of several questions, the next one still open: after this one, else from the start.
  const showNext = (answered: string): void => {
    if (approval.type !== 'userInput') return
    const { questions } = approval, at = questions.findIndex(question => question.id === answered)
    const now = answerDraft.getSnapshot()
    const next = [...questions.slice(at + 1), ...questions.slice(0, at)].find(question => !questionAnswered(question, now))
    if (!next) return
    requestAnimationFrame(() => {
      const card = scope.current
      const part = [...card?.querySelectorAll<HTMLElement>('[data-question]') ?? []].find(one => one.dataset['question'] === next.id)
      part?.scrollIntoView?.({ block: 'nearest', behavior: scriptedScrollBehavior() })
    })
  }
  const plainNo = actionOptions.find(option => keys.get(option.id) === NO_KEY && !option.wantsReason)
  const once = actionOptions.find(option => numbers.get(option.id) === YES_KEY)
  // The last yes drawn stands at the end, also where it is one that lasts.
  const lastYes = actionOptions.filter(option => placementOf(option) === 'proceed').at(-1)
  const actions: ApprovalDialogAction[] = actionOptions.flatMap((option): ApprovalDialogAction[] => [{
    id: option.id,
    label: approvalAnswerLabel(
      explainBoardTool ? boardToolLabel(option, options, {
        session: boardToolApproval?.sessionOptionLabel,
        once: boardToolApproval?.onceOptionLabel,
      }) : option.label,
      option.wantsReason ? undefined : numbers.get(option.id),
    ),
    description: option.description,
    icon: INTENT_ICON[option.intent],
    shortcut: keys.get(option.id),
    placement: placementOf(option),
    disabled: isQuestion && (submitting || (option.intent !== 'cancel' && sendBlocked)),
    onSelect: () => pick(option),
  }, ...(option === denyOption && !reasoning && !asksReason && !(approval.type === 'permission' && approval.asks === 'tool') ? [{
    id: 'deny-with-reason',
    label: DECLINE_REASON_LABEL,
    description: 'Decline and tell the agent why',
    placement: 'safe' as const,
    onSelect: () => writeReason(''),
  }] : [])])

  const subject = subjectOf(approval, reach, sentences)

  return (
    <>
    <ApprovalDialog
      ref={scope}
      title={title}
      summaryTitle={isQuestion ? 'Question' : undefined}
      subject={subject && placeShown(subject.replace(/[ \t\r\n]+/g, ' '))}
      icon={isQuestion ? null : <AlertIcon />}
      queue={mine.length > 1 ? `1 of ${mine.length}` : undefined}
      focused={docked ? takeFocus : focused}
      focusKey={`${request.key} ${approval.id}`}
      chat={request.key}
      actions={actions}
      progress={isQuestion && approval.questions.length > 1 ? `${approval.questions.filter(question => questionAnswered(question, pendingAnswer)).length} of ${approval.questions.length} answered` : undefined}
      fixedAnswers={plainNo && lastYes ? { no: plainNo.id, yes: lastYes.id, reason: 'deny-with-reason' } : undefined}
      placement={placement}
      beforeActions={reasoning && (
        <Input
          ref={reasonField}
          data-slot="approval-deny-reason"
          aria-label="Why you are declining this"
          placeholder={asksReason ? 'What should it do instead?' : 'Why not?'}
          maxLength={TYPED_ANSWER_MAX}
          spellCheck
          value={reason}
          onChange={(event) => writeReason(event.target.value)}
          onKeyDown={(event) => {
            if (composes(event.nativeEvent)) return
            if (event.key === 'Escape') {
              // Back to the buttons, and nothing is answered.
              event.preventDefault()
              writeReason(null)
              scope.current?.closest<HTMLElement>('[data-slot="approval-card"]')?.focus()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              // Held down since it opened the field, it says nothing yet.
              if (!event.repeat) void submitReason()
            }
          }}
        />
      )}
      surfaceEvents={imageInput ? { ...imageAttachments.dragHandlers, onPaste: imageAttachments.onPaste } : undefined}
      /* A grant of browser access has no default answer: every answer is drawn alike (blind test K13). */
      /* The filled answer is yes, this once, or Send. One that lasts is never it. */
      emphasis={approval.type === 'permission' && approval.browser && approval.browser.kind !== 'handoff' ? 'even'
        : incomplete || reasoning || ('options' in approval && !once) ? 'quiet' : 'primary'}
    >
          {requester && <Requester {...requester} />}
          {unsaid && <ApprovalReason data-approval-essential="" className={styles.reason}>{unsaid}</ApprovalReason>}
          {/* What a yes grants besides stands above what it is asked with, however long that is. */}
          {approval.extraGrants?.map((fact, index) => <div key={`grant-${index}`} data-approval-essential=""><ApprovalReason>{sanitizeText(fact.label)}</ApprovalReason><ApprovalCode className={styles.command}>{inputShown(fact.value)}</ApprovalCode></div>)}
          {approval.type === 'command' && (
            <CommandBody
              approval={approval}
              home={home ?? null}
              project={folder}
              reach={reach}
            />
          )}
          {approval.type === 'fileChange' && <FileChangeBody approval={approval} project={folder} reach={reach} />}
          {approval.type === 'permission' && <>
            <PermissionBody
              approval={approval}
              hideSummary={explainBoardTool}
              sentences={sentences}
              home={home ?? null}
              project={folder}
              reach={reach}
            />
            {approvalNote && <ApprovalReason data-approval-essential="" className={styles.reason} title={approvalNote.title}>{approvalNote.text}</ApprovalReason>}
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
                const open = question !== undefined && !questionAnswered(question, current)
                const existing = current.answers[questionId] ?? []
                const picked = question?.multiSelect
                  ? existing.includes(optionId) ? existing.filter(id => id !== optionId) : [...existing, optionId]
                  : [optionId]
                const { [questionId]: _, ...otherText } = current.typed
                answerDraft.update({
                  answers: { ...current.answers, [questionId]: picked },
                  typed: question?.multiSelect ? current.typed : otherText,
                })
                // One that takes several is not done with its first.
                if (open && !question.multiSelect) showNext(questionId)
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
              onNext={showNext}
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
              {typeof approval.schema === 'object' && approval.schema !== null && 'url' in approval.schema && typeof approval.schema.url === 'string' &&
                <ApprovalMeta data-approval-essential="" label="URL" wrap>{placeShown(approval.schema.url)}</ApprovalMeta>}
              <ApprovalReason data-approval-essential="lines" className={styles.reason}>{sanitizeText(approval.message)}</ApprovalReason>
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

import type { WalkthroughRange } from '@harnessdesk/protocol'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'

import { Button, Textarea } from '../design'
import { asAdditions, asRemovals, drawnWhole, parseDiff, presentDiffLines, splitByFile, type PresentedDiffLine, type WholeFile } from './diff'
import { scriptedScrollBehavior } from '../lib/scripted-scroll'
import { ChevronIcon, NoteIcon, QuoteIcon } from '../components/Icons'
import styles from './DiffView.module.css'
import { DiffOptions, useDiffPreferences } from './DiffOptions'
import { DiffFilesView } from './DiffFilesView'
import { quoteDiffLines } from './quote'
import { lookalikeParts } from './lookalikes'
import { useOptionalStore } from '../state/context'
import { isSilenced, type NoticeIdentity } from '../lib/notice-policy'
import type { DiffPrefs } from './diff-prefs'

/**
 * Unified diff rendering. Parsing lives in `editor/diff`.
 *
 * Hunk navigation is here rather than in the panel because a hunk is a
 * property of the diff, not of where it is shown: the same control works on
 * a turn's aggregated diff and on one file's working-tree diff.
 */

/**
 * The line-note tip. The way to a note — a line number that is also a
 * button, and a + that appears only under the pointer — was found by no one
 * in a usability sitting, so a diff that takes notes says it once, in a quiet
 * line, until the person puts it away or adds a first note. `once`: put away
 * for good, and remembered by the host rather than by this window.
 */
const LINE_NOTE_TIP: NoticeIdentity = { key: 'tip:diff-line-note', kind: 'tip:diff-line-note', lifetime: 'once' }
const subscribeToNothing = () => () => {}

/*
 * Which diff says it. Changes can show several files' diffs and the review
 * page one per hunk; the tip is one sentence for the screen, so only the
 * first diff on it that takes notes says it.
 */
const tipHolders: symbol[] = []
const tipListeners = new Set<() => void>()
const subscribeTipHolders = (listener: () => void): (() => void) => {
  tipListeners.add(listener)
  return () => { tipListeners.delete(listener) }
}
const tellTipHolders = (): void => { for (const listener of tipListeners) listener() }

/** Whether this diff says the line-note tip, and how to put it away. */
const useLineNoteTip = (takesNotes: boolean): { readonly shown: boolean; readonly dismiss: () => void } => {
  const store = useOptionalStore()
  const read = useCallback(() => {
    const snapshot = store?.getSnapshot()
    return Boolean(snapshot?.preferencesLoaded && !isSilenced(snapshot.noticePolicy, LINE_NOTE_TIP))
  }, [store])
  const unanswered = useSyncExternalStore(store?.subscribe ?? subscribeToNothing, read, read)
  const [token] = useState(() => Symbol('line-note-tip'))
  const wanted = takesNotes && unanswered
  useEffect(() => {
    if (!wanted) return
    tipHolders.push(token)
    tellTipHolders()
    return () => {
      tipHolders.splice(tipHolders.indexOf(token), 1)
      tellTipHolders()
    }
  }, [wanted, token])
  const first = useCallback(() => tipHolders[0] === token, [token])
  const holds = useSyncExternalStore(subscribeTipHolders, first, first)
  const dismiss = useCallback(() => store?.dismissStanding(LINE_NOTE_TIP), [store])
  return { shown: wanted && holds, dismiss }
}

/**
 * A wrapped code line's continuation starts under its own indentation, not
 * at the cell's edge: a wrapped call's arguments read as part of the call,
 * and the next line's indentation stays the only thing at the left (M14).
 * A tab counts as the four columns the cell draws it with.
 */
const MAX_HANG = 24
const hangingIndent = (line: PresentedDiffLine): { style?: CSSProperties } => {
  if (line.kind !== 'add' && line.kind !== 'remove' && line.kind !== 'context') return {}
  const lead = /^[\t ]*/.exec(line.text)![0]
  const columns = Math.min(MAX_HANG, [...lead].reduce((sum, char) => sum + (char === '\t' ? 4 : 1), 0))
  return columns === 0 ? {} : { style: { '--diff-hang': `${columns}ch` } as CSSProperties }
}

/** Lines shown before "Show all"; the review page folds a whole file by the same count. */
export const COLLAPSE_AFTER = 400

export interface DiffViewProps {
  readonly diff: string
  /** A location selected outside the diff. It shares the line-pick highlight without starting a note. */
  readonly highlight?: WalkthroughRange
  /** Changes when the reader asks to bring the first selected line into view. */
  readonly reveal?: number
  /**
   * Set where the payload may be a whole file rather than a diff: `'added'`
   * (or `true`) for an added file, drawn as its additions; `'removed'` for a
   * deleted one, drawn as its removals. A payload that carries a hunk header
   * is drawn as the diff it is either way.
   */
  readonly wholeFile?: boolean | WholeFile
  /** Explicit presentation override; otherwise use the person's standing choice (on by default). */
  readonly wrap?: boolean
  /** A transcript diff: no pane navigation, and one useful line-number column. */
  readonly inline?: boolean
  /** A containing multi-file viewer owns the header menu. */
  readonly options?: boolean
  /**
   * Draw every line from the start, with no fold of its own: for a container
   * that already folds a large change and whose Show all should not meet a
   * second one here (#2525).
   */
  readonly unfolded?: boolean
  /**
   * Off where the container draws the hunk's header itself, beside the hunk's
   * own action (the review page): the `@@` line is said once, there, rather
   * than again as the diff's first row.
   */
  readonly hunkHeader?: boolean
  readonly preferences?: DiffPrefs
  /**
   * The file's own actions (Open, Revise…), set on the diff's one tool strip
   * beside its options menu: the strip never stands empty around a lone "⋮",
   * and the actions never float above the diff as bare words (V2).
   */
  readonly actions?: ReactNode
  /**
   * Lets a person pick lines (the line number is the control; Shift extends a
   * pick) and hand them, with the file and line numbers, to `send`. Left out
   * where a diff has nowhere to send them — a transcript's own diffs.
   */
  readonly quote?: {
    readonly path: string
    readonly send: (text: string) => void
    /**
     * Where the picked lines can also take a note for the agent. The lines come
     * as `send` would quote them; the caller keeps the note until it is sent.
     */
    readonly addNote?: (quoted: string, note: string) => void
    /** Adds the note and sends it, with every note kept so far, to the agent now. */
    readonly sendNote?: (quoted: string, note: string) => void
    readonly sendingNote?: boolean
  }
}

/** The consequence of each line action, on hover: one asks now, the other leaves word for the agent. */
const QUOTE_TITLE = 'Puts these lines in your next message as a quote'
const NOTE_TITLE = 'Pins a note to these lines for the agent'
const SEND_NOTE_TITLE = 'Sends this note, with any others on this diff, to the agent now'
const KEEP_NOTE_TITLE = 'Keeps this note with the others until you send them to the agent'

const startsAtFirstNewLine = (text: string): boolean => /^@@+ .*\+1(?:,\d+)? @@+/.test(text)

/** Drop file introductions only for the file section that has content to show instead. */
const withoutIntroductions = (lines: readonly PresentedDiffLine[]): PresentedDiffLine[] => {
  const shown: PresentedDiffLine[] = []
  let section: PresentedDiffLine[] = []
  const flush = () => {
    const hasContent = section.some((line) => line.kind !== 'meta')
    shown.push(...(hasContent
      ? section.filter((line) => line.kind !== 'meta' || line.text.startsWith('\\'))
      : section))
    section = []
  }
  for (const line of lines) {
    if (section.length > 0 && line.kind === 'meta' && line.text.startsWith('diff ')) flush()
    section.push(line)
  }
  flush()
  return shown
}

const DiffRows = ({ diff, wholeFile = false, wrap, inline = false, options = true, unfolded = false, hunkHeader = true, preferences, actions, quote, highlight, reveal }: DiffViewProps) => {
  const { prefs: saved, set } = useDiffPreferences()
  const prefs = preferences ?? saved
  const shouldWrap = wrap ?? prefs.wrap
  const [expandedHere, setExpanded] = useState(false)
  const expanded = unfolded || expandedHere
  const [hunk, setHunk] = useState(0)
  /**
   * The note being written, with the lines it is on as they were when it was
   * started, or null while none is. It outlives a refresh of the diff: the
   * words are the person's, and the lines are what they were looking at.
   */
  const [noting, setNoting] = useState<{ readonly quoted: string; readonly text: string } | null>(null)
  /** Display rows from where a pick began to where it was last moved to. */
  const [picked, setPicked] = useState<{ readonly anchor: number; readonly head: number } | null>(null)
  const rows = useRef<Map<number, HTMLTableRowElement>>(new Map())
  const tip = useLineNoteTip(!inline && Boolean(quote?.addNote))

  const lines = useMemo(
    () => {
      const whole: WholeFile = wholeFile === true ? 'added' : wholeFile || false
      if (!drawnWhole(diff, whole !== false)) return parseDiff(diff)
      return whole === 'removed' ? asRemovals(diff) : asAdditions(diff)
    },
    [diff, wholeFile],
  )
  const displayLines = useMemo(() => {
    // The post-hunk "no newline" marker is a fact about the change, not part
    // of git's file introduction, so it keeps the quiet metadata treatment.
    const withoutHeaders = withoutIntroductions(presentDiffLines(lines, prefs.hideWhitespace && !highlight, prefs.highlightWords))
    const hunks = withoutHeaders.filter((line) => line.kind === 'hunk')
    if (!hunkHeader) return withoutHeaders.filter((line) => line.kind !== 'hunk')
    if (hunks.length === 1 && startsAtFirstNewLine(hunks[0]!.text)) {
      return withoutHeaders.filter((line) => line !== hunks[0])
    }
    return withoutHeaders
  }, [lines, prefs.hideWhitespace, prefs.highlightWords, hunkHeader, Boolean(highlight)])
  /** How wide a line number's column is when the lines wrap, in digits. */
  const digits = useMemo(
    () => String(displayLines.reduce((most, line) => Math.max(most, line.newNumber ?? 0, line.oldNumber ?? 0), 0)).length,
    [displayLines],
  )
  const hunkRows = useMemo(
    () => displayLines.flatMap((line, index) => (line.kind === 'hunk' ? [index] : [])),
    [displayLines],
  )

  /*
   * A pick is a pair of display rows. A filter that hides or reorders lines
   * ends it. A diff that grows while it is read — the agent still writing the
   * file — keeps it on the same lines, found again by their text, so the
   * note being written stays beside them rather than jumping to the top of
   * the diff (M18).
   */
  const shown = useRef({ diff, lines: displayLines })
  useEffect(() => {
    const before = shown.current
    shown.current = { diff, lines: displayLines }
    if (before.lines === displayLines) return
    const grew = before.diff !== diff
    setPicked((current) => {
      if (!current || !grew) return null
      const again = (index: number): number => {
        const line = before.lines[index]
        if (!line) return -1
        const number = line.newNumber ?? line.oldNumber ?? 0
        let found = -1
        displayLines.forEach((one, at) => {
          if (one.kind !== line.kind || one.text !== line.text) return
          const distance = (candidate: number) => Math.abs((displayLines[candidate]!.newNumber ?? displayLines[candidate]!.oldNumber ?? 0) - number)
          if (found === -1 || distance(at) < distance(found)) found = at
        })
        return found
      }
      const anchor = again(current.anchor)
      const head = again(current.head)
      return anchor === -1 || head === -1 ? null : { anchor, head }
    })
  }, [diff, displayLines])

  useEffect(() => {
    setHunk((current) => (hunkRows.length === 0 ? 0 : Math.min(current, hunkRows.length - 1)))
  }, [hunkRows.length])

  const quotable = (line: PresentedDiffLine): line is PresentedDiffLine & { readonly kind: 'add' | 'remove' | 'context' } =>
    line.kind === 'add' || line.kind === 'remove' || line.kind === 'context'
  const pickedLines = useMemo(() => picked
    ? displayLines.slice(Math.min(picked.anchor, picked.head), Math.max(picked.anchor, picked.head) + 1).filter(quotable)
    : [], [picked, displayLines])
  // A quote is one hunk's run of lines: a Shift pick stops at the anchor's hunk edges, so two separate regions never read as adjacent.
  const withinHunk = (anchor: number, index: number): number => {
    const start = hunkRows.filter((row) => row <= anchor).at(-1) ?? -1
    const end = hunkRows.find((row) => row > anchor) ?? displayLines.length
    return Math.min(Math.max(index, start + 1), end - 1)
  }
  const pick = (index: number, extend: boolean): void => setPicked((current) =>
    extend && current ? { anchor: current.anchor, head: withinHunk(current.anchor, index) }
      : current && current.anchor === index && current.head === index ? null : { anchor: index, head: index })
  const sendPicked = (): void => {
    const text = quote ? quoteDiffLines(quote.path, pickedLines) : null
    if (!text) return
    quote!.send(text)
    setPicked(null)
  }
  const startNote = (): void => {
    const quoted = quote ? quoteDiffLines(quote.path, pickedLines) : null
    if (quoted) setNoting({ quoted, text: '' })
  }
  /**
   * The visible way in to a note: the button a row shows on hover or focus.
   * On a picked line it notes the whole pick; on any other line it picks that
   * line and opens the note on it. Either way it is the bar's own note.
   */
  const noteHere = (index: number): void => {
    if (!quote) return
    const inPick = picked !== null && index >= Math.min(picked.anchor, picked.head) && index <= Math.max(picked.anchor, picked.head)
    const line = displayLines[index]
    const quoted = quoteDiffLines(quote.path, inPick ? pickedLines : line && quotable(line) ? [line] : [])
    if (!quoted) return
    if (!inPick) setPicked({ anchor: index, head: index })
    setNoting({ quoted, text: '' })
  }
  const saveNote = (send = false): void => {
    if (!quote?.addNote || !noting?.text.trim()) return
    if (send && quote.sendNote) quote.sendNote(noting.quoted, noting.text)
    else quote.addNote(noting.quoted, noting.text)
    // A first note is the tip taken: it has nothing left to say.
    if (tip.shown) tip.dismiss()
    setPicked(null)
    setNoting(null)
  }

  /** The line number stays on its column edge as the hover fill extends into the gutter. */
  const control = (line: PresentedDiffLine, index: number) => {
    const removed = line.newNumber === null
    const on = picked !== null && index >= Math.min(picked.anchor, picked.head) && index <= Math.max(picked.anchor, picked.head)
    return (
      <Button
        variant="ghost"
        size="content"
        edgePlate="inline"
        aria-pressed={on}
        aria-label={removed ? `Quote removed line ${line.oldNumber}` : `Quote line ${line.newNumber}`}
        title="Pick this line to quote it; Shift-click to pick a range"
        onClick={(event) => pick(index, event.shiftKey)}
      >
        {removed ? line.oldNumber : line.newNumber}
      </Button>
    )
  }

  // The way in to a line note, shown without a hover: the "+" in the note
  // column stays drawn on the first added line of the hunk in view (the first removed one
  // when it adds nothing), so a person sees that a line takes a note before
  // finding the hover (blind test round 17, G4). Every other line still shows
  // its button on hover or focus.
  const hintAt = (() => {
    if (inline || !quote?.addNote) return -1
    const start = hunkRows[hunk] ?? -1
    const end = hunkRows[hunk + 1] ?? displayLines.length
    const changed = displayLines.slice(start + 1, end).map((line, offset) => ({ kind: line.kind, index: start + 1 + offset }))
    return (changed.find((one) => one.kind === 'add') ?? changed.find((one) => one.kind === 'remove'))?.index ?? -1
  })()

  /*
   * The side a file has only one of. A new file has no old line numbers and a
   * deleted one no new ones; that column would stand blank on every row and
   * take the width a wrapped line needs (M14), so it is not drawn.
   */
  const oneSide = useMemo((): 'old' | 'new' | null => {
    const numbered = displayLines.filter((line) => line.oldNumber !== null || line.newNumber !== null)
    if (numbered.length === 0) return null
    if (numbered.every((line) => line.oldNumber === null)) return 'new'
    if (numbered.every((line) => line.newNumber === null)) return 'old'
    return null
  }, [displayLines])

  const visible = expanded ? displayLines : displayLines.slice(0, COLLAPSE_AFTER)
  const hidden = displayLines.length - visible.length
  const firstHighlighted = highlight && visible.findIndex(line =>
    (highlight.side === 'before' ? line.oldNumber : line.newNumber) === highlight.start)
  useEffect(() => {
    if (!reveal || firstHighlighted === undefined || firstHighlighted < 0) return
    const frame = requestAnimationFrame(() => {
      rows.current.get(firstHighlighted)?.scrollIntoView?.({ block: 'center', behavior: scriptedScrollBehavior() })
    })
    return () => cancelAnimationFrame(frame)
  }, [firstHighlighted, reveal])
  const highlighted = (line: PresentedDiffLine): boolean => {
    if (!highlight) return false
    const number = highlight.side === 'before' ? line.oldNumber : line.newNumber
    return number !== null && number >= highlight.start && number <= highlight.end
  }


  const go = useCallback(
    (next: number) => {
      const target = hunkRows[next]
      if (target === undefined) return
      if (target >= COLLAPSE_AFTER) setExpanded(true)
      setHunk(next)
      // The row may only mount after expanding; scroll on the next frame.
      requestAnimationFrame(() => {
        rows.current.get(target)?.scrollIntoView({ block: 'center', behavior: scriptedScrollBehavior() })
      })
    },
    [hunkRows],
  )

  /*
   * The note being written, drawn under the last picked line so it opens
   * where the person was reading (M18); at the head of the diff only when its
   * lines are not drawn — folded away, or gone from a diff that changed.
   */
  const noteEditor = quote?.addNote && noting !== null ? (
    <div className={styles.nav} data-note-editor="">
      <span>
        <Textarea
          aria-label="Note for the agent"
          rows={2}
          autoFocus
          placeholder="What should change here?"
          value={noting.text}
          onChange={(event) => setNoting({ quoted: noting.quoted, text: event.target.value })}
        />
      </span>
      {/* One primary, last: sending is the act the note is for. Each label names where the note goes — the agent now, or the notes kept above the diff (K6). */}
      <Button variant="ghost" size="xs" onClick={() => setNoting(null)}>Cancel</Button>
      <Button variant={quote.sendNote ? 'outline' : 'default'} size="xs" disabled={!noting.text.trim()} title={KEEP_NOTE_TITLE} onClick={() => saveNote()}>Add to notes</Button>
      {quote.sendNote && <Button variant="default" size="xs" disabled={!noting.text.trim() || quote.sendingNote} title={SEND_NOTE_TITLE} onClick={() => saveNote(true)}>Send note to agent</Button>}
    </div>
  ) : null
  const pickEnd = picked === null ? -1 : Math.max(picked.anchor, picked.head)
  const editorAfter = noteEditor !== null && pickEnd < visible.length ? pickEnd : -1
  const columns = inline ? 2 : (oneSide === null ? 2 : 1) + (quote?.addNote ? 1 : 0) + 1

  return (
    <div className={styles.diff}>
      {/* The file's head: its actions and the view's options, before anything about its lines. */}
      {(actions != null || (!inline && options)) && (
        <div className={styles.options} data-diff-strip="">
          {actions != null && <span className={styles.actions}>{actions}</span>}
          {!inline && options && <DiffOptions prefs={{ ...prefs, wrap: shouldWrap }} set={set} />}
        </div>
      )}
      {!inline && hunkRows.length > 1 && (
        <div className={styles.nav}>
          <span>
            Hunk {Math.min(hunk + 1, hunkRows.length)} of {hunkRows.length}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={hunk <= 0}
            onClick={() => go(hunk - 1)}
            aria-label="Previous hunk"
          >
            <ChevronIcon style={{ transform: 'rotate(-90deg)' }} />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={hunk >= hunkRows.length - 1}
            onClick={() => go(hunk + 1)}
            aria-label="Next hunk"
          >
            <ChevronIcon style={{ transform: 'rotate(90deg)' }} />
          </Button>
        </div>
      )}
      {(() => {
        const tipShown = !inline && Boolean(quote?.addNote) && tip.shown
        const pickedBar = quote && pickedLines.length > 0 ? (
          <div className={`${styles.nav} ${styles.picked}`}>
            <span>{pickedLines.length} {pickedLines.length === 1 ? 'line' : 'lines'}</span>
            {/* Two different acts that read alike as words (blind test round 24): each has its own glyph and its hover says the consequence. */}
            <Button variant="ghost" size="xs" title={QUOTE_TITLE} onClick={sendPicked}><QuoteIcon size={12} />Quote in message</Button>
            {quote.addNote && noting === null && (
              <Button variant="ghost" size="xs" title={NOTE_TITLE} onClick={startNote}><NoteIcon size={12} />Add note…</Button>
            )}
            <Button variant="ghost" size="xs" onClick={() => { setPicked(null); setNoting(null) }}>Clear</Button>
          </div>
        ) : null
        if (!tipShown) return pickedBar
        // The tip keeps its row until a note is added or Got it is pressed, and
        // the picked lines' actions take that same row: the slot is as tall as
        // the taller of the two, so the first click never moves the lines under
        // the pointer before the shift-click the tip teaches.
        const yielding = pickedBar !== null
        return (
          <div className={styles.slot}>
            <div className={`${styles.nav} ${styles.tip}`} data-line-note-tip="" data-yielding={yielding ? '' : undefined} aria-hidden={yielding || undefined} inert={yielding}>
              <span>Click a line number to add a note for the agent. Shift-click picks a range.</span>
              <Button variant="ghost" size="xs" title="Don’t show this tip again" onClick={tip.dismiss}>Got it</Button>
            </div>
            {pickedBar}
          </div>
        )
      })()}
      {noteEditor !== null && editorAfter === -1 && noteEditor}
      <div className={styles.scroll}>
        <table
          className={styles.table}
          {...(shouldWrap ? { 'data-wrap': '', ...(digits > 4 ? { style: { '--diff-digits': digits } as CSSProperties } : {}) } : {})}
          {...(inline ? { 'data-inline': '' } : {})}
        >
          <tbody>
            {visible.map((line, index) => (
              <Fragment key={index}>
              <tr
                ref={(element) => {
                  if (element) rows.current.set(index, element)
                  else rows.current.delete(index)
                }}
                className={`${styles.row} ${
                  line.kind === 'add'
                    ? styles.add
                    : line.kind === 'remove'
                      ? styles.remove
                      : line.kind === 'hunk' || line.kind === 'meta'
                        ? styles.hunk
                        : ''
                }`}
                {...(line.kind === 'hunk' && hunkRows[hunk] === index ? { 'data-current': '' } : {})}
                {...(index === hintAt ? { 'data-note-hint': '' } : {})}
                {...(highlighted(line) || (picked && quotable(line) && index >= Math.min(picked.anchor, picked.head) && index <= Math.max(picked.anchor, picked.head)) ? { 'data-picked': '' } : {})}
              >
                {inline ? (
                  <td className={styles.gutter}>{line.newNumber ?? line.oldNumber ?? ''}</td>
                ) : (
                  <>
                    {oneSide !== 'new' && <td className={styles.gutter}>{quote && quotable(line) && line.newNumber === null ? control(line, index) : line.oldNumber ?? ''}</td>}
                    {oneSide !== 'old' && <td className={styles.gutter}>{quote && quotable(line) && line.newNumber !== null ? control(line, index) : line.newNumber ?? ''}</td>}
                  </>
                )}
                {/* The way in to a note has a column of its own beside the line numbers, so it never covers a line's +/− mark or touches its code (V3). */}
                {!inline && quote?.addNote && (
                  <td className={styles.noteCell}>
                    {quotable(line) && (
                      <span className={styles.noteHere}>
                        <Button
                          variant="ghost"
                          size="content"
                          aria-label={line.newNumber === null ? `Add a note on removed line ${line.oldNumber}` : `Add a note on line ${line.newNumber}`}
                          title="Add a note on this line for the agent"
                          onClick={() => noteHere(index)}
                        >
                          <NoteIcon size={11} />
                        </Button>
                      </span>
                    )}
                  </td>
                )}
                <td className={styles.code} {...(shouldWrap ? hangingIndent(line) : {})}>
                  <div className={styles.codeLine}>
                    <span className={styles.marker}>
                      {line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ''}
                    </span>
                    {line.kind !== 'add' && line.kind !== 'remove' ? line.text : line.words ? line.words.map((part, index) => part.changed
                      ? <span key={index} data-changed-word="" className={styles.word}><Marked text={part.text} /></span>
                      : <Marked key={index} text={part.text} />) : <Marked text={line.text} />}
                  </div>
                </td>
              </tr>
              {index === editorAfter && (
                <tr className={styles.noteRow} data-note-row="">
                  <td colSpan={columns}>{noteEditor}</td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {hidden > 0 && (
        <div className={styles.truncated}>
          {hidden.toLocaleString()} more lines
          <Button variant="ghost" size="sm" className={styles.expand} onClick={() => setExpanded(true)}>
            Show all
          </Button>
        </div>
      )}
    </div>
  )
}


/**
 * A line's text with each character that passes for a plain one marked and
 * named on hover: an em dash and a hyphen are one cell each in a code face,
 * and a dash-to-hyphen edit was invisible in the diff (`./lookalikes`).
 */
const Marked = ({ text }: { readonly text: string }) => (
  <>
    {lookalikeParts(text).map((part, index) => typeof part === 'string'
      ? part
      : <span key={index} data-lookalike="" className={styles.lookalike} title={part.name}>{part.char}</span>)}
  </>
)

/** Aggregate payloads use the same file controls as the Changes inspector. */
export const DiffView = (props: DiffViewProps) => {
  const files = useMemo(() => !props.inline && props.options !== false && !drawnWhole(props.diff, Boolean(props.wholeFile))
    ? splitByFile(props.diff) : [], [props.diff, props.inline, props.options, props.wholeFile])
  return files.length > 1 ? <DiffFilesView files={files} wrap={props.wrap} preferences={props.preferences} /> : <DiffRows {...props} />
}

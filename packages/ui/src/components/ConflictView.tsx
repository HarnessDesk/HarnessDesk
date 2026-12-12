import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { WORKSPACE_TEXT_LIMIT_BYTES, type RuntimeId } from '@harnessdesk/protocol'

import { Button, CodeBlock, ListRow, ListRowDetail, ListRows, Note, PatchHeader, Text } from '../design'
import { DEFAULT_MARKER_SIZE, conflictSides, parseConflicts, resolveConflict, type ConflictBlock, type ConflictChoice } from '../lib/conflict-markers'
import { scriptedScrollBehavior } from '../lib/scripted-scroll'
import { useStore } from '../state/context'
import { ChevronIcon } from './Icons'

/**
 * A conflicted file, read as its conflicts rather than as raw markers (#2340).
 *
 * Each block git left is drawn with its sides named — the branch checked out
 * and the one coming in, from the markers or, where the merge was pinned to a
 * commit id, from git's merge message — and settled by keeping one side, the
 * other, or both. A choice is written through the editor's own save
 * (`file/save`), against the hash the file was read at, so a file that moved
 * under the view is read again rather than overwritten. With no markers left,
 * the file is marked resolved by staging it, which is what git counts.
 * Markers are read at the length git wrote them, which a file's
 * `conflict-marker-size` attribute can change, so git is asked for it beside
 * the read: a file of longer markers is never taken for one without any.
 *
 * The reading is `lib/conflict-markers.ts`; this is only its presentation.
 */
export interface ConflictViewProps {
  /** The file, absolute, as the editor would open it. */
  readonly path: string
  /** The same file for git: a folder of its repository, and its path from the repository's top. */
  readonly repository: { readonly root: string; readonly path: string }
  readonly runtime?: RuntimeId
  /** The branch checked out, which git calls `HEAD` in the markers. */
  readonly branch: string | null
  /** git's waiting message for the merge, which names what came in. */
  readonly mergeMessage: string | null
  /** Moves when the tree was re-read, so a change made elsewhere is read again. */
  readonly revision?: unknown
  /** Stage the file: its conflicts are settled. */
  readonly onResolved: () => void
  /** A write landed; the surrounding list may want to re-read. */
  readonly onWritten?: () => void
  /** Something else is writing the tree; hold the buttons. */
  readonly busy?: boolean
}

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'text'; readonly content: string; readonly hash: string; readonly markerSize: number }
  | { readonly kind: 'unusable'; readonly why: string }

const CHOICES: readonly { readonly choice: ConflictChoice; readonly label: string; readonly title: string }[] = [
  { choice: 'current', label: 'Keep current', title: 'Keep what this branch has here and drop what came in' },
  { choice: 'incoming', label: 'Keep incoming', title: 'Keep what came in here and drop what this branch has' },
  { choice: 'both', label: 'Keep both', title: 'Keep this branch’s lines, then the incoming lines' },
]

export const ConflictView = ({ path, repository, runtime, branch, mergeMessage, revision, onResolved, onWritten, busy = false }: ConflictViewProps) => {
  const store = useStore()
  const [read, setRead] = useState<Read>({ kind: 'reading' })
  const [at, setAt] = useState(0)
  const [writing, setWriting] = useState(false)
  const blocksRef = useRef(new Map<number, HTMLElement>())
  const name = path.split('/').pop() ?? path

  const { root: gitRoot, path: gitPath } = repository
  useEffect(() => {
    let cancelled = false
    // Unanswered, the size is git's default: what the view read before it asked.
    const size = store.transport.request('git/conflictMarkerSize', { root: gitRoot, path: gitPath })
      .then((answer) => (typeof answer?.size === 'number' ? answer.size : DEFAULT_MARKER_SIZE), () => DEFAULT_MARKER_SIZE)
    void Promise.all([store.transport.request('workspace/readFile', { path, ...(runtime ? { runtime } : {}), maxBytes: WORKSPACE_TEXT_LIMIT_BYTES }), size])
      .then(([file, markerSize]) => {
        if (cancelled) return
        if (file.kind === 'text' && !file.truncated) setRead({ kind: 'text', content: file.content, hash: file.hash, markerSize })
        else if (file.kind === 'missing') setRead({ kind: 'unusable', why: 'This file is deleted on one side of the merge. Open it, or ask the agent to settle it.' })
        else setRead({ kind: 'unusable', why: 'This file cannot be shown here. Open it to settle its conflicts.' })
      })
      .catch(() => { if (!cancelled) setRead({ kind: 'unusable', why: 'This file could not be read. Open it to settle its conflicts.' }) })
    return () => { cancelled = true }
  }, [path, gitRoot, gitPath, runtime, revision, store])

  const blocks = useMemo(() => (read.kind === 'text' ? parseConflicts(read.content, read.markerSize) : []), [read])
  const current = Math.min(at, Math.max(blocks.length - 1, 0))

  const go = useCallback((next: number) => {
    if (next < 0 || next >= blocks.length) return
    setAt(next)
    blocksRef.current.get(next)?.scrollIntoView({ block: 'nearest', behavior: scriptedScrollBehavior() })
  }, [blocks.length])

  const keep = async (block: ConflictBlock, choice: ConflictChoice): Promise<void> => {
    if (read.kind !== 'text' || writing) return
    const content = resolveConflict(read.content, block, choice)
    setWriting(true)
    try {
      const result = await store.transport.request('file/save', { path, ...(runtime ? { runtime } : {}), content, expectedHash: read.hash })
      if (result.saved) {
        setRead({ kind: 'text', content, hash: result.hash, markerSize: read.markerSize })
        setAt(block.index)
        onWritten?.()
      } else if ('conflict' in result) {
        // Someone else wrote it since it was read: show theirs, write nothing.
        setRead({ kind: 'text', content: result.conflict.content, hash: result.conflict.hash, markerSize: read.markerSize })
        store.notice('warning', `${name} changed on disk, so nothing was written. Its conflicts are shown as they are now.`)
      } else {
        setRead({ kind: 'unusable', why: 'This file cannot be shown here. Open it to settle its conflicts.' })
      }
    } catch (error) {
      store.notice('error', error instanceof Error ? error.message : String(error))
    } finally {
      setWriting(false)
    }
  }

  if (read.kind === 'reading') return <Note ink="muted">Reading the file…</Note>
  if (read.kind === 'unusable') return <Note>{read.why}</Note>
  if (blocks.length === 0) {
    return (
      <Note
        action={<Button type="button" variant="secondary" size="sm" disabled={busy || writing} title="Stage the file, which tells git its conflicts are settled" onClick={onResolved}>Mark resolved</Button>}
      >
        No conflicts are left in this file.
      </Note>
    )
  }

  const held = busy || writing
  return (
    <div data-slot="conflict-view">
      <PatchHeader level="block">
        <Text role="meta" aria-live="polite">
          {blocks.length === 1 ? '1 conflict' : `${current + 1} of ${blocks.length} conflicts`}
        </Text>
        <Button variant="ghost" size="icon-xs" disabled={current <= 0} onClick={() => go(current - 1)} aria-label="Previous conflict" title="Previous conflict">
          <ChevronIcon size={11} style={{ transform: 'rotate(-90deg)' }} />
        </Button>
        <Button variant="ghost" size="icon-xs" disabled={current >= blocks.length - 1} onClick={() => go(current + 1)} aria-label="Next conflict" title="Next conflict">
          <ChevronIcon size={11} style={{ transform: 'rotate(90deg)' }} />
        </Button>
      </PatchHeader>
      <ListRows>
        {blocks.map((block) => {
          const sides = conflictSides(block, { branch, mergeMessage })
          return (
            <section
              key={`${block.start}:${block.index}`}
              ref={(element) => { if (element) blocksRef.current.set(block.index, element); else blocksRef.current.delete(block.index) }}
              aria-label={`Conflict ${block.index + 1}, line ${block.line}`}
              {...(block.index === current ? { 'data-current': '' } : {})}
            >
              <ListRow
                density="compact"
                selected={block.index === current}
                title={`Line ${block.line}`}
                trail={CHOICES.map(({ choice, label, title }) => (
                  <Button key={choice} type="button" variant="ghost" size="xs" disabled={held} title={title} onClick={() => { setAt(block.index); void keep(block, choice) }}>
                    {label}
                  </Button>
                ))}
              />
              <ListRowDetail inset="title" holds="text">
                <Side word="Current" name={sides.current} text={block.current} />
                {block.base !== null && <Side word="Base" name={null} text={block.base} />}
                <Side word="Incoming" name={sides.incoming} text={block.incoming} />
              </ListRowDetail>
            </section>
          )
        })}
      </ListRows>
    </div>
  )
}

/** One side of a block: what it is, whose it is, and its lines as they stand. */
const Side = ({ word, name, text }: { word: string; name: string | null; text: string }) => (
  <>
    <Text role="meta" ink="secondary" data-side={word.toLowerCase()}>{name ? `${word} · ${name}` : word}</Text>
    {text.length > 0
      ? <CodeBlock>{text.replace(/\r?\n$/, '')}</CodeBlock>
      : <Text as="p" role="meta">No lines on this side.</Text>}
  </>
)
